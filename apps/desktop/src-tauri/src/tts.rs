//! Native text-to-speech bridge with one command surface across platforms.
//!
//! macOS shells out to `say` to synthesize cached WAVE clips; Windows uses
//! PowerShell `System.Speech` (`SpeechSynthesizer.SetOutputToWaveFile`).
//! Other platforms return a clear "unavailable" error so the webview can fall
//! back to Web Speech.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::core_bridge;

pub const MAX_TTS_TEXT_CHARS: usize = 4000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoiceInfo {
    pub id: String,
    pub name: String,
    pub lang: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSynthesizeRequest {
    pub text: String,
    #[serde(default)]
    pub voice_id: Option<String>,
    #[serde(default)]
    pub rate: Option<f64>,
    #[serde(default)]
    pub pitch: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TtsClip {
    pub cache_key: String,
    pub path: String,
    pub mime_type: String,
    pub format: String,
    pub cached: bool,
}

pub fn speed_to_wpm(rate: f64) -> u32 {
    let clamped = if rate.is_finite() {
        rate.clamp(0.5, 3.0)
    } else {
        1.0
    };
    ((180.0 * clamped).round() as u32).clamp(80, 400)
}

#[cfg(any(target_os = "windows", test))]
/// Maps a web playback speed multiplier (0.5×–3×) onto SAPI's -10..10 rate
/// scale, where each step is roughly 2^(1/10).
pub fn speed_to_sapi_rate(rate: f64) -> i32 {
    let clamped = if rate.is_finite() {
        rate.clamp(0.5, 3.0)
    } else {
        1.0
    };
    ((clamped.log2() * 10.0).round() as i32).clamp(-10, 10)
}

fn validate_text(text: &str) -> Result<(), String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("No text to speak.".to_string());
    }
    if text.chars().count() > MAX_TTS_TEXT_CHARS {
        return Err("Text is too long for a single speech clip.".to_string());
    }
    Ok(())
}

fn sanitize_voice(voice_id: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = voice_id.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if raw.len() > 120 || raw.chars().any(|ch| ch.is_control()) {
        return Err("Unsupported voice identifier.".to_string());
    }
    Ok(Some(raw.to_string()))
}

pub fn parse_say_voices(output: &str) -> Vec<TtsVoiceInfo> {
    let mut voices = Vec::new();
    for line in output.lines() {
        let before_comment = line.split('#').next().unwrap_or("").trim_end();
        if before_comment.trim().is_empty() {
            continue;
        }
        let Some((name, lang)) = before_comment.rsplit_once(char::is_whitespace) else {
            continue;
        };
        let name = name.trim();
        let lang = lang.trim();
        if name.is_empty() || lang.is_empty() {
            continue;
        }
        if voices.iter().any(|v: &TtsVoiceInfo| v.id == name) {
            continue;
        }
        voices.push(TtsVoiceInfo {
            id: name.to_string(),
            name: format!("{name} ({})", lang.replace('_', "-")),
            lang: lang.replace('_', "-"),
        });
    }
    voices.sort_by_key(|voice| voice.name.to_lowercase());
    voices
}

#[cfg(any(target_os = "windows", test))]
pub fn parse_windows_voices(output: &str) -> Vec<TtsVoiceInfo> {
    let mut voices = Vec::new();
    for line in output.lines() {
        let line = line.trim().trim_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split('|');
        let Some(name) = parts.next().map(str::trim).filter(|n| !n.is_empty()) else {
            continue;
        };
        let culture = parts
            .next()
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .unwrap_or("en-US");
        if voices.iter().any(|v: &TtsVoiceInfo| v.id == name) {
            continue;
        }
        voices.push(TtsVoiceInfo {
            id: name.to_string(),
            name: format!("{name} ({culture})"),
            lang: culture.to_string(),
        });
    }
    voices.sort_by_key(|voice| voice.name.to_lowercase());
    voices
}

fn cache_key(text: &str, voice_id: Option<&str>, rate: f64, pitch: f64) -> String {
    core_bridge::native_tts_cache_key(text, voice_id, rate, pitch)
}

fn clip_is_ready(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Ok(meta) => meta.len() > 44,
        Err(_) => false,
    }
}

fn ensure_cache_dir(cache_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(cache_dir)
        .map_err(|e| format!("Could not create speech cache directory: {e}"))
}

fn temp_audio_path(cache_dir: &Path, key: &str) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    cache_dir.join(format!(".{key}.{stamp}.tmp.wav"))
}

