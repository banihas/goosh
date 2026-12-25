//! Goosh desktop Tauri backend.
//!
//! Commands are grouped by capability: SQLite storage (`db_*`), PDF file store
//! (`pdf_*`), native dialogs and filesystem (`dialog_*`/`fs_*`), OS keychain
//! (`keychain_*`), native text-to-speech (`tts_*`) and shared `goosh-core`
//! transforms (`core_*`).

mod coding;
mod core_bridge;
mod db;
mod fetch;
mod files;
mod keychain;
mod library_search;
mod quick_capture;
mod state;
mod tts;

use std::collections::HashMap;

use serde_json::Value;
use tauri::{Manager, State};

use db::{AudioCacheUsage, AudioRowInput, AudioRowOutput, StorageOp};
use state::AppState;
use tts::{TtsClip, TtsSynthesizeRequest, TtsVoiceInfo};

fn with_db<T>(
    state: &AppState,
    op: impl FnOnce(&db::Db) -> Result<T, String>,
) -> Result<T, String> {
    let db = state
        .db
        .lock()
        .map_err(|_| "Database lock poisoned.".to_string())?;
    op(&db)
}

/* ---------- SQLite storage commands ---------- */

#[tauri::command]
fn db_list_documents(
    state: State<'_, AppState>,
    include_deleted: bool,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_documents(include_deleted))
}

#[tauri::command]
fn db_get_document(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_document(&id))
}

#[tauri::command]
fn db_put_document(state: State<'_, AppState>, document: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_document(&document))
}

#[tauri::command]
fn db_put_document_details(
    state: State<'_, AppState>,
    document: Value,
    chapters: Vec<Value>,
    figures: Vec<Value>,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.put_document_details(&document, &chapters, &figures)
    })
}

#[tauri::command]
fn db_get_chapters(state: State<'_, AppState>, document_id: String) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.get_chapters(&document_id))
}

#[tauri::command]
fn db_get_figures(state: State<'_, AppState>, document_id: String) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.get_figures(&document_id))
}

#[tauri::command]
fn db_list_positions(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_positions())
}

#[tauri::command]
fn db_get_position(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_position(&id))
}

#[tauri::command]
fn db_put_position(state: State<'_, AppState>, position: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_position(&position))
}

#[tauri::command]
fn db_list_bookmarks(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_bookmarks(&document_id))
}

#[tauri::command]
fn db_put_bookmark(state: State<'_, AppState>, bookmark: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_bookmark(&bookmark))
}

#[tauri::command]
fn db_delete_bookmark(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_bookmark(&id))
}

#[tauri::command]
fn db_list_highlights(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_highlights(&document_id))
}

#[tauri::command]
fn db_list_all_highlights(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_all_highlights())
}

#[tauri::command]
fn db_get_highlight(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_highlight(&id))
}

#[tauri::command]
fn db_put_highlight(state: State<'_, AppState>, highlight: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_highlight(&highlight))
}

#[tauri::command]
fn db_delete_highlight(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_highlight(&id))
}

#[tauri::command]
fn db_get_setting(state: State<'_, AppState>, key: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_setting(&key))
}

#[tauri::command]
fn db_set_setting(state: State<'_, AppState>, key: String, value: Value) -> Result<(), String> {
    with_db(&state, |db| db.set_setting(&key, &value))
}

#[tauri::command]
fn db_delete_document_cascade(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Option<Value>, String> {
    let snapshot = with_db(&state, |db| db.delete_document_cascade(&document_id))?;
    if let Ok(safe_id) = files::sanitize_document_id(&document_id) {
        let path = state.paths.pdfs_dir.join(format!("{safe_id}.pdf"));
        if let Err(err) = std::fs::remove_file(path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Goosh: could not remove stored PDF for {safe_id}: {err}");
            }
        }
    }
    Ok(snapshot)
}

#[tauri::command]
fn db_restore_document_snapshot(state: State<'_, AppState>, snapshot: Value) -> Result<(), String> {
    with_db(&state, |db| db.restore_document_snapshot(&snapshot))
}

