//! Desktop quick-capture shortcut, config and window lifecycle.
//!
//! The global shortcut is configurable from Settings and persisted in
//! `quick-capture.json` under the app data directory. Registration failures
//! never block startup: the status command reports a non-blocking error and
//! the in-app Quick capture command keeps working.

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{
    GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

pub const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
pub const QUICK_CAPTURE_CONFIG_FILE: &str = "quick-capture.json";
pub const QUICK_CAPTURE_MAX_ACCELERATOR_LEN: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickCaptureConfig {
    pub accelerator: String,
}

impl Default for QuickCaptureConfig {
    fn default() -> Self {
        Self {
            accelerator: default_accelerator().to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickCaptureStatus {
    pub accelerator: String,
    pub default_accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
    pub platform: String,
    pub available: bool,
}

struct QuickCaptureRuntime {
    accelerator: String,
    registered: bool,
    error: Option<String>,
}

pub struct QuickCaptureState {
    path: PathBuf,
    inner: Mutex<QuickCaptureRuntime>,
}

impl QuickCaptureState {
    fn status_from(runtime: &QuickCaptureRuntime) -> QuickCaptureStatus {
        QuickCaptureStatus {
            accelerator: runtime.accelerator.clone(),
            default_accelerator: default_accelerator().to_string(),
            registered: runtime.registered,
            error: runtime.error.clone(),
            platform: std::env::consts::OS.to_string(),
            available: true,
        }
    }

    pub fn status(&self) -> QuickCaptureStatus {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Self::status_from(&guard)
    }
}

pub fn default_accelerator() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Command+Shift+Space"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Ctrl+Shift+Space"
    }
}

/// Validates an accelerator for a global shortcut. Requires at least one of
/// Ctrl/Cmd/Alt/Super so a typing key cannot be captured system-wide.
pub fn validate_accelerator(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a shortcut such as Ctrl+Shift+Space.".to_string());
    }
    if trimmed.len() > QUICK_CAPTURE_MAX_ACCELERATOR_LEN {
        return Err("Shortcut is too long.".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_control()) {
        return Err("Shortcut cannot contain control characters.".to_string());
    }
    let shortcut = Shortcut::from_str(trimmed)
        .map_err(|_| format!("“{trimmed}” is not a valid shortcut. Use modifiers plus one key, for example Ctrl+Shift+Space."))?;
    let safe_modifiers = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
    if (shortcut.mods & safe_modifiers).is_empty() {
        return Err("Include Ctrl, Cmd, Alt, or Super in the shortcut.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn load_config(path: &Path) -> QuickCaptureConfig {
    let fallback = QuickCaptureConfig::default();
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(_) => return fallback,
    };
    let parsed: QuickCaptureConfig = match serde_json::from_str(&raw) {
        Ok(value) => value,
        Err(_) => return fallback,
    };
    match validate_accelerator(&parsed.accelerator) {
        Ok(accelerator) => QuickCaptureConfig { accelerator },
        Err(_) => fallback,
    }
}

pub fn save_config(path: &Path, config: &QuickCaptureConfig) -> Result<(), String> {
    let validated = validate_accelerator(&config.accelerator)?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create shortcut settings folder: {error}"))?;
        }
    }
    let payload = serde_json::to_string_pretty(&QuickCaptureConfig {
        accelerator: validated,
    })
    .map_err(|error| error.to_string())?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, format!("{payload}\n"))
        .map_err(|error| format!("Could not save shortcut setting: {error}"))?;
    std::fs::rename(&temp, path)
        .map_err(|error| format!("Could not save shortcut setting: {error}"))?;
    Ok(())
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(QUICK_CAPTURE_CONFIG_FILE))
        .unwrap_or_else(|_| PathBuf::from(QUICK_CAPTURE_CONFIG_FILE))
}

