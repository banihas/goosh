//! Native file dialogs, filesystem helpers and drag-drop file reading.

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

use crate::core_bridge;
use crate::state::AppState;

pub const MAX_TEXT_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_PDF_BYTES: u64 = 1024 * 1024 * 1024;
pub const MAX_STATIC_SITE_FILES: usize = 5000;
pub const MAX_STATIC_SITE_FILE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_STATIC_SITE_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_VAULT_LIST_FILES: usize = 20_000;
pub const MAX_VAULT_LIST_DEPTH: usize = 16;
pub const MAX_VAULT_READ_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_VAULT_WRITE_FILES: usize = 5_000;
pub const MAX_VAULT_WRITE_FILE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_VAULT_WRITE_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_VAULT_REPORTED_SKIPS: usize = 500;
pub const DEFAULT_VAULT_FOLDER_NAME: &str = "Goosh Vault";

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

/* ---------- Static site folder export ---------- */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaticSiteFileInput {
    pub path: String,
    pub encoding: String,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaticSiteWriteResult {
    pub directory: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub files: Vec<String>,
}

/// Validates a site-relative output path. Only clean forward-slash paths made
/// of `[A-Za-z0-9._-]` segments are accepted; absolute paths, drive prefixes,
/// backslashes, hidden segments, `.`/`..`, empty segments and control
/// characters are refused.
pub fn validate_export_relative_path(path: &str) -> Result<Vec<&str>, String> {
    if path.is_empty() || path.len() > 240 {
        return Err("Export file path is empty or too long.".to_string());
    }
    if path.starts_with('/') || path.contains('\\') {
        return Err(format!("Refusing unsafe export path: {path}"));
    }
    if path.chars().any(|ch| ch.is_control()) {
        return Err(format!(
            "Refusing export path with control characters: {path}"
        ));
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.is_empty() || segments.len() > 8 {
        return Err(format!(
            "Refusing export path with too many segments: {path}"
        ));
    }
    for segment in &segments {
        if segment.is_empty() || *segment == "." || *segment == ".." {
            return Err(format!("Refusing unsafe export path: {path}"));
        }
        if segment.len() > 128 {
            return Err(format!(
                "Refusing export path with an overlong segment: {path}"
            ));
        }
        let mut chars = segment.chars();
        let Some(first) = chars.next() else {
            return Err(format!("Refusing unsafe export path: {path}"));
        };
        if !first.is_ascii_alphanumeric() {
            return Err(format!("Refusing unsafe export path: {path}"));
        }
        if !chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-')) {
            return Err(format!("Refusing unsafe export path: {path}"));
        }
    }
    Ok(segments)
}

fn decode_static_site_file(input: &StaticSiteFileInput) -> Result<Vec<u8>, String> {
    let bytes = match input.encoding.as_str() {
        "utf8" => input.data.as_bytes().to_vec(),
        "base64" => {
            if input.data.len() > MAX_STATIC_SITE_FILE_BYTES / 3 * 4 + 8 {
                return Err(format!("Export file is too large: {}", input.path));
            }
            base64::engine::general_purpose::STANDARD
                .decode(input.data.as_bytes())
                .map_err(|_| format!("Invalid base64 data for export file: {}", input.path))?
        }
        other => {
            return Err(format!(
                "Unsupported export encoding “{other}” for {}",
                input.path
            ))
        }
    };
    if bytes.len() > MAX_STATIC_SITE_FILE_BYTES {
        return Err(format!("Export file is too large: {}", input.path));
    }
    Ok(bytes)
}

/// Writes a static-site file map under an explicitly chosen directory.
///
/// Every path is re-validated here (never trusting the web layer), existing
/// files inside the folder may be replaced only when they are regular files,
/// directories are created one segment at a time, and any symlink anywhere on
/// the path aborts the write so nothing can escape the chosen folder.
pub fn write_static_site(
    root: &Path,
    files: &[StaticSiteFileInput],
) -> Result<StaticSiteWriteResult, String> {
    if files.is_empty() {
        return Err("No files to export.".to_string());
    }
    if files.len() > MAX_STATIC_SITE_FILES {
        return Err(format!(
            "This site has more than {MAX_STATIC_SITE_FILES} files to write."
        ));
    }
    let root_meta = std::fs::metadata(root)
        .map_err(|e| format!("Could not open the chosen export folder: {e}"))?;
    if !root_meta.is_dir() {
        return Err("The chosen export path is not a folder.".to_string());
    }
    let root_canonical = root
        .canonicalize()
        .map_err(|e| format!("Could not resolve the chosen export folder: {e}"))?;

    let mut seen = HashSet::new();
    let mut written_paths = Vec::with_capacity(files.len());
    let mut total_bytes: u64 = 0;

    for input in files {
        let segments = validate_export_relative_path(&input.path)?;
        if !seen.insert(input.path.clone()) {
            return Err(format!("Duplicate export file path: {}", input.path));
        }
        let bytes = decode_static_site_file(input)?;
        total_bytes = total_bytes
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| "Export is too large to write.".to_string())?;
        if total_bytes > MAX_STATIC_SITE_TOTAL_BYTES {
            return Err("Export is too large to write.".to_string());
        }

        let mut current = root_canonical.clone();
        for (index, segment) in segments.iter().enumerate() {
            let is_last = index + 1 == segments.len();
            let candidate = current.join(segment);
            let display_path = segments.join("/");
            if is_last {
                if let Ok(meta) = std::fs::symlink_metadata(&candidate) {
                    if meta.file_type().is_symlink() {
                        return Err(format!(
                            "Refusing to write through a symbolic link: {display_path}"
                        ));
                    }
                    if !meta.is_file() {
                        return Err(format!(
                            "Export target exists and is not a regular file: {display_path}"
                        ));
                    }
                }
                if !current.starts_with(&root_canonical) {
                    return Err(format!(
                        "Refusing to write outside the chosen folder: {display_path}"
                    ));
                }
                std::fs::write(&candidate, &bytes)
                    .map_err(|e| format!("Could not write {display_path}: {e}"))?;
            } else {
                match std::fs::symlink_metadata(&candidate) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() {
                            return Err(format!(
                                "Refusing to write through a symbolic link: {display_path}"
                            ));
                        }
                        if !meta.is_dir() {
                            return Err(format!(
                                "Export folder path is blocked by a file: {display_path}"
                            ));
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        std::fs::create_dir(&candidate)
                            .map_err(|e| format!("Could not create export folder: {e}"))?;
                    }
                    Err(err) => {
                        return Err(format!("Could not inspect export folder: {err}"));
                    }
                }
                let next = candidate
                    .canonicalize()
                    .map_err(|e| format!("Could not resolve export folder: {e}"))?;
                if !next.starts_with(&root_canonical) {
                    return Err(format!(
                        "Refusing to write outside the chosen folder: {display_path}"
                    ));
                }
                current = next;
            }
        }
        written_paths.push(input.path.clone());
    }

    Ok(StaticSiteWriteResult {
        directory: root_canonical.to_string_lossy().into_owned(),
        file_count: written_paths.len(),
        total_bytes,
        files: written_paths,
    })
}