#[tauri::command]
fn db_get_audio(
    state: State<'_, AppState>,
    cache_key: String,
) -> Result<Option<AudioRowOutput>, String> {
    with_db(&state, |db| db.get_audio(&cache_key))
}

#[tauri::command]
fn db_put_audio(state: State<'_, AppState>, row: AudioRowInput) -> Result<(), String> {
    with_db(&state, |db| db.put_audio(&row))
}

#[tauri::command]
fn db_delete_audio(state: State<'_, AppState>, cache_key: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_audio(&cache_key))
}

#[tauri::command]
fn db_list_audio_for_document(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<AudioRowOutput>, String> {
    with_db(&state, |db| db.list_audio_for_document(&document_id))
}

#[tauri::command]
fn db_clear_audio_cache(state: State<'_, AppState>) -> Result<(), String> {
    with_db(&state, |db| db.clear_audio_cache())
}

#[tauri::command]
fn db_delete_audio_for_document(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<usize, String> {
    with_db(&state, |db| db.delete_audio_for_document(&document_id))
}

#[tauri::command]
fn db_audio_cache_usage(state: State<'_, AppState>) -> Result<Vec<AudioCacheUsage>, String> {
    with_db(&state, |db| db.audio_cache_usage())
}

#[tauri::command]
fn db_prune_audio_cache(
    state: State<'_, AppState>,
    document_ids: Vec<String>,
) -> Result<usize, String> {
    with_db(&state, |db| db.prune_audio_cache(&document_ids))
}

#[tauri::command]
fn db_list_collections(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_collections())
}

#[tauri::command]
fn db_get_collection(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_collection(&id))
}

#[tauri::command]
fn db_put_collection(state: State<'_, AppState>, collection: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_collection(&collection))
}

#[tauri::command]
fn db_delete_collection(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_collection(&id))
}

#[tauri::command]
fn db_list_collection_documents(
    state: State<'_, AppState>,
    collection_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| {
        db.list_collection_documents(collection_id.as_deref())
    })
}

#[tauri::command]
fn db_add_document_to_collection(
    state: State<'_, AppState>,
    collection_id: String,
    document_id: String,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.add_document_to_collection(&collection_id, &document_id)
    })
}

#[tauri::command]
fn db_remove_document_from_collection(
    state: State<'_, AppState>,
    collection_id: String,
    document_id: String,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.remove_document_from_collection(&collection_id, &document_id)
    })
}

#[tauri::command]
fn db_replace_document_collections(
    state: State<'_, AppState>,
    document_id: String,
    collection_ids: Vec<String>,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.replace_document_collections(&document_id, &collection_ids)
    })
}

#[tauri::command]
fn db_list_reading_queue(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_reading_queue())
}

#[tauri::command]
fn db_save_reading_queue(state: State<'_, AppState>, items: Vec<Value>) -> Result<(), String> {
    with_db(&state, |db| db.save_reading_queue(&items))
}

#[tauri::command]
fn db_delete_reading_queue(state: State<'_, AppState>, document_id: String) -> Result<(), String> {
    with_db(&state, |db| {
        let mut items = db.list_reading_queue()?;
        items.retain(|item| {
            item.get("documentId").and_then(Value::as_str) != Some(document_id.as_str())
        });
        db.save_reading_queue(&items)
    })
}

/* ---------- Chapter checks ---------- */

#[tauri::command]
fn db_put_assessment(state: State<'_, AppState>, assessment: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_assessment(&assessment))
}

#[tauri::command]
fn db_get_assessment(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_assessment(&id))
}

#[tauri::command]
fn db_list_assessments(
    state: State<'_, AppState>,
    document_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_assessments(document_id.as_deref()))
}

#[tauri::command]
fn db_delete_assessment(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_assessment(&id))
}

#[tauri::command]
fn db_put_assessment_attempt(state: State<'_, AppState>, attempt: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_assessment_attempt(&attempt))
}

#[tauri::command]
fn db_get_assessment_attempt(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_assessment_attempt(&id))
}

#[tauri::command]
fn db_list_assessment_attempts(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_assessment_attempts(&document_id))
}

#[tauri::command]
fn db_list_attempts_for_assessment(
    state: State<'_, AppState>,
    assessment_id: String,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_attempts_for_assessment(&assessment_id))
}