/// Registers the persisted shortcut at startup. Never fails app launch.
pub fn init(app: &AppHandle) {
    let path = config_path(app);
    let config = load_config(&path);
    let accelerator = config.accelerator;
    let (registered, error) = match validate_accelerator(&accelerator) {
        Ok(validated) => match app.global_shortcut().register(validated.as_str()) {
            Ok(()) => (true, None),
            Err(error) => (
                false,
                Some(format!(
                    "Global shortcut “{validated}” could not be registered ({error}). Use “Quick capture” in the command palette or choose another shortcut in Settings."
                )),
            ),
        },
        Err(error) => (false, Some(error)),
    };
    if let Some(message) = &error {
        eprintln!("Goosh: {message}");
    }
    app.manage(QuickCaptureState {
        path,
        inner: Mutex::new(QuickCaptureRuntime {
            accelerator,
            registered,
            error,
        }),
    });
}

pub fn on_shortcut(app: &AppHandle, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    let handle = app.clone();
    let dispatched = app.run_on_main_thread(move || {
        if let Err(error) = show_window(&handle) {
            eprintln!("Goosh: {error}");
        }
    });
    if dispatched.is_err() {
        if let Err(error) = show_window(app) {
            eprintln!("Goosh: {error}");
        }
    }
}

fn show_window(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        window
            .show()
            .map_err(|error| format!("Could not show quick capture: {error}"))?;
        let _ = window.unminimize();
        window
            .set_focus()
            .map_err(|error| format!("Could not focus quick capture: {error}"))?;
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_WINDOW_LABEL,
        WebviewUrl::App("quick-capture.html".into()),
    )
    .title("Quick capture")
    .inner_size(560.0, 380.0)
    .min_inner_size(420.0, 300.0)
    .resizable(true)
    .always_on_top(true)
    .center()
    .build()
    .map_err(|error| format!("Could not open quick capture: {error}"))?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

fn hide_window(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_WINDOW_LABEL) {
        window
            .hide()
            .map_err(|error| format!("Could not hide quick capture: {error}"))?;
    }
    Ok(())
}

fn apply_accelerator(
    app: &AppHandle,
    state: &QuickCaptureState,
    requested: &str,
) -> Result<QuickCaptureStatus, String> {
    let validated = validate_accelerator(requested)?;
    let (old, was_registered) = {
        let guard = state
            .inner
            .lock()
            .map_err(|_| "Quick capture settings lock is unavailable.".to_string())?;
        (guard.accelerator.clone(), guard.registered)
    };
    let shortcuts = app.global_shortcut();
    if was_registered {
        let _ = shortcuts.unregister(old.as_str());
    }
    match shortcuts.register(validated.as_str()) {
        Ok(()) => {
            let config = QuickCaptureConfig {
                accelerator: validated.clone(),
            };
            let save_error = save_config(&state.path, &config)
                .err()
                .map(|error| format!("Shortcut registered, but could not be saved: {error}"));
            let mut guard = state
                .inner
                .lock()
                .map_err(|_| "Quick capture settings lock is unavailable.".to_string())?;
            guard.accelerator = validated;
            guard.registered = true;
            guard.error = save_error;
            Ok(QuickCaptureState::status_from(&guard))
        }
        Err(error) => {
            let restored = shortcuts.register(old.as_str()).is_ok();
            let message = format!(
                "Could not register “{validated}” ({error}). {}",
                if restored {
                    "The previous shortcut is still active."
                } else {
                    "In-app Quick capture still works; choose another shortcut."
                }
            );
            let mut guard = state
                .inner
                .lock()
                .map_err(|_| "Quick capture settings lock is unavailable.".to_string())?;
            guard.registered = restored;
            guard.error = Some(message.clone());
            Err(message)
        }
    }
}

fn reset_accelerator(
    app: &AppHandle,
    state: &QuickCaptureState,
) -> Result<QuickCaptureStatus, String> {
    let default = default_accelerator().to_string();
    let (old, was_registered) = {
        let guard = state
            .inner
            .lock()
            .map_err(|_| "Quick capture settings lock is unavailable.".to_string())?;
        (guard.accelerator.clone(), guard.registered)
    };
    let shortcuts = app.global_shortcut();
    if was_registered {
        let _ = shortcuts.unregister(old.as_str());
    }
    let registration_error = shortcuts.register(default.as_str()).err().map(|error| {
        format!(
            "Global shortcut “{default}” could not be registered ({error}). Use “Quick capture” in the command palette or choose another shortcut."
        )
    });
    let config = QuickCaptureConfig {
        accelerator: default.clone(),
    };
    let save_error = save_config(&state.path, &config)
        .err()
        .map(|error| format!("Shortcut reset, but could not be saved: {error}"));
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Quick capture settings lock is unavailable.".to_string())?;
    guard.accelerator = default;
    guard.registered = registration_error.is_none();
    guard.error = registration_error.or(save_error);
    Ok(QuickCaptureState::status_from(&guard))
}

