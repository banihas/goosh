//! Small string helpers that keep Rust behavior aligned with JavaScript/Dart
//! UTF-16 string semantics used by the existing Goosh clients.

/// Length in UTF-16 code units (JavaScript `String.prototype.length`).
#[inline]
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Decode UTF-16 code units, replacing unpaired surrogates with U+FFFD.
#[inline]
pub fn utf16_to_string(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

/// JavaScript `/\s/` whitespace predicate (WhiteSpace + LineTerminator).
///
/// Differs from Rust's `char::is_whitespace`: JS excludes U+0085 and includes
/// U+FEFF (BOM/ZWNBSP).
#[inline]
pub fn js_is_whitespace(ch: char) -> bool {
    ch == '\u{FEFF}' || (ch.is_whitespace() && ch != '\u{0085}')
}

/// JavaScript `String.prototype.trimStart`.
pub fn js_trim_start(s: &str) -> &str {
    for (idx, ch) in s.char_indices() {
        if !js_is_whitespace(ch) {
            return &s[idx..];
        }
    }
    ""
}

/// JavaScript `String.prototype.trimEnd`.
pub fn js_trim_end(s: &str) -> &str {
    let mut end = s.len();
    for (idx, ch) in s.char_indices().rev() {
        if js_is_whitespace(ch) {
            end = idx;
        } else {
            break;
        }
    }
    &s[..end]
}

/// JavaScript `String.prototype.trim`.
#[inline]
pub fn js_trim(s: &str) -> &str {
    js_trim_end(js_trim_start(s))
}

/// Collapse runs of JavaScript whitespace to a single ASCII space and trim,
/// matching `text.replace(/\s+/g, ' ').trim()`.
pub fn collapse_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pending_space = false;
    for ch in s.chars() {
        if js_is_whitespace(ch) {
            if !out.is_empty() {
                pending_space = true;
            }
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.push(ch);
        }
    }
    out
}

/// Clip a UTF-16 unit vector to the given inclusive-start/exclusive-end range.
#[inline]
pub fn utf16_slice(units: &[u16], start: usize, end: usize) -> String {
    let len = units.len();
    let a = start.min(len);
    let b = end.min(len).max(a);
    utf16_to_string(&units[a..b])
}

/// Test whether a JS regex `\s` unit is whitespace. Non-BMP units cannot be
/// JS whitespace, so surrogate halves return false.
#[inline]
pub fn js_unit_is_whitespace(unit: u16) -> bool {
    if unit > 0x7F {
        return char::from_u32(unit as u32)
            .map(js_is_whitespace)
            .unwrap_or(false);
    }
    matches!(unit, 0x09..=0x0D | 0x20)
}