pub fn synthesize_to_file(
    text: &str,
    voice_id: Option<&str>,
    rate: f64,
    pitch: f64,
    cache_dir: &Path,
) -> Result<TtsClip, String> {
    validate_text(text)?;
    let voice = sanitize_voice(voice_id)?;
    ensure_cache_dir(cache_dir)?;
    let key = cache_key(text, voice.as_deref(), rate, pitch);
    let target = cache_dir.join(format!("{key}.wav"));
    if clip_is_ready(&target) {
        return Ok(TtsClip {
            cache_key: key,
            path: target.to_string_lossy().into_owned(),
            mime_type: "audio/wav".to_string(),
            format: "wav".to_string(),
            cached: true,
        });
    }
    let tmp = temp_audio_path(cache_dir, &key);
    let result = synthesize_platform(text, voice.as_deref(), rate, &tmp);
    match result {
        Ok(()) if clip_is_ready(&tmp) => {
            std::fs::rename(&tmp, &target)
                .map_err(|e| format!("Could not store speech clip: {e}"))?;
            Ok(TtsClip {
                cache_key: key,
                path: target.to_string_lossy().into_owned(),
                mime_type: "audio/wav".to_string(),
                format: "wav".to_string(),
                cached: false,
            })
        }
        Ok(()) => {
            let _ = std::fs::remove_file(&tmp);
            Err("Native speech produced an empty audio clip.".to_string())
        }
        Err(err) => {
            let _ = std::fs::remove_file(&tmp);
            Err(err)
        }
    }
}

#[cfg(target_os = "macos")]
fn synthesize_platform(
    text: &str,
    voice: Option<&str>,
    rate: f64,
    target: &Path,
) -> Result<(), String> {
    let wpm = speed_to_wpm(rate).to_string();
    let mut cmd = Command::new("say");
    if let Some(voice) = voice {
        cmd.arg("-v").arg(voice);
    }
    cmd.arg("-r")
        .arg(&wpm)
        .arg("-o")
        .arg(target)
        .arg("--file-format=WAVE")
        .arg("--data-format=LEI16@22050")
        .arg("--")
        .arg(text)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "Native speech is unavailable: the macOS `say` tool was not found.".to_string()
        } else {
            format!("Native speech could not start: {e}")
        }
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            "Native speech synthesis failed.".to_string()
        } else {
            format!("Native speech synthesis failed: {detail}")
        });
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn list_voices() -> Result<Vec<TtsVoiceInfo>, String> {
    let output = Command::new("say")
        .arg("-v")
        .arg("?")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "Native speech is unavailable: the macOS `say` tool was not found.".to_string()
            } else {
                format!("Native speech voices could not be listed: {e}")
            }
        })?;
    if !output.status.success() {
        return Err("Native speech voices could not be listed.".to_string());
    }
    Ok(parse_say_voices(&String::from_utf8_lossy(&output.stdout)))
}

#[cfg(target_os = "windows")]
const WINDOWS_SYNTH_SCRIPT: &str = r#"
Add-Type -AssemblyName System.Speech
$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:GOOSH_TTS_TEXT_B64))
$voice = $env:GOOSH_TTS_VOICE
$rate = [int]$env:GOOSH_TTS_RATE
$out = $env:GOOSH_TTS_OUT
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($voice) { $s.SelectVoice($voice) }
$s.Rate = [Math]::Max(-10, [Math]::Min(10, $rate))
$s.SetOutputToWaveFile($out)
$s.Speak($text)
$s.Dispose()
"#;

#[cfg(target_os = "windows")]
fn synthesize_platform(
    text: &str,
    voice: Option<&str>,
    rate: f64,
    target: &Path,
) -> Result<(), String> {
    use base64::Engine as _;
    let text_b64 = base64::engine::general_purpose::STANDARD.encode(text.as_bytes());
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        WINDOWS_SYNTH_SCRIPT,
    ])
    .env("GOOSH_TTS_TEXT_B64", text_b64)
    .env("GOOSH_TTS_VOICE", voice.unwrap_or(""))
    .env("GOOSH_TTS_RATE", speed_to_sapi_rate(rate).to_string())
    .env("GOOSH_TTS_OUT", target.as_os_str())
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "Native speech is unavailable: Windows PowerShell was not found.".to_string()
        } else {
            format!("Native speech could not start: {e}")
        }
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            "Native speech synthesis failed.".to_string()
        } else {
            format!("Native speech synthesis failed: {detail}")
        });
    }
    Ok(())
}

