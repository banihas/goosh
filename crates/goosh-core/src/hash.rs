//! Deterministic hashing and cache keys shared across platforms.

use sha2::{Digest, Sha256};

/// Lowercase SHA-256 hex digest (`crypto.subtle.digest` / Dart `sha256`).
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// 32-bit FNV-1a over a JavaScript string's UTF-16 code units (`fnv1a32` in
/// `apps/web/src/lib/hash.ts`).
pub fn fnv1a32(input: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for unit in input.encode_utf16() {
        hash ^= unit as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// 8-digit FNV-1a hex used by the web hash fallback.
pub fn fnv1a_hex(bytes: &[u8]) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in bytes {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

/// Web content-hash fallback format (`fnv-<8 hex>`).
pub fn fnv_content_hash(bytes: &[u8]) -> String {
    format!("fnv-{}", fnv1a_hex(bytes))
}

/// Flutter TTS segment cache key:
/// `SHA-256("v1\n<providerId>\n<modelId>\n<voiceId or "">\nmp3\n<text>")`.
///
/// Playback speed is intentionally excluded because the player applies it,
/// so a cached mp3 is reusable across speeds.
pub fn tts_cache_key(
    provider_id: &str,
    model_id: &str,
    voice_id: Option<&str>,
    text: &str,
) -> String {
    let payload = format!(
        "v1\n{}\n{}\n{}\nmp3\n{}",
        provider_id,
        model_id,
        voice_id.unwrap_or(""),
        text
    );
    sha256_hex(payload.as_bytes())
}

/// Extended narration cache key including speed and pitch, prefixed with
/// `v2` so it never collides with the Flutter `v1` key space. Use this for
/// providers that bake speed/pitch into the returned audio.
pub fn narration_cache_key(
    provider_id: &str,
    model_id: &str,
    voice_id: Option<&str>,
    speed: f64,
    pitch: f64,
    text: &str,
) -> String {
    let payload = format!(
        "v2\n{}\n{}\n{}\nmp3\nspeed={:.3}\npitch={:.3}\n{}",
        provider_id,
        model_id,
        voice_id.unwrap_or(""),
        speed,
        pitch,
        text
    );
    sha256_hex(payload.as_bytes())
}