#[tauri::command]
fn db_list_all_assessment_attempts(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.list_all_assessment_attempts())
}

#[tauri::command]
fn db_put_review_card(state: State<'_, AppState>, card: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_review_card(&card))
}

#[tauri::command]
fn db_get_review_card(state: State<'_, AppState>, id: String) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.get_review_card(&id))
}

#[tauri::command]
fn db_list_review_cards(
    state: State<'_, AppState>,
    document_id: Option<String>,
    assessment_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| {
        db.list_review_cards(document_id.as_deref(), assessment_id.as_deref())
    })
}

#[tauri::command]
fn db_delete_review_card(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_db(&state, |db| db.delete_review_card(&id))
}

#[tauri::command]
fn db_due_review_cards(state: State<'_, AppState>, now: i64) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.due_review_cards(now))
}

#[tauri::command]
fn db_put_review_event(state: State<'_, AppState>, event: Value) -> Result<(), String> {
    with_db(&state, |db| db.put_review_event(&event))
}

#[tauri::command]
fn db_list_review_events(
    state: State<'_, AppState>,
    document_id: Option<String>,
    card_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_db(&state, |db| {
        db.list_review_events(document_id.as_deref(), card_id.as_deref())
    })
}

#[tauri::command]
fn db_remove_all_local_data(state: State<'_, AppState>) -> Result<(), String> {
    with_db(&state, |db| db.remove_all())?;
    if let Ok(entries) = std::fs::read_dir(&state.paths.pdfs_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("pdf") {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn db_schema_version(state: State<'_, AppState>) -> Result<i64, String> {
    with_db(&state, |db| db.schema_version())
}

#[tauri::command]
fn app_data_paths(state: State<'_, AppState>) -> Value {
    serde_json::json!({
        "dataDir": state.paths.data_dir.to_string_lossy(),
        "pdfsDir": state.paths.pdfs_dir.to_string_lossy(),
        "dbPath": state.paths.db_path.to_string_lossy(),
        "ttsCacheDir": state.paths.tts_cache_dir.to_string_lossy(),
    })
}

#[tauri::command]
fn db_get_store_rows(state: State<'_, AppState>, store: String) -> Result<Vec<Value>, String> {
    with_db(&state, |db| db.load_store_rows(&store))
}

#[tauri::command]
fn db_apply_ops(state: State<'_, AppState>, ops: Vec<StorageOp>) -> Result<(), String> {
    with_db(&state, |db| db.apply_ops(&ops))
}

/* ---------- Library search (SQLite FTS5) ---------- */

#[tauri::command]
fn search_library(
    state: State<'_, AppState>,
    query: String,
    filters: Option<Value>,
    limit: Option<usize>,
) -> Result<library_search::SearchResponse, String> {
    let parsed_filters = library_search::filters_from_value(filters.as_ref());
    with_db(&state, |db| {
        db.search_library(&query, parsed_filters.as_ref(), limit)
    })
}

#[tauri::command]
fn search_index_status(
    state: State<'_, AppState>,
) -> Result<library_search::SearchIndexStatus, String> {
    with_db(&state, |db| db.search_index_status())
}

#[tauri::command]
fn search_index_document(state: State<'_, AppState>, document_id: String) -> Result<(), String> {
    with_db(&state, |db| db.search_index_document(&document_id))
}

#[tauri::command]
fn search_remove_document(state: State<'_, AppState>, document_id: String) -> Result<(), String> {
    with_db(&state, |db| db.search_remove_document(&document_id))
}

#[tauri::command]
fn search_rebuild_index(state: State<'_, AppState>) -> Result<(), String> {
    with_db(&state, |db| db.search_rebuild_index())
}

/* ---------- Local knowledge graph (derived, rebuildable) ---------- */

#[tauri::command]
fn kb_load_state(state: State<'_, AppState>) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.load_knowledge_state())
}

#[tauri::command]
fn kb_replace_state(state: State<'_, AppState>, knowledge: Value) -> Result<(), String> {
    with_db(&state, |db| db.replace_knowledge_state(&knowledge))
}

#[tauri::command]
fn kb_clear_state(state: State<'_, AppState>) -> Result<(), String> {
    with_db(&state, |db| db.clear_knowledge_state())
}

/* ---------- Local retrieval index (derived, rebuildable) ---------- */

#[tauri::command]
fn retrieval_load_index(state: State<'_, AppState>) -> Result<Option<Value>, String> {
    with_db(&state, |db| db.load_retrieval_index())
}

#[tauri::command]
fn retrieval_replace_index(state: State<'_, AppState>, index: Value) -> Result<(), String> {
    with_db(&state, |db| db.replace_retrieval_index(&index))
}

#[tauri::command]
fn retrieval_apply_document(
    state: State<'_, AppState>,
    document_id: String,
    update: Value,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.apply_retrieval_document(&document_id, &update)
    })
}

#[tauri::command]
fn retrieval_remove_document(
    state: State<'_, AppState>,
    document_id: String,
    meta: Value,
) -> Result<(), String> {
    with_db(&state, |db| {
        db.remove_retrieval_document(&document_id, &meta)
    })
}

#[tauri::command]
fn retrieval_clear_index(state: State<'_, AppState>) -> Result<(), String> {
    with_db(&state, |db| db.clear_retrieval_index())
}

/* ---------- PDF file store ---------- */

#[tauri::command]
fn pdf_store_from_path(
    state: State<'_, AppState>,
    document_id: String,
    source_path: String,
) -> Result<files::StoredPdfInfo, String> {
    files::store_pdf_from_path(&state, &document_id, &source_path)
}

#[tauri::command]
fn pdf_store_bytes(
    state: State<'_, AppState>,
    document_id: String,
    file_name: String,
    bytes_base64: String,
) -> Result<files::StoredPdfInfo, String> {
    let bytes = core_bridge::decode_base64(&bytes_base64)?;
    files::store_pdf_bytes(&state, &document_id, &file_name, &bytes)
}

#[tauri::command]
fn pdf_load(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = files::load_stored_pdf(&state, &document_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn pdf_delete(state: State<'_, AppState>, document_id: String) -> Result<(), String> {
    files::delete_stored_pdf(&state, &document_id)
}

/* ---------- Native dialogs & filesystem ---------- */

#[tauri::command]
async fn dialog_pick_pdf(app: tauri::AppHandle) -> Result<Option<String>, String> {
    files::pick_pdf_path(app).await
}

#[tauri::command]
async fn dialog_pick_import_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    files::pick_import_paths(app).await
}

#[tauri::command]
async fn dialog_pick_backup(app: tauri::AppHandle) -> Result<Option<String>, String> {
    files::pick_backup_path(app).await
}

/* ---------- Desktop-only URL clipping fetch ---------- */

#[tauri::command]
async fn fetch_url(url: String) -> Result<fetch::FetchUrlResponse, String> {
    fetch::fetch_url(url).await
}

#[tauri::command]
async fn dialog_save_file(
    app: tauri::AppHandle,
    kind: String,
    default_name: String,
) -> Result<Option<String>, String> {
    let _ = kind;
    files::pick_save_path(app, default_name).await
}

#[tauri::command]
fn fs_read_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = files::read_file_bytes(&path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn fs_read_text_file(path: String) -> Result<String, String> {
    files::read_text_file(&path)
}

#[tauri::command]
fn fs_write_text_file(path: String, content: String) -> Result<(), String> {
    files::write_text_file(&path, &content)
}

#[tauri::command]
fn fs_file_name(path: String) -> String {
    files::file_name_from_path(&path)
}

/* ---------- Static site folder export (local sharing) ---------- */

#[tauri::command]
async fn export_static_site(
    app: tauri::AppHandle,
    files_input: Vec<files::StaticSiteFileInput>,
) -> Result<Option<files::StaticSiteWriteResult>, String> {
    let Some(directory) = files::pick_export_directory(app).await? else {
        return Ok(None);
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        files::write_static_site(std::path::Path::new(&directory), &files_input)
    })
    .await
    .map_err(|e| format!("Static site export task failed: {e}"))??;
    Ok(Some(result))
}

/* ---------- Obsidian vault folder interop ---------- */

#[tauri::command]
async fn dialog_pick_vault_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    files::pick_vault_folder(app).await
}

#[tauri::command]
async fn vault_list_files(root: String) -> Result<files::VaultListing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::list_vault_files(std::path::Path::new(&root))
    })
    .await
    .map_err(|e| format!("Vault scan task failed: {e}"))?
}