pub async fn pick_export_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    pick_folder(app, "Choose a folder for the exported site").await
}

async fn pick_folder(app: tauri::AppHandle, title: &str) -> Result<Option<String>, String> {
    let builder = app.dialog().file().set_title(title);
    let picked = tauri::async_runtime::spawn_blocking(move || builder.blocking_pick_folder())
        .await
        .map_err(|e| format!("Folder dialog failed: {e}"))?;
    Ok(picked
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned()))
}

pub async fn pick_vault_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    pick_folder(app, "Choose an Obsidian vault folder").await
}

pub async fn pick_vault_destination(app: tauri::AppHandle) -> Result<Option<String>, String> {
    pick_folder(
        app,
        "Choose a folder where the Goosh Vault folder will be created",
    )
    .await
}

/* ---------- Obsidian-compatible vault folder read/write ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFileEntry {
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSkippedEntry {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultListing {
    pub files: Vec<VaultFileEntry>,
    pub skipped: Vec<VaultSkippedEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFileInput {
    pub path: String,
    pub encoding: String,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultWriteResult {
    pub directory: String,
    pub folder_name: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub files: Vec<String>,
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(|ch| ch.is_control())
}

fn is_ignored_vault_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with('.')
        || name == "__MACOSX"
        || matches!(lower.as_str(), "thumbs.db" | "desktop.ini" | "ehthumbs.db")
}

fn is_reserved_windows_name(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim()
        .to_ascii_lowercase();
    matches!(
        stem.as_str(),
        "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    )
}

/// Validates a relative path requested from a chosen vault folder.
pub fn validate_vault_read_path(path: &str) -> Result<Vec<&str>, String> {
    if path.is_empty() || path.len() > 1024 {
        return Err("Vault path is empty or too long.".to_string());
    }
    if path.starts_with('/') || path.starts_with('\\') || path.contains('\\') {
        return Err("Refusing absolute or backslash vault path.".to_string());
    }
    if has_control_chars(path) {
        return Err("Refusing vault path with control characters.".to_string());
    }
    if path.as_bytes().get(1) == Some(&b':')
        && path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
    {
        return Err("Refusing drive-prefixed vault path.".to_string());
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.is_empty() || segments.len() > MAX_VAULT_LIST_DEPTH {
        return Err("Refusing vault path with too many segments.".to_string());
    }
    for segment in &segments {
        if segment.is_empty() || *segment == "." || *segment == ".." {
            return Err("Refusing unsafe vault path segment.".to_string());
        }
        if segment.chars().count() > 255 {
            return Err("Refusing vault path with an overlong segment.".to_string());
        }
        if is_ignored_vault_name(segment) {
            return Err("Refusing to read hidden/configuration vault files.".to_string());
        }
    }
    Ok(segments)
}

/// Validates a relative path for writing an exported vault folder. Ordinary
/// Unicode and spaces are accepted; traversal, hidden/OS-junk segments,
/// Windows-reserved names, illegal characters, trailing dots/spaces and
/// overlong paths are refused.
pub fn validate_vault_export_path(path: &str) -> Result<Vec<&str>, String> {
    if path.is_empty() || path.len() > 1024 {
        return Err("Vault export path is empty or too long.".to_string());
    }
    if path.starts_with('/') || path.contains('\\') {
        return Err(format!("Refusing unsafe vault export path: {path}"));
    }
    if has_control_chars(path) {
        return Err(format!(
            "Refusing vault export path with control characters: {path}"
        ));
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.is_empty() || segments.len() > 12 {
        return Err(format!(
            "Refusing vault export path with too many segments: {path}"
        ));
    }
    for segment in &segments {
        if segment.is_empty() || *segment == "." || *segment == ".." {
            return Err(format!("Refusing unsafe vault export path: {path}"));
        }
        if segment.chars().count() > 120 {
            return Err(format!(
                "Refusing vault export path with an overlong segment: {path}"
            ));
        }
        if segment.trim() != *segment || segment.starts_with('.') || segment.ends_with('.') {
            return Err(format!(
                "Refusing vault export path with hidden or trailing punctuation: {path}"
            ));
        }
        if segment
            .chars()
            .any(|ch| matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return Err(format!(
                "Refusing vault export path with reserved characters: {path}"
            ));
        }
        if is_reserved_windows_name(segment) {
            return Err(format!(
                "Refusing Windows-reserved vault export name: {path}"
            ));
        }
    }
    Ok(segments)
}

fn push_vault_skip(skipped: &mut Vec<VaultSkippedEntry>, path: String, reason: &str) {
    if skipped.len() < MAX_VAULT_REPORTED_SKIPS {
        skipped.push(VaultSkippedEntry {
            path,
            reason: reason.to_string(),
        });
    }
}

fn walk_vault_folder(
    root: &Path,
    dir: &Path,
    prefix: &str,
    depth: usize,
    files: &mut Vec<VaultFileEntry>,
    skipped: &mut Vec<VaultSkippedEntry>,
) -> Result<(), String> {
    if depth > MAX_VAULT_LIST_DEPTH {
        if !prefix.is_empty() {
            push_vault_skip(
                skipped,
                prefix.to_string(),
                "Folder nesting exceeds the vault limit",
            );
        }
        return Ok(());
    }
    let read_dir = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            if prefix.is_empty() {
                return Err(format!("Could not read the chosen vault folder: {error}"));
            }
            push_vault_skip(skipped, prefix.to_string(), "Folder could not be read");
            return Ok(());
        }
    };
    let mut entries: Vec<_> = read_dir.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let raw_name = entry.file_name();
        let name = raw_name.to_string_lossy().into_owned();
        let relative = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if name.contains('/') || name.contains('\\') || has_control_chars(&name) {
            push_vault_skip(skipped, relative, "Unsupported file name");
            continue;
        }
        if is_ignored_vault_name(&name) {
            push_vault_skip(
                skipped,
                relative,
                "Ignored hidden/configuration file or folder",
            );
            continue;
        }
        let path = entry.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(_) => {
                push_vault_skip(skipped, relative, "Could not inspect entry");
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            push_vault_skip(skipped, relative, "Symbolic links are not followed");
            continue;
        }
        if meta.is_dir() {
            if let Err(error) = walk_vault_folder(root, &path, &relative, depth + 1, files, skipped)
            {
                if prefix.is_empty() {
                    return Err(error);
                }
                push_vault_skip(skipped, relative, "Folder could not be read");
            }
        } else if meta.is_file() {
            if files.len() >= MAX_VAULT_LIST_FILES {
                return Err(format!(
                    "This vault has more than {MAX_VAULT_LIST_FILES} files."
                ));
            }
            if meta.len() > MAX_VAULT_READ_BYTES {
                push_vault_skip(skipped, relative, "File exceeds the 64 MB vault read limit");
                continue;
            }
            let canonical = path
                .canonicalize()
                .map_err(|error| format!("Could not resolve vault entry: {error}"))?;
            if !canonical.starts_with(root) {
                push_vault_skip(skipped, relative, "Entry resolves outside the vault");
                continue;
            }
            files.push(VaultFileEntry {
                path: relative,
                size: meta.len(),
            });
        } else {
            push_vault_skip(skipped, relative, "Not a regular file");
        }
    }
    Ok(())
}

/// Lists regular files in the chosen vault folder without following symlinks.
/// Hidden folders/files (`.obsidian`, `.trash`, dotfiles), OS junk, symlinks
/// and files over the read limit are reported as skipped.
pub fn list_vault_files(root: &Path) -> Result<VaultListing, String> {
    let meta = std::fs::metadata(root)
        .map_err(|error| format!("Could not open the chosen vault folder: {error}"))?;
    if !meta.is_dir() {
        return Err("The chosen vault path is not a folder.".to_string());
    }
    let root_canonical = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve the chosen vault folder: {error}"))?;
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    walk_vault_folder(
        &root_canonical,
        &root_canonical,
        "",
        1,
        &mut files,
        &mut skipped,
    )?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(VaultListing { files, skipped })
}

/// Reads one file from the chosen vault with path, symlink and size guards.
pub fn read_vault_file(root: &Path, relative: &str) -> Result<Vec<u8>, String> {
    let segments = validate_vault_read_path(relative)?;
    let root_meta = std::fs::metadata(root)
        .map_err(|error| format!("Could not open the chosen vault folder: {error}"))?;
    if !root_meta.is_dir() {
        return Err("The chosen vault path is not a folder.".to_string());
    }
    let root_canonical = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve the chosen vault folder: {error}"))?;
    let mut current = root_canonical.clone();
    for (index, segment) in segments.iter().enumerate() {
        let is_last = index + 1 == segments.len();
        let candidate = current.join(segment);
        let meta = std::fs::symlink_metadata(&candidate)
            .map_err(|error| format!("Could not read vault entry “{relative}”: {error}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to follow a symbolic link inside the vault: {relative}"
            ));
        }
        let canonical = candidate
            .canonicalize()
            .map_err(|error| format!("Could not resolve vault entry “{relative}”: {error}"))?;
        if !canonical.starts_with(&root_canonical) {
            return Err(format!(
                "Refusing path outside the chosen vault: {relative}"
            ));
        }
        if is_last {
            if !meta.is_file() {
                return Err(format!("Vault entry is not a file: {relative}"));
            }
            if meta.len() > MAX_VAULT_READ_BYTES {
                return Err(format!("Vault file is too large to read: {relative}"));
            }
            let bytes = std::fs::read(&canonical)
                .map_err(|error| format!("Could not read vault entry “{relative}”: {error}"))?;
            if bytes.len() as u64 > MAX_VAULT_READ_BYTES {
                return Err(format!("Vault file is too large to read: {relative}"));
            }
            return Ok(bytes);
        }
        if !meta.is_dir() {
            return Err(format!("Vault path is not a folder: {relative}"));
        }
        current = canonical;
    }
    Err(format!("Invalid vault path: {relative}"))
}

fn decode_vault_export_file(input: &VaultFileInput) -> Result<Vec<u8>, String> {
    let bytes = match input.encoding.as_str() {
        "utf8" => input.data.as_bytes().to_vec(),
        "base64" => {
            if input.data.len() > MAX_VAULT_WRITE_FILE_BYTES / 3 * 4 + 8 {
                return Err(format!("Vault export file is too large: {}", input.path));
            }
            base64::engine::general_purpose::STANDARD
                .decode(input.data.as_bytes())
                .map_err(|_| format!("Invalid base64 data for vault file: {}", input.path))?
        }
        other => {
            return Err(format!(
                "Unsupported export encoding “{other}” for {}",
                input.path
            ))
        }
    };
    if bytes.len() > MAX_VAULT_WRITE_FILE_BYTES {
        return Err(format!("Vault export file is too large: {}", input.path));
    }
    Ok(bytes)
}

/// Writes a portable vault into a fresh (or empty) `Goosh Vault` subfolder
/// inside the explicitly chosen destination. Existing non-empty folders are
/// never overwritten: a numbered sibling (`Goosh Vault (2)`) is created.
/// Every relative path is re-validated in Rust; symlinks and traversal are
/// refused segment by segment, and files are created exclusively.
pub fn write_vault_folder(
    destination: &Path,
    folder_name: &str,
    files: &[VaultFileInput],
) -> Result<VaultWriteResult, String> {
    if files.is_empty() {
        return Err("No files to export.".to_string());
    }
    if files.len() > MAX_VAULT_WRITE_FILES {
        return Err(format!(
            "This vault has more than {MAX_VAULT_WRITE_FILES} files to write."
        ));
    }
    let folder_segments = validate_vault_export_path(folder_name)?;
    if folder_segments.len() != 1 {
        return Err("Vault folder name must be a single folder name.".to_string());
    }

    let destination_meta = std::fs::metadata(destination)
        .map_err(|error| format!("Could not open the chosen destination folder: {error}"))?;
    if !destination_meta.is_dir() {
        return Err("The chosen export destination is not a folder.".to_string());
    }
    let destination_canonical = destination
        .canonicalize()
        .map_err(|error| format!("Could not resolve the chosen destination folder: {error}"))?;

    let mut decoded: Vec<(String, Vec<u8>)> = Vec::with_capacity(files.len());
    let mut seen: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;
    for input in files {
        let segments = validate_vault_export_path(&input.path)?;
        let canonical_key = segments
            .iter()
            .map(|segment| segment.to_lowercase())
            .collect::<Vec<_>>()
            .join("/");
        if !seen.insert(canonical_key) {
            return Err(format!(
                "Duplicate vault export path (case-insensitive): {}",
                input.path
            ));
        }
        let bytes = decode_vault_export_file(input)?;
        total_bytes = total_bytes
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| "Vault export is too large to write.".to_string())?;
        if total_bytes > MAX_VAULT_WRITE_TOTAL_BYTES {
            return Err("Vault export is too large to write.".to_string());
        }
        decoded.push((input.path.clone(), bytes));
    }

    let mut target: Option<(PathBuf, String)> = None;
    for suffix in 0..100 {
        let candidate_name = if suffix == 0 {
            folder_name.to_string()
        } else {
            format!("{folder_name} ({})", suffix + 1)
        };
        let candidate = destination_canonical.join(&candidate_name);
        match std::fs::symlink_metadata(&candidate) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!(
                    "Refusing to write through a symbolic link at {}",
                    candidate_name
                ));
            }
            Ok(meta) if meta.is_dir() => {
                let mut entries = std::fs::read_dir(&candidate)
                    .map_err(|error| format!("Could not inspect existing vault folder: {error}"))?;
                if entries.next().is_none() {
                    target = Some((candidate, candidate_name));
                    break;
                }
            }
            Ok(_) => {
                continue;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&candidate)
                    .map_err(|error| format!("Could not create the vault folder: {error}"))?;
                target = Some((candidate, candidate_name));
                break;
            }
            Err(error) => {
                return Err(format!("Could not inspect the vault destination: {error}"));
            }
        }
    }
    let Some((target_path, actual_name)) = target else {
        return Err(
            "Could not create a new vault folder (too many existing Goosh Vault folders)."
                .to_string(),
        );
    };
    let target_canonical = target_path
        .canonicalize()
        .map_err(|error| format!("Could not resolve the vault folder: {error}"))?;
    if !target_canonical.starts_with(&destination_canonical) {
        let _ = std::fs::remove_dir_all(&target_canonical);
        return Err("Refusing to write outside the chosen destination folder.".to_string());
    }

    let write_result = (|| -> Result<(Vec<String>, u64), String> {
        let mut written = Vec::with_capacity(decoded.len());
        let mut total_written: u64 = 0;
        for (relative, bytes) in &decoded {
            let segments = validate_vault_export_path(relative)?;
            let mut current = target_canonical.clone();
            for (index, segment) in segments.iter().enumerate() {
                let is_last = index + 1 == segments.len();
                let candidate = current.join(segment);
                if is_last {
                    match std::fs::symlink_metadata(&candidate) {
                        Ok(_) => {
                            return Err(format!(
                                "Refusing to overwrite an existing vault file: {relative}"
                            ));
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => {
                            return Err(format!(
                                "Could not inspect vault target {relative}: {error}"
                            ));
                        }
                    }
                    if !current.starts_with(&target_canonical) {
                        return Err(format!(
                            "Refusing to write outside the vault folder: {relative}"
                        ));
                    }
                    let mut handle = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&candidate)
                        .map_err(|error| format!("Could not create {relative}: {error}"))?;
                    handle
                        .write_all(bytes)
                        .map_err(|error| format!("Could not write {relative}: {error}"))?;
                    total_written = total_written
                        .checked_add(bytes.len() as u64)
                        .ok_or_else(|| "Vault export is too large to write.".to_string())?;
                } else {
                    match std::fs::symlink_metadata(&candidate) {
                        Ok(meta) => {
                            if meta.file_type().is_symlink() {
                                return Err(format!(
                                    "Refusing to write through a symbolic link: {relative}"
                                ));
                            }
                            if !meta.is_dir() {
                                return Err(format!(
                                    "Vault folder path is blocked by a file: {relative}"
                                ));
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                            std::fs::create_dir(&candidate).map_err(|error| {
                                format!("Could not create vault folder for {relative}: {error}")
                            })?;
                        }
                        Err(error) => {
                            return Err(format!(
                                "Could not inspect vault folder for {relative}: {error}"
                            ));
                        }
                    }
                    let next = candidate
                        .canonicalize()
                        .map_err(|error| format!("Could not resolve vault folder: {error}"))?;
                    if !next.starts_with(&target_canonical) {
                        return Err(format!(
                            "Refusing to write outside the vault folder: {relative}"
                        ));
                    }
                    current = next;
                }
            }
            written.push(relative.clone());
        }
        Ok((written, total_written))
    })();

    match write_result {
        Ok((written, written_bytes)) => Ok(VaultWriteResult {
            directory: target_canonical.to_string_lossy().into_owned(),
            folder_name: actual_name,
            file_count: written.len(),
            total_bytes: written_bytes,
            files: written,
        }),
        Err(error) => {
            // The target was new or empty, so removing it restores the prior state.
            let _ = std::fs::remove_dir_all(&target_canonical);
            Err(error)
        }
    }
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
    fn validates_static_site_export_paths() {
        assert_eq!(
            validate_export_relative_path("index.html").unwrap(),
            vec!["index.html"]
        );
        assert_eq!(
            validate_export_relative_path("assets/media/abc123.png").unwrap(),
            vec!["assets", "media", "abc123.png"]
        );
        for bad in [
            "",
            "../outside.txt",
            "pages/../../outside.txt",
            "/tmp/outside.txt",
            "C:/outside.txt",
            "C:\\outside.txt",
            "pages\\note.html",
            "pages//note.html",
            "pages/./note.html",
            "pages/..",
            ".hidden/file",
            "pages/.secret",
            "pages/note.html\u{0}",
            "pages/note.html\n",
            "pages/with space.html",
            "pages/colon:name.html",
        ] {
            assert!(
                validate_export_relative_path(bad).is_err(),
                "expected unsafe path to fail: {bad:?}"
            );
        }
    }

    #[test]
    fn writes_static_site_text_and_binary_files_under_chosen_folder() {
        let dir = temp_dir("static-site-write");
        let binary = [0u8, 159, 146, 150, 255, 1, 2, 3];
        let encoded = base64::engine::general_purpose::STANDARD.encode(binary);
        let files = vec![
            StaticSiteFileInput {
                path: "index.html".to_string(),
                encoding: "utf8".to_string(),
                data: "<!doctype html><title>Hi</title>".to_string(),
            },
            StaticSiteFileInput {
                path: "pages/note.html".to_string(),
                encoding: "utf8".to_string(),
                data: "<p>café</p>".to_string(),
            },
            StaticSiteFileInput {
                path: "assets/media/pixel.png".to_string(),
                encoding: "base64".to_string(),
                data: encoded,
            },
        ];
        let result = write_static_site(&dir, &files).unwrap();
        assert_eq!(result.file_count, 3);
        assert_eq!(result.files.len(), 3);
        assert!(result
            .directory
            .ends_with(dir.file_name().unwrap().to_str().unwrap()));
        assert_eq!(
            std::fs::read(dir.join("index.html")).unwrap(),
            b"<!doctype html><title>Hi</title>"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("pages/note.html")).unwrap(),
            "<p>café</p>"
        );
        assert_eq!(
            std::fs::read(dir.join("assets/media/pixel.png")).unwrap(),
            binary
        );
        let expected_total = (files[0].data.len() + files[1].data.len() + binary.len()) as u64;
        assert_eq!(result.total_bytes, expected_total);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_traversal_absolute_duplicate_and_malformed_exports() {
        let dir = temp_dir("static-site-refuse");
        let outside = dir.with_extension("outside.html");
        let _ = std::fs::remove_file(&outside);

        let bad_path = vec![StaticSiteFileInput {
            path: "../outside.html".to_string(),
            encoding: "utf8".to_string(),
            data: "escaped".to_string(),
        }];
        assert!(write_static_site(&dir, &bad_path).is_err());

        let absolute_target = outside.to_string_lossy().into_owned();
        let absolute = vec![StaticSiteFileInput {
            path: absolute_target,
            encoding: "utf8".to_string(),
            data: "escaped".to_string(),
        }];
        assert!(write_static_site(&dir, &absolute).is_err());
        assert!(!outside.exists());

        let duplicate = vec![
            StaticSiteFileInput {
                path: "index.html".to_string(),
                encoding: "utf8".to_string(),
                data: "one".to_string(),
            },
            StaticSiteFileInput {
                path: "index.html".to_string(),
                encoding: "utf8".to_string(),
                data: "two".to_string(),
            },
        ];
        assert!(write_static_site(&dir, &duplicate).is_err());

        let bad_encoding = vec![StaticSiteFileInput {
            path: "index.html".to_string(),
            encoding: "utf16".to_string(),
            data: "x".to_string(),
        }];
        assert!(write_static_site(&dir, &bad_encoding).is_err());

        let bad_base64 = vec![StaticSiteFileInput {
            path: "assets/media/x.png".to_string(),
            encoding: "base64".to_string(),
            data: "not base64!!".to_string(),
        }];
        assert!(write_static_site(&dir, &bad_base64).is_err());

        let empty: Vec<StaticSiteFileInput> = Vec::new();
        assert!(write_static_site(&dir, &empty).is_err());
        assert!(!outside.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_escapes_inside_the_chosen_folder() {
        use std::os::unix::fs::symlink;

        let dir = temp_dir("static-site-symlink");
        let outside = temp_dir("static-site-symlink-outside");
        let target = outside.join("escaped.txt");
        let _ = std::fs::remove_file(&target);

        symlink(&outside, dir.join("assets")).unwrap();
        let via_dir_link = vec![StaticSiteFileInput {
            path: "assets/escaped.txt".to_string(),
            encoding: "utf8".to_string(),
            data: "escape".to_string(),
        }];
        assert!(write_static_site(&dir, &via_dir_link).is_err());
        assert!(!target.exists());

        let file_target = outside.join("real.txt");
        std::fs::write(&file_target, b"outside").unwrap();
        symlink(&file_target, dir.join("index.html")).unwrap();
        let via_file_link = vec![StaticSiteFileInput {
            path: "index.html".to_string(),
            encoding: "utf8".to_string(),
            data: "overwrite".to_string(),
        }];
        assert!(write_static_site(&dir, &via_file_link).is_err());
        assert_eq!(std::fs::read(&file_target).unwrap(), b"outside");

        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(outside);
    }

    #[test]
    fn validates_vault_relative_paths() {
        assert_eq!(
            validate_vault_read_path("Notes/My Note.md").unwrap(),
            vec!["Notes", "My Note.md"]
        );
        assert_eq!(
            validate_vault_read_path("笔记/東京.md").unwrap(),
            vec!["笔记", "東京.md"]
        );
        for bad in [
            "",
            "../secret.md",
            "Notes/../../secret.md",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "Notes\\note.md",
            "Notes//note.md",
            ".obsidian/app.json",
            ".trash/old.md",
            "Notes/.hidden.md",
            "Notes/note.md\u{0}",
            "Notes/line\nbreak.md",
        ] {
            assert!(
                validate_vault_read_path(bad).is_err(),
                "expected unsafe read path to fail: {bad:?}"
            );
        }
        assert_eq!(
            validate_vault_export_path("Notes/My Note.md").unwrap(),
            vec!["Notes", "My Note.md"]
        );
        assert_eq!(
            validate_vault_export_path("Attachments/图 1.png").unwrap(),
            vec!["Attachments", "图 1.png"]
        );
        for bad in [
            "",
            "../outside.md",
            "Notes/../../outside.md",
            "/tmp/outside.md",
            "C:/outside.md",
            "Notes\\note.md",
            ".obsidian/config.json",
            "Notes/.hidden.md",
            "Notes/CON.md",
            "Notes/nul",
            "Notes/bad:name.md",
            "Notes/bad<name.md",
            "Notes/trailing.md ",
            "Notes/trailing.",
            "Notes//note.md",
            "Notes/./note.md",
            "Notes/note.md\u{0}",
            "a/b/c/d/e/f/g/h/i/j/k/l/m.md",
        ] {
            assert!(
                validate_vault_export_path(bad).is_err(),
                "expected unsafe export path to fail: {bad:?}"
            );
        }
        let too_long = format!("Notes/{}.md", "a".repeat(130));
        assert!(validate_vault_export_path(&too_long).is_err());
    }

    #[test]
    fn lists_and_reads_vault_folders_without_following_symlinks() {
        let root = temp_dir("vault-root");
        let outside = temp_dir("vault-outside");
        std::fs::create_dir_all(root.join("Notes")).unwrap();
        std::fs::create_dir_all(root.join("Attachments")).unwrap();
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::create_dir_all(root.join(".trash")).unwrap();
        std::fs::write(root.join("Notes").join("Note.md"), b"# Note").unwrap();
        std::fs::write(root.join("Attachments").join("image.png"), [1u8, 2, 3]).unwrap();
        std::fs::write(root.join(".obsidian").join("app.json"), b"{}").unwrap();
        std::fs::write(root.join(".trash").join("old.md"), b"old").unwrap();
        std::fs::write(root.join("Thumbs.db"), b"junk").unwrap();
        std::fs::write(outside.join("secret.md"), b"secret").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&outside, root.join("Linked")).unwrap();
            symlink(
                outside.join("secret.md"),
                root.join("Notes").join("secret.md"),
            )
            .unwrap();
        }
        let listing = list_vault_files(&root).unwrap();
        let paths: Vec<&str> = listing
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        assert_eq!(paths, vec!["Attachments/image.png", "Notes/Note.md"]);
        assert!(listing
            .skipped
            .iter()
            .any(|entry| entry.path == ".obsidian"));
        assert!(listing.skipped.iter().any(|entry| entry.path == ".trash"));
        assert!(listing
            .skipped
            .iter()
            .any(|entry| entry.path == "Thumbs.db"));
        #[cfg(unix)]
        {
            assert!(listing.skipped.iter().any(|entry| entry.path == "Linked"));
            assert!(listing
                .skipped
                .iter()
                .any(|entry| entry.path == "Notes/secret.md"));
            assert!(read_vault_file(&root, "Linked/secret.md").is_err());
            assert!(read_vault_file(&root, "Notes/secret.md").is_err());
        }
        assert_eq!(read_vault_file(&root, "Notes/Note.md").unwrap(), b"# Note");
        assert_eq!(
            read_vault_file(&root, "Attachments/image.png").unwrap(),
            vec![1u8, 2, 3]
        );
        assert!(read_vault_file(&root, "../vault-outside/secret.md").is_err());
        assert!(read_vault_file(&root, "/etc/passwd").is_err());
        assert!(read_vault_file(&root, ".obsidian/app.json").is_err());
        assert!(read_vault_file(&root, "Notes").is_err());
        assert!(read_vault_file(&root, "Missing.md").is_err());
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(outside);
    }

    #[test]
    fn writes_vault_folder_safely_and_never_clobbers() {
        let parent = temp_dir("vault-write");
        let binary = [0u8, 159, 146, 150, 255, 1, 2, 3];
        let encoded = base64::engine::general_purpose::STANDARD.encode(binary);
        let files = vec![
            VaultFileInput {
                path: "Notes/My Note.md".to_string(),
                encoding: "utf8".to_string(),
                data: "---\ntitle: \"My Note\"\n---\n\nHello café".to_string(),
            },
            VaultFileInput {
                path: "Attachments/图 1.png".to_string(),
                encoding: "base64".to_string(),
                data: encoded.clone(),
            },
        ];
        let first = write_vault_folder(&parent, DEFAULT_VAULT_FOLDER_NAME, &files).unwrap();
        assert_eq!(first.folder_name, "Goosh Vault");
        assert_eq!(first.file_count, 2);
        assert_eq!(
            std::fs::read_to_string(parent.join("Goosh Vault").join("Notes").join("My Note.md"))
                .unwrap(),
            files[0].data
        );
        assert_eq!(
            std::fs::read(
                parent
                    .join("Goosh Vault")
                    .join("Attachments")
                    .join("图 1.png")
            )
            .unwrap(),
            binary
        );

        let second = write_vault_folder(&parent, DEFAULT_VAULT_FOLDER_NAME, &files).unwrap();
        assert_eq!(second.folder_name, "Goosh Vault (2)");
        assert_eq!(
            std::fs::read_to_string(parent.join("Goosh Vault").join("Notes").join("My Note.md"))
                .unwrap(),
            files[0].data
        );
        assert!(parent.join("Goosh Vault (2)").is_dir());

        // An existing empty Goosh Vault folder is reused.
        let empty_parent = temp_dir("vault-empty");
        std::fs::create_dir(empty_parent.join("Goosh Vault")).unwrap();
        let reused = write_vault_folder(&empty_parent, DEFAULT_VAULT_FOLDER_NAME, &files).unwrap();
        assert_eq!(reused.folder_name, "Goosh Vault");
        assert!(empty_parent.join("Goosh Vault/Notes/My Note.md").is_file());

        // Unsafe paths, duplicates and bad payloads are refused before any folder is created.
        let refused_parent = temp_dir("vault-refuse");
        for bad in [
            vec![VaultFileInput {
                path: "../outside.md".to_string(),
                encoding: "utf8".to_string(),
                data: "escape".to_string(),
            }],
            vec![VaultFileInput {
                path: "/tmp/outside.md".to_string(),
                encoding: "utf8".to_string(),
                data: "escape".to_string(),
            }],
            vec![
                VaultFileInput {
                    path: "Notes/Note.md".to_string(),
                    encoding: "utf8".to_string(),
                    data: "one".to_string(),
                },
                VaultFileInput {
                    path: "notes/note.md".to_string(),
                    encoding: "utf8".to_string(),
                    data: "two".to_string(),
                },
            ],
            vec![VaultFileInput {
                path: "Attachments/bad.png".to_string(),
                encoding: "base64".to_string(),
                data: "not base64!!".to_string(),
            }],
        ] {
            assert!(write_vault_folder(&refused_parent, DEFAULT_VAULT_FOLDER_NAME, &bad).is_err());
            assert!(!refused_parent.join("Goosh Vault").exists());
        }
        assert!(write_vault_folder(&refused_parent, "../bad", &files).is_err());
        assert!(write_vault_folder(&refused_parent, "Goosh/Vault", &files).is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = temp_dir("vault-write-outside");
            let symlink_parent = temp_dir("vault-symlink-parent");
            symlink(&outside, symlink_parent.join("Goosh Vault")).unwrap();
            assert!(
                write_vault_folder(&symlink_parent, DEFAULT_VAULT_FOLDER_NAME, &files).is_err()
            );
            assert!(!outside.join("Notes").exists());

            let nested_parent = temp_dir("vault-symlink-nested");
            std::fs::create_dir_all(nested_parent.join("Goosh Vault")).unwrap();
            symlink(&outside, nested_parent.join("Goosh Vault").join("Notes")).unwrap();
            let nested =
                write_vault_folder(&nested_parent, DEFAULT_VAULT_FOLDER_NAME, &files).unwrap();
            assert_eq!(nested.folder_name, "Goosh Vault (2)");
            assert!(!outside.join("My Note.md").exists());
            let _ = std::fs::remove_dir_all(outside);
            let _ = std::fs::remove_dir_all(&symlink_parent);
            let _ = std::fs::remove_dir_all(&nested_parent);
        }
        let _ = std::fs::remove_dir_all(parent);
        let _ = std::fs::remove_dir_all(empty_parent);
        let _ = std::fs::remove_dir_all(refused_parent);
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
