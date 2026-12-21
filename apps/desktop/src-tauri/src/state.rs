//! Application state shared by Tauri commands.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::Manager;

use crate::db::Db;

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub pdfs_dir: PathBuf,
    pub db_path: PathBuf,
    pub tts_cache_dir: PathBuf,
}

pub struct AppState {
    pub db: Mutex<Db>,
    pub paths: AppPaths,
}

impl AppState {
    pub fn from_app(app: &tauri::AppHandle) -> Result<Self, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Could not resolve app data directory: {e}"))?;
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("Could not resolve app cache directory: {e}"))?;
        Self::new(data_dir, cache_dir)
    }

    pub fn new(data_dir: PathBuf, cache_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Could not create app data directory: {e}"))?;
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Could not create app cache directory: {e}"))?;
        let pdfs_dir = data_dir.join("pdfs");
        let db_path = data_dir.join("goosh.sqlite3");
        let tts_cache_dir = cache_dir.join("tts");
        let db = Db::open(&db_path)?;
        Ok(Self {
            db: Mutex::new(db),
            paths: AppPaths {
                data_dir,
                pdfs_dir,
                db_path,
                tts_cache_dir,
            },
        })
    }

    #[cfg(test)]
    pub fn for_tests(data_dir: PathBuf, cache_dir: PathBuf) -> Result<Self, String> {
        Self::new(data_dir, cache_dir)
    }
}