#[tauri::command]
async fn vault_read_file(root: String, path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        files::read_vault_file(std::path::Path::new(&root), &path)
    })
    .await
    .map_err(|e| format!("Vault read task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn export_vault_folder(
    app: tauri::AppHandle,
    files_input: Vec<files::VaultFileInput>,
) -> Result<Option<files::VaultWriteResult>, String> {
    let Some(destination) = files::pick_vault_destination(app).await? else {
        return Ok(None);
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        files::write_vault_folder(
            std::path::Path::new(&destination),
            files::DEFAULT_VAULT_FOLDER_NAME,
            &files_input,
        )
    })
    .await
    .map_err(|e| format!("Vault export task failed: {e}"))??;
    Ok(Some(result))
}

/* ---------- OS keychain ---------- */

#[tauri::command]
fn keychain_set(account: String, secret: String) -> Result<(), String> {
    keychain::set_secret(&account, &secret)
}

#[tauri::command]
fn keychain_get(account: String) -> Result<Option<String>, String> {
    keychain::get_secret(&account)
}

#[tauri::command]
fn keychain_delete(account: String) -> Result<(), String> {
    keychain::delete_secret(&account)
}

/* ---------- Native text-to-speech ---------- */

#[tauri::command]
async fn tts_list_voices() -> Result<Vec<TtsVoiceInfo>, String> {
    tauri::async_runtime::spawn_blocking(tts::list_voices)
        .await
        .map_err(|e| format!("Native speech voice lookup failed: {e}"))?
}