#[tauri::command]
pub fn quick_capture_status(state: State<'_, QuickCaptureState>) -> QuickCaptureStatus {
    state.status()
}

#[tauri::command]
pub fn quick_capture_set_shortcut(
    app: AppHandle,
    state: State<'_, QuickCaptureState>,
    accelerator: String,
) -> Result<QuickCaptureStatus, String> {
    apply_accelerator(&app, state.inner(), &accelerator)
}

#[tauri::command]
pub fn quick_capture_reset_shortcut(
    app: AppHandle,
    state: State<'_, QuickCaptureState>,
) -> Result<QuickCaptureStatus, String> {
    reset_accelerator(&app, state.inner())
}

#[tauri::command]
pub fn quick_capture_show(app: AppHandle) -> Result<(), String> {
    show_window(&app)
}

#[tauri::command]
pub fn quick_capture_hide(app: AppHandle) -> Result<(), String> {
    hide_window(&app)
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
        let dir = std::env::temp_dir().join(format!("goosh-quick-capture-{name}-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validates_shortcut_accelerators_strictly() {
        assert_eq!(
            validate_accelerator("  Ctrl+Shift+Space ").unwrap(),
            "Ctrl+Shift+Space"
        );
        assert_eq!(
            validate_accelerator("CommandOrControl+Shift+Space").unwrap(),
            "CommandOrControl+Shift+Space"
        );
        assert_eq!(validate_accelerator("Alt+Shift+K").unwrap(), "Alt+Shift+K");
        for bad in [
            "",
            "   ",
            "Space",
            "A",
            "Shift+Space",
            "Ctrl+",
            "Ctrl+A+B",
            "Ctrl+Shift+",
            "Ctrl+\nShift+Space",
            "Ctrl+Shift+\u{0007}",
            "Ctrl+Shift+Spaceeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        ] {
            assert!(
                validate_accelerator(bad).is_err(),
                "expected invalid accelerator: {bad:?}"
            );
        }
    }

    #[test]
    fn config_round_trips_and_falls_back_to_default() {
        let dir = temp_dir("config");
        let path = dir.join(QUICK_CAPTURE_CONFIG_FILE);
        let default = QuickCaptureConfig::default();
        assert_eq!(default.accelerator, default_accelerator());
        assert_eq!(load_config(&path), default);

        let custom = QuickCaptureConfig {
            accelerator: "Ctrl+Shift+N".to_string(),
        };
        save_config(&path, &custom).unwrap();
        assert_eq!(load_config(&path), custom);

        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(load_config(&path), default);

        std::fs::write(&path, r#"{"accelerator":"Shift+Space"}"#).unwrap();
        assert_eq!(load_config(&path), default);

        std::fs::write(&path, r#"{"accelerator":""}"#).unwrap();
        assert_eq!(load_config(&path), default);

        std::fs::write(&path, r#"{"accelerator":"Ctrl+Shift+Space"}"#).unwrap();
        assert_eq!(
            load_config(&path),
            QuickCaptureConfig {
                accelerator: "Ctrl+Shift+Space".to_string()
            }
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn status_serializes_camel_case_fields() {
        let status = QuickCaptureStatus {
            accelerator: "Ctrl+Shift+Space".to_string(),
            default_accelerator: "Ctrl+Shift+Space".to_string(),
            registered: false,
            error: Some("busy".to_string()),
            platform: "macos".to_string(),
            available: true,
        };
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["defaultAccelerator"], "Ctrl+Shift+Space");
        assert_eq!(value["registered"], false);
        assert_eq!(value["error"], "busy");
        assert_eq!(value["available"], true);
    }
}
