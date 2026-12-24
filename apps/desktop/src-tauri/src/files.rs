//! Native file dialogs, filesystem helpers and drag-drop file reading.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

use crate::core_bridge;
use crate::state::AppState;

pub const MAX_TEXT_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_PDF_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPdfInfo {
    pub document_id: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub sha256: String,
}

pub fn file_name_from_path(path: &str) -> String {
    path.rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or("document.pdf")
        .to_string()
}

pub fn has_extension(path: &str, allowed: &[&str]) -> bool {
    let Some(ext) = Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
    else {
        return false;
    };
    allowed.iter().any(|item| item.eq_ignore_ascii_case(&ext))
}

fn filters_for_kind(kind: &str) -> (Vec<(&'static str, &'static [&'static str])>, &'static str) {
    match kind {
        "pdf" => (vec![("PDF documents", &["pdf"])], "pdf"),
        "backup" => (vec![("Goosh backup", &["json"])], "json"),
        "markdown" => (vec![("Markdown", &["md"])], "md"),
        "html" => (vec![("HTML", &["html"])], "html"),
        "json" => (vec![("JSON", &["json"])], "json"),
        "text" => (vec![("Text", &["txt"])], "txt"),
        _ => (vec![("All files", &["*"])], "txt"),
    }
}

fn save_filter_for_name(
    default_name: &str,
) -> (Vec<(&'static str, &'static [&'static str])>, &'static str) {
    let ext = Path::new(default_name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    match ext.as_deref() {
        Some("pdf") => filters_for_kind("pdf"),
        Some("json") => filters_for_kind("json"),
        Some("md") => filters_for_kind("markdown"),
        Some("html") => filters_for_kind("html"),
        Some("txt") => filters_for_kind("text"),
        _ => filters_for_kind("text"),
    }
}

pub fn ensure_extension(path: &Path, extension: &str) -> PathBuf {
    if path.extension().is_some() {
        return path.to_path_buf();
    }
    let mut with_ext = path.as_os_str().to_os_string();
    with_ext.push(".");
    with_ext.push(extension);
    PathBuf::from(with_ext)
}

pub fn sanitize_document_id(document_id: &str) -> Result<String, String> {
    if document_id.is_empty() || document_id.len() > 128 {
        return Err("Invalid book identifier.".to_string());
    }
    if !document_id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        || document_id == "."
        || document_id == ".."
    {
        return Err("Invalid book identifier.".to_string());
    }
    Ok(document_id.to_string())
}

pub async fn pick_pdf_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (filters, _) = filters_for_kind("pdf");
    let mut builder = app
        .dialog()
        .file()
        .set_title("Import a PDF")
        .add_filter(filters[0].0, filters[0].1);
    if let Ok(download_dir) = app.path().download_dir() {
        builder = builder.set_directory(download_dir);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_pick_file())
        .await
        .map_err(|e| format!("File dialog failed: {e}"))?;
    Ok(picked
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned()))
}

pub async fn pick_import_paths(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let builder = app
        .dialog()
        .file()
        .set_title("Import or clip")
        .add_filter(
            "Documents and images",
            &[
                "pdf", "md", "markdown", "txt", "text", "log", "html", "htm", "xhtml", "epub",
                "docx", "png", "jpg", "jpeg", "webp", "gif",
            ],
        )
        .add_filter("All files", &["*"]);
    let mut builder = builder;
    if let Ok(download_dir) = app.path().download_dir() {
        builder = builder.set_directory(download_dir);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_pick_files())
        .await
        .map_err(|e| format!("File dialog failed: {e}"))?;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

pub async fn pick_backup_path(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (filters, _) = filters_for_kind("backup");
    let builder = app
        .dialog()
        .file()
        .set_title("Restore from backup")
        .add_filter(filters[0].0, filters[0].1);
    let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_pick_file())
        .await
        .map_err(|e| format!("File dialog failed: {e}"))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let path_string = path.to_string_lossy().into_owned();
    if !has_extension(&path_string, &["json"]) {
        return Err("Choose a Goosh backup .json file.".to_string());
    }
    Ok(Some(path_string))
}

pub async fn pick_save_path(
    app: tauri::AppHandle,
    default_name: String,
) -> Result<Option<String>, String> {
    let (filters, default_ext) = save_filter_for_name(&default_name);
    let file_name = ensure_extension(Path::new(&default_name), default_ext)
        .to_string_lossy()
        .into_owned();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save file")
        .set_file_name(file_name)
        .add_filter(filters[0].0, filters[0].1);
    if let Ok(docs) = app
        .path()
        .document_dir()
        .or_else(|_| app.path().download_dir())
    {
        builder = builder.set_directory(docs);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_save_file())
        .await
        .map_err(|e| format!("File dialog failed: {e}"))?;
    match picked.and_then(|p| p.into_path().ok()) {
        Some(path) => Ok(Some(
            ensure_extension(&path, default_ext)
                .to_string_lossy()
                .into_owned(),
        )),
        None => Ok(None),
    }
}

pub fn read_file_bytes(path: &str) -> Result<Vec<u8>, String> {
    let path = Path::new(path);
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not read file: {e}"))?;
    if !meta.is_file() {
        return Err("Selected path is not a file.".to_string());
    }
    if meta.len() > MAX_PDF_BYTES {
        return Err("File is too large to read.".to_string());
    }
    std::fs::read(path).map_err(|e| format!("Could not read file: {e}"))
}

pub fn read_text_file(path: &str) -> Result<String, String> {
    let path = Path::new(path);
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not read file: {e}"))?;
    if !meta.is_file() {
        return Err("Selected path is not a file.".to_string());
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err("File is too large to open as text.".to_string());
    }
    std::fs::read_to_string(path).map_err(|e| format!("Could not read file: {e}"))
}

pub fn write_text_file(path: &str, content: &str) -> Result<(), String> {
    let path = Path::new(path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create output directory: {e}"))?;
        }
    }
    std::fs::write(path, content).map_err(|e| format!("Could not save file: {e}"))
}

/// Writes PDF bytes into the app data `pdfs/` directory and indexes the file
/// name, size and SHA-256 (computed with `goosh-core`).
pub fn store_pdf_bytes(
    state: &AppState,
    document_id: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<StoredPdfInfo, String> {
    let document_id = sanitize_document_id(document_id)?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err("PDF is too large to store.".to_string());
    }
    std::fs::create_dir_all(&state.paths.pdfs_dir)
        .map_err(|e| format!("Could not create PDF store: {e}"))?;
    let target = state.paths.pdfs_dir.join(format!("{document_id}.pdf"));
    std::fs::write(&target, bytes).map_err(|e| format!("Could not store PDF: {e}"))?;
    let sha256 = core_bridge::content_sha256(bytes);
    let file_name = file_name_from_path(file_name);
    let size_bytes = bytes.len() as u64;
    let db = state
        .db
        .lock()
        .map_err(|_| "Database lock poisoned.".to_string())?;
    db.put_pdf_meta(&document_id, &file_name, size_bytes as i64, &sha256)?;
    Ok(StoredPdfInfo {
        document_id,
        file_name,
        size_bytes,
        sha256,
    })
}

/// Copies an imported PDF into the app data `pdfs/` directory and indexes its
/// size and SHA-256 (computed with `goosh-core`).
pub fn store_pdf_from_path(
    state: &AppState,
    document_id: &str,
    source_path: &str,
) -> Result<StoredPdfInfo, String> {
    let source = Path::new(source_path);
    let meta = std::fs::metadata(source).map_err(|e| format!("Could not copy PDF: {e}"))?;
    if !meta.is_file() {
        return Err("Selected path is not a file.".to_string());
    }
    if meta.len() > MAX_PDF_BYTES {
        return Err("PDF is too large to store.".to_string());
    }
    let bytes = std::fs::read(source).map_err(|e| format!("Could not copy PDF: {e}"))?;
    store_pdf_bytes(state, document_id, source_path, &bytes)
}

pub fn load_stored_pdf(state: &AppState, document_id: &str) -> Result<Vec<u8>, String> {
    let document_id = sanitize_document_id(document_id)?;
    let path = state.paths.pdfs_dir.join(format!("{document_id}.pdf"));
    std::fs::read(&path).map_err(|e| format!("Could not read stored PDF: {e}"))
}

pub fn delete_stored_pdf(state: &AppState, document_id: &str) -> Result<(), String> {
    let document_id = sanitize_document_id(document_id)?;
    let path = state.paths.pdfs_dir.join(format!("{document_id}.pdf"));
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Could not remove stored PDF: {e}")),
    }
    let db = state
        .db
        .lock()
        .map_err(|_| "Database lock poisoned.".to_string())?;
    db.delete_pdf_meta(&document_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("goosh-files-{name}-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn extracts_file_names_and_extensions() {
        assert_eq!(
            file_name_from_path("/Users/ada/Books/Quiet Harbor.pdf"),
            "Quiet Harbor.pdf"
        );
        assert_eq!(file_name_from_path("C:\\Books\\guide.PDF"), "guide.PDF");
        assert!(has_extension("a/b.PDF", &["pdf"]));
        assert!(!has_extension("a/b.txt", &["pdf"]));
        assert!(!has_extension("noext", &["pdf"]));
    }

    #[test]
    fn ensures_save_extension_without_overwriting_existing() {
        assert_eq!(
            ensure_extension(Path::new("/tmp/notes"), "md"),
            PathBuf::from("/tmp/notes.md")
        );
        assert_eq!(
            ensure_extension(Path::new("/tmp/notes.md"), "md"),
            PathBuf::from("/tmp/notes.md")
        );
        assert_eq!(
            ensure_extension(Path::new("/tmp/backup.v1"), "json"),
            PathBuf::from("/tmp/backup.v1")
        );
    }

    #[test]
    fn validates_book_ids_for_pdf_store() {
        assert_eq!(sanitize_document_id("bk_abc-123").unwrap(), "bk_abc-123");
        assert!(sanitize_document_id("../evil").is_err());
        assert!(sanitize_document_id("").is_err());
        assert!(sanitize_document_id("a/b").is_err());
        assert!(sanitize_document_id("..").is_err());
    }

    #[test]
    fn reads_and_writes_text_files_with_limits() {
        let dir = temp_dir("text");
        let target = dir.join("nested").join("out.json");
        write_text_file(&target.to_string_lossy(), "{\"ok\":true}").unwrap();
        assert_eq!(
            read_text_file(&target.to_string_lossy()).unwrap(),
            "{\"ok\":true}"
        );
        assert!(read_text_file(&dir.to_string_lossy()).is_err());
        assert!(read_text_file("/definitely/missing/file.txt").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn stores_loads_and_deletes_pdf_files_with_metadata() {
        let dir = temp_dir("pdf");
        let source = dir.join("sample.pdf");
        let bytes = b"%PDF-1.4\nhello goosh\n";
        std::fs::write(&source, bytes).unwrap();
        let state = AppState::for_tests(dir.join("data"), dir.join("cache")).unwrap();

        let stored = store_pdf_from_path(&state, "b1", &source.to_string_lossy()).unwrap();
        assert_eq!(stored.file_name, "sample.pdf");
        assert_eq!(stored.size_bytes, bytes.len() as u64);
        assert_eq!(stored.sha256, core_bridge::content_sha256(bytes));
        assert!(state.paths.pdfs_dir.join("b1.pdf").is_file());
        assert_eq!(load_stored_pdf(&state, "b1").unwrap(), bytes);
        let meta = state
            .db
            .lock()
            .unwrap()
            .get_pdf_meta("b1")
            .unwrap()
            .unwrap();
        assert_eq!(meta["sha256"], stored.sha256);

        delete_stored_pdf(&state, "b1").unwrap();
        assert!(load_stored_pdf(&state, "b1").is_err());
        assert!(state
            .db
            .lock()
            .unwrap()
            .get_pdf_meta("b1")
            .unwrap()
            .is_none());
        delete_stored_pdf(&state, "b1").unwrap();
        assert!(store_pdf_from_path(&state, "../x", &source.to_string_lossy()).is_err());

        let from_bytes = store_pdf_bytes(&state, "b2", "inline.pdf", bytes).unwrap();
        assert_eq!(from_bytes.file_name, "inline.pdf");
        assert_eq!(from_bytes.sha256, stored.sha256);
        assert_eq!(load_stored_pdf(&state, "b2").unwrap(), bytes);
        let _ = std::fs::remove_dir_all(dir);
    }
}