#[tauri::command]
async fn tts_synthesize(
    state: State<'_, AppState>,
    request: TtsSynthesizeRequest,
) -> Result<TtsClip, String> {
    let cache_dir = state.paths.tts_cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        tts::synthesize_to_file(
            &request.text,
            request.voice_id.as_deref(),
            request.rate.unwrap_or(1.0),
            request.pitch.unwrap_or(0.0),
            &cache_dir,
        )
    })
    .await
    .map_err(|e| format!("Speech synthesis task failed: {e}"))?
}

/* ---------- Local coding runner commands ---------- */

#[tauri::command]
fn coding_detect_toolchains() -> coding::ToolchainStatus {
    coding::detect_toolchains()
}

#[tauri::command]
fn coding_cancel(run_id: String) {
    coding::cancel_run(&run_id);
}

#[tauri::command]
fn coding_format(language: String, code: String) -> Result<String, String> {
    coding::format_code(&language, &code)
}

#[tauri::command]
async fn coding_run(request: coding::CodingRunRequest) -> coding::CodingRunResponse {
    let language = request.language.clone();
    tauri::async_runtime::spawn_blocking(move || coding::run_code(&request))
        .await
        .unwrap_or_else(|error| coding::CodingRunResponse {
            language,
            compile_error: None,
            results: Vec::new(),
            cancelled: false,
            error: Some(format!("The local code runner task failed: {error}")),
        })
}

/* ---------- Shared goosh-core bridge ---------- */

#[tauri::command]
fn core_filter_text(
    text: String,
    layout: Option<Value>,
    settings: Value,
) -> Result<String, String> {
    core_bridge::filter_text(&text, layout, settings)
}

#[tauri::command]
fn core_chunk_speech(text: String, max_chars: usize) -> Vec<core_bridge::ChunkRange> {
    core_bridge::chunk_speech(&text, max_chars)
}

#[tauri::command]
fn core_narration_cache_key(
    provider_id: String,
    model_id: String,
    voice_id: Option<String>,
    speed: f64,
    pitch: f64,
    text: String,
) -> String {
    goosh_core::hash::narration_cache_key(
        &provider_id,
        &model_id,
        voice_id.as_deref(),
        speed,
        pitch,
        &text,
    )
}

#[tauri::command]
fn core_content_hash_base64(base64: String) -> Result<String, String> {
    let bytes = core_bridge::decode_base64(&base64)?;
    Ok(core_bridge::content_sha256(&bytes))
}