#[cfg(target_os = "windows")]
const WINDOWS_VOICE_SCRIPT: &str = r#"
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
foreach ($v in $s.GetInstalledVoices()) {
  $i = $v.VoiceInfo
  Write-Output ("{0}|{1}|{2}" -f $i.Name, $i.Culture.Name, $i.Gender)
}
$s.Dispose()
"#;

#[cfg(target_os = "windows")]
pub fn list_voices() -> Result<Vec<TtsVoiceInfo>, String> {
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            WINDOWS_VOICE_SCRIPT,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "Native speech is unavailable: Windows PowerShell was not found.".to_string()
            } else {
                format!("Native speech voices could not be listed: {e}")
            }
        })?;
    if !output.status.success() {
        return Err("Native speech voices could not be listed.".to_string());
    }
    Ok(parse_windows_voices(&String::from_utf8_lossy(
        &output.stdout,
    )))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn synthesize_platform(
    _text: &str,
    _voice: Option<&str>,
    _rate: f64,
    _target: &Path,
) -> Result<(), String> {
    Err("Native speech is not available on this platform.".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn list_voices() -> Result<Vec<TtsVoiceInfo>, String> {
    Err("Native speech is not available on this platform.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("goosh-tts-{name}-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn speed_conversions_clamp_and_scale() {
        assert_eq!(speed_to_wpm(1.0), 180);
        assert_eq!(speed_to_wpm(2.0), 360);
        assert_eq!(speed_to_wpm(0.5), 90);
        assert_eq!(speed_to_wpm(10.0), 400);
        assert_eq!(speed_to_wpm(0.0), 90);
        assert_eq!(speed_to_wpm(f64::NAN), 180);
        assert_eq!(speed_to_sapi_rate(1.0), 0);
        assert_eq!(speed_to_sapi_rate(2.0), 10);
        assert_eq!(speed_to_sapi_rate(0.5), -10);
        assert_eq!(speed_to_sapi_rate(3.0), 10);
    }

    #[test]
    fn parses_macos_say_voice_list() {
        let raw = "\
Albert              en_US    # Hello! My name is Albert.
Samantha            en_US    # Hello! My name is Samantha.
Grandma (English (UK)) en_GB  # Hello! My name is Grandma.
BadLineWithoutLocale
";
        let voices = parse_say_voices(raw);
        assert_eq!(voices.len(), 3);
        assert!(voices
            .iter()
            .any(|v| v.id == "Samantha" && v.lang == "en-US"));
        let grandma = voices
            .iter()
            .find(|v| v.id == "Grandma (English (UK))")
            .unwrap();
        assert_eq!(grandma.lang, "en-GB");
        assert_eq!(grandma.name, "Grandma (English (UK)) (en-GB)");
    }

    #[test]
    fn parses_windows_sapi_voice_list() {
        let raw = "\u{feff}Microsoft Zira Desktop|en-US|Female\r\nMicrosoft David Desktop|en-US|Male\r\n\r\n";
        let voices = parse_windows_voices(raw);
        assert_eq!(voices.len(), 2);
        assert_eq!(voices[0].id, "Microsoft David Desktop");
        assert_eq!(voices[1].name, "Microsoft Zira Desktop (en-US)");
    }

    #[test]
    fn rejects_invalid_requests() {
        let dir = temp_dir("invalid");
        assert!(synthesize_to_file("   ", None, 1.0, 0.0, &dir).is_err());
        assert!(
            synthesize_to_file(&"a".repeat(MAX_TTS_TEXT_CHARS + 1), None, 1.0, 0.0, &dir).is_err()
        );
        assert!(synthesize_to_file("hello", Some("bad\nvoice"), 1.0, 0.0, &dir).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_say_synthesizes_wave_clip_and_reuses_cache() {
        let dir = temp_dir("say");
        let first = synthesize_to_file(
            "Goosh desktop speech test.",
            Some("Samantha"),
            1.0,
            0.0,
            &dir,
        )
        .expect("say should synthesize a WAVE clip on macOS");
        assert_eq!(first.mime_type, "audio/wav");
        assert!(!first.cached);
        let bytes = std::fs::read(&first.path).unwrap();
        assert!(bytes.len() > 44);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let second = synthesize_to_file(
            "Goosh desktop speech test.",
            Some("Samantha"),
            1.0,
            0.0,
            &dir,
        )
        .unwrap();
        assert!(second.cached);
        assert_eq!(second.cache_key, first.cache_key);
        assert_eq!(second.path, first.path);

        let voices = list_voices().expect("say -v ? should list voices");
        assert!(!voices.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }
}