#[tauri::command]
fn core_search_paragraphs(
    paragraphs: Value,
    chapter_titles: HashMap<String, String>,
    query: String,
    limit: usize,
) -> Result<goosh_core::search::BookSearchResult, String> {
    core_bridge::search_paragraphs(paragraphs, chapter_titles, &query, limit)
}

#[tauri::command]
fn core_export_annotations(
    data: goosh_core::export::AnnotationExportData,
    format: String,
    options: goosh_core::export::AnnotationExportOptions,
) -> Result<String, String> {
    core_bridge::export_annotations(&data, &format, options)
}

#[tauri::command]
fn core_validate_backup(raw: String) -> Value {
    core_bridge::validate_backup(&raw)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    quick_capture::on_shortcut(app, event);
                })
                .build(),
        )
        .setup(|app| {
            let state = AppState::from_app(app.handle()).map_err(std::io::Error::other)?;
            app.manage(state);
            quick_capture::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == quick_capture::QUICK_CAPTURE_WINDOW_LABEL {
                    api.prevent_close();
                    let _ = window.hide();
                } else if window.label() == "main" {
                    if let Some(quick) = window
                        .app_handle()
                        .get_webview_window(quick_capture::QUICK_CAPTURE_WINDOW_LABEL)
                    {
                        let _ = quick.destroy();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            db_list_documents,
            db_get_document,
            db_put_document,
            db_put_document_details,
            db_get_chapters,
            db_get_figures,
            db_list_positions,
            db_get_position,
            db_put_position,
            db_list_bookmarks,
            db_put_bookmark,
            db_delete_bookmark,
            db_list_highlights,
            db_list_all_highlights,
            db_get_highlight,
            db_put_highlight,
            db_delete_highlight,
            db_get_setting,
            db_set_setting,
            db_delete_document_cascade,
            db_restore_document_snapshot,
            db_get_audio,
            db_put_audio,
            db_delete_audio,
            db_list_audio_for_document,
            db_clear_audio_cache,
            db_delete_audio_for_document,
            db_audio_cache_usage,
            db_prune_audio_cache,
            db_list_collections,
            db_get_collection,
            db_put_collection,
            db_delete_collection,
            db_list_collection_documents,
            db_add_document_to_collection,
            db_remove_document_from_collection,
            db_replace_document_collections,
            db_list_reading_queue,
            db_save_reading_queue,
            db_delete_reading_queue,
            db_put_assessment,
            db_get_assessment,
            db_list_assessments,
            db_delete_assessment,
            db_put_assessment_attempt,
            db_get_assessment_attempt,
            db_list_assessment_attempts,
            db_list_attempts_for_assessment,
            db_list_all_assessment_attempts,
            db_put_review_card,
            db_get_review_card,
            db_list_review_cards,
            db_delete_review_card,
            db_due_review_cards,
            db_put_review_event,
            db_list_review_events,
            db_remove_all_local_data,
            db_schema_version,
            app_data_paths,
            db_get_store_rows,
            db_apply_ops,
            search_library,
            search_index_status,
            search_index_document,
            search_remove_document,
            search_rebuild_index,
            kb_load_state,
            kb_replace_state,
            kb_clear_state,
            retrieval_load_index,
            retrieval_replace_index,
            retrieval_apply_document,
            retrieval_remove_document,
            retrieval_clear_index,
            pdf_store_from_path,
            pdf_store_bytes,
            pdf_load,
            pdf_delete,
            dialog_pick_pdf,
            dialog_pick_import_files,
            dialog_pick_backup,
            fetch_url,
            dialog_save_file,
            fs_read_file,
            fs_read_text_file,
            fs_write_text_file,
            fs_file_name,
            export_static_site,
            dialog_pick_vault_folder,
            vault_list_files,
            vault_read_file,
            export_vault_folder,
            quick_capture::quick_capture_status,
            quick_capture::quick_capture_set_shortcut,
            quick_capture::quick_capture_reset_shortcut,
            quick_capture::quick_capture_show,
            quick_capture::quick_capture_hide,
            keychain_set,
            keychain_get,
            keychain_delete,
            tts_list_voices,
            tts_synthesize,
            coding_detect_toolchains,
            coding_cancel,
            coding_run,
            coding_format,
            core_filter_text,
            core_chunk_speech,
            core_narration_cache_key,
            core_content_hash_base64,
            core_search_paragraphs,
            core_export_annotations,
            core_validate_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Goosh desktop");
}

#[cfg(test)]
mod coding_command_tests {
    use super::*;

    #[test]
    fn toolchain_status_command_reports_availability_and_hints() {
        let status = coding_detect_toolchains();
        for info in [&status.go, &status.rust_lang, &status.uv] {
            if info.available {
                assert!(info.version.as_deref().unwrap_or("").len() > 3);
                assert!(info.hint.is_none());
            } else {
                assert!(info.version.is_none());
                assert!(info.hint.as_deref().unwrap_or("").contains("not found"));
            }
        }
    }

    #[test]
    fn coding_run_command_executes_go_and_rust_when_installed() {
        let status = coding_detect_toolchains();
        if status.go.available {
            let response = tauri::async_runtime::block_on(coding_run(coding::CodingRunRequest {
                language: "go".to_string(),
                run_id: "cmd-go".to_string(),
                code: "package main\nimport \"fmt\"\nfunc main(){ fmt.Println(\"go-ok\") }\n"
                    .to_string(),
                tests: vec![coding::CodingTestRequest {
                    test_id: "t1".to_string(),
                    input: String::new(),
                }],
            }));
            assert!(
                response.compile_error.is_none(),
                "{:?}",
                response.compile_error
            );
            assert_eq!(response.results.len(), 1);
            assert_eq!(response.results[0].stdout.trim(), "go-ok");
            assert!(!response.results[0].timed_out);
        }
        if status.rust_lang.available {
            let response = tauri::async_runtime::block_on(coding_run(coding::CodingRunRequest {
                language: "rust".to_string(),
                run_id: "cmd-rust".to_string(),
                code: "fn main(){ println!(\"rust-ok\"); }\n".to_string(),
                tests: vec![coding::CodingTestRequest {
                    test_id: "t1".to_string(),
                    input: String::new(),
                }],
            }));
            assert!(
                response.compile_error.is_none(),
                "{:?}",
                response.compile_error
            );
            assert_eq!(response.results.len(), 1);
            assert_eq!(response.results[0].stdout.trim(), "rust-ok");
        }
    }

    #[test]
    fn coding_run_command_executes_python_with_uv_when_installed() {
        let status = coding_detect_toolchains();
        if !status.uv.available {
            return;
        }
        let response = tauri::async_runtime::block_on(coding_run(coding::CodingRunRequest {
            language: "python".to_string(),
            run_id: "cmd-python".to_string(),
            code: "print('python-ok')".to_string(),
            tests: vec![coding::CodingTestRequest {
                test_id: "t1".to_string(),
                input: String::new(),
            }],
        }));
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        assert_eq!(response.results[0].stdout.trim(), "python-ok");
    }

    #[test]
    fn coding_format_command_formats_go_and_rust_when_installed() {
        let status = coding_detect_toolchains();
        if status.go.available {
            let formatted = coding_format(
                "go".to_string(),
                "package main\nfunc main(){ println(1) }\n".to_string(),
            );
            if let Ok(text) = formatted {
                assert!(text.contains("func main()"));
            }
        }
        if status.rust_lang.available {
            let formatted = coding_format(
                "rust".to_string(),
                "fn main(){ println!(\"x\"); }\n".to_string(),
            );
            if let Ok(text) = formatted {
                assert!(text.contains("fn main()"));
            }
        }
        assert!(coding_format("python".to_string(), "x=1".to_string()).is_err());
    }

    #[test]
    fn coding_run_command_rejects_unsupported_language() {
        let response = tauri::async_runtime::block_on(coding_run(coding::CodingRunRequest {
            language: "javascript".to_string(),
            run_id: "cmd-bad".to_string(),
            code: "console.log(1)".to_string(),
            tests: Vec::new(),
        }));
        assert!(response.error.is_some());
        assert!(response.results.is_empty());
    }
}
