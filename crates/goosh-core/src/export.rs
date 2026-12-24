//! Annotation export rendering (Markdown, JSON, plain text, HTML) and backup
//! JSON validation/serialization, ported from Flutter
//! `lib/features/reader/annotation_export.dart` and
//! `lib/features/backup/backup_service.dart`.

use std::fmt::Write as _;
use std::sync::LazyLock;

use fancy_regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::util::{collapse_whitespace, js_trim};

// ---- Annotation export types ---------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportHighlight {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub chapter_title: String,
    #[serde(default)]
    pub paragraph_id: String,
    #[serde(default)]
    pub start_offset: i64,
    #[serde(default)]
    pub end_offset: i64,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportNote {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub chapter_title: String,
    #[serde(default)]
    pub paragraph_id: String,
    #[serde(default)]
    pub start_offset: i64,
    #[serde(default)]
    pub end_offset: i64,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportBookmark {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub chapter_title: String,
    #[serde(default)]
    pub paragraph_id: String,
    #[serde(default)]
    pub char_offset: i64,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportImageHighlight {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub target_kind: String,
    #[serde(default)]
    pub figure_id: Option<String>,
    #[serde(default)]
    pub page_number: i32,
    #[serde(default)]
    pub left: f64,
    #[serde(default)]
    pub top: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

impl ExportImageHighlight {
    pub fn target_description(&self) -> String {
        if self.target_kind == "page" {
            return format!("Page {}", self.page_number);
        }
        let clean = js_trim(&self.label);
        if clean.is_empty() {
            format!("Figure (page {})", self.page_number)
        } else {
            format!("{clean} (page {})", self.page_number)
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportPosition {
    #[serde(default)]
    pub chapter_title: String,
    #[serde(default)]
    pub paragraph_id: String,
    #[serde(default)]
    pub char_offset: i64,
    #[serde(default)]
    pub percent: f64,
    #[serde(default)]
    pub finished: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationExportData {
    #[serde(default)]
    pub book_title: String,
    #[serde(default)]
    pub book_author: String,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub highlights: Vec<ExportHighlight>,
    #[serde(default)]
    pub notes: Vec<ExportNote>,
    #[serde(default)]
    pub bookmarks: Vec<ExportBookmark>,
    #[serde(default)]
    pub image_highlights: Vec<ExportImageHighlight>,
    #[serde(default)]
    pub reading_position: Option<ExportPosition>,
    #[serde(default)]
    pub listening_position: Option<ExportPosition>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AnnotationExportOptions {
    pub include_highlights: bool,
    pub include_notes: bool,
    pub include_bookmarks: bool,
    pub include_image_highlights: bool,
    pub include_positions: bool,
}

impl Default for AnnotationExportOptions {
    fn default() -> Self {
        Self {
            include_highlights: true,
            include_notes: true,
            include_bookmarks: true,
            include_image_highlights: true,
            include_positions: true,
        }
    }
}

// ---- Escaping helpers ----------------------------------------------------

pub fn escape_html_text(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn escape_markdown_inline(input: &str, single_line: bool) -> String {
    let mut text = input.to_string();
    if single_line {
        text = collapse_whitespace(&text);
    }
    text = text.replace('\\', "\\\\");
    text = text.replace('&', "&amp;");
    text = text.replace('<', "&lt;");
    text = text.replace('>', "&gt;");
    for ch in ['`', '*', '_', '[', ']', '#', '|'] {
        text = text.replace(ch, &format!("\\{ch}"));
    }
    text
}

static LIST_MARKER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(\s*)([-+]|[0-9]+[.)])(\s)").unwrap());

pub fn escape_markdown_body(input: &str) -> String {
    let normalized = input.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = normalized
        .split('\n')
        .map(|line| {
            let escaped = escape_markdown_inline(line, false);
            if let Ok(Some(caps)) = LIST_MARKER_RE.captures(&escaped) {
                let full = caps.get(0).unwrap();
                let g1 = caps.get(1).map(|m| m.as_str()).unwrap_or("");
                let g2 = caps.get(2).map(|m| m.as_str()).unwrap_or("");
                let g3 = caps.get(3).map(|m| m.as_str()).unwrap_or("");
                format!("{g1}\\{g2}{g3}{}", &escaped[full.end()..])
            } else {
                escaped
            }
        })
        .collect();
    lines.join("\n")
}

pub fn export_file_base_name(title: &str) -> String {
    let lowered = js_trim(title).to_lowercase();
    let mut cleaned = String::new();
    let mut last_dash = false;
    for ch in lowered.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            cleaned.push(ch);
            last_dash = false;
        } else if !last_dash {
            cleaned.push('-');
            last_dash = true;
        }
    }
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "goosh-annotations".to_string()
    } else {
        trimmed.to_string()
    }
}

fn percent_round(percent: f64) -> i64 {
    (percent.clamp(0.0, 1.0) * 100.0).round() as i64
}

fn round4(value: f64) -> f64 {
    format!("{value:.4}").parse::<f64>().unwrap_or(value)
}

fn region_string(h: &ExportImageHighlight) -> String {
    format!(
        "left {}%, top {}%, width {}%, height {}%",
        (h.left * 100.0).round() as i64,
        (h.top * 100.0).round() as i64,
        (h.width * 100.0).round() as i64,
        (h.height * 100.0).round() as i64
    )
}

fn json_highlight(h: &ExportHighlight) -> Value {
    json!({
        "id": h.id,
        "chapter": h.chapter_title,
        "paragraphId": h.paragraph_id,
        "startOffset": h.start_offset,
        "endOffset": h.end_offset,
        "text": h.text,
        "createdAt": h.created_at,
    })
}

fn json_note(n: &ExportNote) -> Value {
    json!({
        "id": n.id,
        "chapter": n.chapter_title,
        "paragraphId": n.paragraph_id,
        "startOffset": n.start_offset,
        "endOffset": n.end_offset,
        "context": n.context,
        "text": n.text,
        "createdAt": n.created_at,
        "updatedAt": n.updated_at,
    })
}

fn json_bookmark(b: &ExportBookmark) -> Value {
    json!({
        "id": b.id,
        "chapter": b.chapter_title,
        "paragraphId": b.paragraph_id,
        "charOffset": b.char_offset,
        "snippet": b.snippet,
        "createdAt": b.created_at,
    })
}

fn json_image_highlight(h: &ExportImageHighlight) -> Value {
    let mut map = Map::new();
    map.insert("id".into(), json!(h.id));
    map.insert("targetKind".into(), json!(h.target_kind));
    if let Some(figure_id) = &h.figure_id {
        map.insert("figureId".into(), json!(figure_id));
    }
    map.insert("pageNumber".into(), json!(h.page_number));
    map.insert(
        "rect".into(),
        json!({
            "left": round4(h.left),
            "top": round4(h.top),
            "width": round4(h.width),
            "height": round4(h.height),
        }),
    );
    if !js_trim(&h.label).is_empty() {
        map.insert("label".into(), json!(h.label));
    }
    if let Some(note) = &h.note {
        if !js_trim(note).is_empty() {
            map.insert("note".into(), json!(note));
        }
    }
    map.insert("createdAt".into(), json!(h.created_at));
    map.insert("updatedAt".into(), json!(h.updated_at));
    Value::Object(map)
}

fn json_position(p: &ExportPosition) -> Value {
    let mut map = Map::new();
    map.insert("chapter".into(), json!(p.chapter_title));
    map.insert("paragraphId".into(), json!(p.paragraph_id));
    map.insert("charOffset".into(), json!(p.char_offset));
    map.insert("percent".into(), json!(round4(p.percent)));
    if p.finished {
        map.insert("finished".into(), json!(true));
    }
    Value::Object(map)
}

// ---- Markdown ------------------------------------------------------------

pub fn build_annotation_markdown(
    data: &AnnotationExportData,
    options: AnnotationExportOptions,
) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "# {}", escape_markdown_inline(&data.book_title, true));
    if !js_trim(&data.book_author).is_empty() {
        let _ = writeln!(
            out,
            "\n_By {}_",
            escape_markdown_inline(&data.book_author, true)
        );
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "_Exported {}_", data.exported_at);

    if options.include_highlights {
        let _ = writeln!(out, "\n## Highlights\n");
        if data.highlights.is_empty() {
            let _ = writeln!(out, "_None._");
        } else {
            for highlight in &data.highlights {
                let chapter = js_trim(&highlight.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "### {}\n", escape_markdown_inline(chapter, true));
                }
                let _ = writeln!(out, "> {}", escape_markdown_inline(&highlight.text, true));
                let _ = writeln!(out, "- Highlighted {}", highlight.created_at);
                let _ = writeln!(out);
            }
        }
    }

    if options.include_notes {
        let _ = writeln!(out, "\n## Notes\n");
        if data.notes.is_empty() {
            let _ = writeln!(out, "_None._");
        } else {
            for note in &data.notes {
                let chapter = js_trim(&note.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "### {}\n", escape_markdown_inline(chapter, true));
                }
                if !js_trim(&note.context).is_empty() {
                    let _ = writeln!(out, "> {}", escape_markdown_inline(&note.context, true));
                    let _ = writeln!(out);
                }
                let _ = writeln!(out, "{}", escape_markdown_body(&note.text));
                let _ = writeln!(out);
                let _ = writeln!(out, "- Written {}", note.updated_at);
                let _ = writeln!(out);
            }
        }
    }

    if options.include_bookmarks {
        let _ = writeln!(out, "\n## Bookmarks\n");
        if data.bookmarks.is_empty() {
            let _ = writeln!(out, "_None._");
        } else {
            for bookmark in &data.bookmarks {
                let chapter = js_trim(&bookmark.chapter_title);
                let heading = if chapter.is_empty() {
                    String::new()
                } else {
                    format!("{chapter} — ")
                };
                let _ = writeln!(
                    out,
                    "- **{}**{} ({})",
                    escape_markdown_inline(&heading, true),
                    escape_markdown_inline(&bookmark.snippet, true),
                    bookmark.created_at
                );
            }
        }
    }

    if options.include_image_highlights {
        let _ = writeln!(out, "\n## Image highlights\n");
        if data.image_highlights.is_empty() {
            let _ = writeln!(out, "_None._");
        } else {
            for highlight in &data.image_highlights {
                let region = region_string(highlight);
                let _ = writeln!(
                    out,
                    "- **{}** ({region})",
                    escape_markdown_inline(&highlight.target_description(), true)
                );
                if let Some(note) = &highlight.note {
                    let clean = js_trim(note);
                    if !clean.is_empty() {
                        let _ = writeln!(out, "  {}", escape_markdown_body(clean));
                    }
                }
                let _ = writeln!(out, "  - Marked {}", highlight.created_at);
            }
        }
    }

    if options.include_positions {
        let _ = writeln!(out, "\n## Positions\n");
        if data.reading_position.is_none() && data.listening_position.is_none() {
            let _ = writeln!(out, "_No saved positions._");
        } else {
            if let Some(reading) = &data.reading_position {
                let percent = percent_round(reading.percent);
                let chapter = js_trim(&reading.chapter_title);
                let label = if chapter.is_empty() {
                    "Reading position"
                } else {
                    chapter
                };
                let _ = writeln!(
                    out,
                    "- Reading: {} ({percent}%{})",
                    escape_markdown_inline(label, true),
                    if reading.finished { ", finished" } else { "" }
                );
            }
            if let Some(listening) = &data.listening_position {
                let percent = percent_round(listening.percent);
                let chapter = js_trim(&listening.chapter_title);
                let label = if chapter.is_empty() {
                    "Listening position"
                } else {
                    chapter
                };
                let _ = writeln!(
                    out,
                    "- Listening: {} ({percent}%)",
                    escape_markdown_inline(label, true)
                );
            }
        }
    }
    out
}

// ---- JSON ----------------------------------------------------------------

pub fn build_annotation_json(
    data: &AnnotationExportData,
    options: AnnotationExportOptions,
) -> String {
    let mut payload = Map::new();
    payload.insert("format".into(), json!("goosh.annotations"));
    payload.insert("version".into(), json!(1));
    payload.insert("exportedAt".into(), json!(data.exported_at));
    payload.insert(
        "book".into(),
        json!({"title": data.book_title, "author": data.book_author}),
    );
    if options.include_highlights {
        payload.insert(
            "highlights".into(),
            Value::Array(data.highlights.iter().map(json_highlight).collect()),
        );
    }
    if options.include_notes {
        payload.insert(
            "notes".into(),
            Value::Array(data.notes.iter().map(json_note).collect()),
        );
    }
    if options.include_bookmarks {
        payload.insert(
            "bookmarks".into(),
            Value::Array(data.bookmarks.iter().map(json_bookmark).collect()),
        );
    }
    if options.include_image_highlights {
        payload.insert(
            "imageHighlights".into(),
            Value::Array(
                data.image_highlights
                    .iter()
                    .map(json_image_highlight)
                    .collect(),
            ),
        );
    }
    if options.include_positions {
        let mut positions = Map::new();
        if let Some(reading) = &data.reading_position {
            positions.insert("reading".into(), json_position(reading));
        }
        if let Some(listening) = &data.listening_position {
            positions.insert("listening".into(), json_position(listening));
        }
        payload.insert("positions".into(), Value::Object(positions));
    }
    serde_json::to_string_pretty(&Value::Object(payload)).unwrap_or_else(|_| "{}".into())
}

// ---- Plain text ----------------------------------------------------------

pub fn build_annotation_plain_text(
    data: &AnnotationExportData,
    options: AnnotationExportOptions,
) -> String {
    let mut out = String::new();
    let title = js_trim(&data.book_title);
    let _ = writeln!(out, "{}", if title.is_empty() { "Untitled" } else { title });
    let author = js_trim(&data.book_author);
    if !author.is_empty() {
        let _ = writeln!(out, "By {author}");
    }
    let _ = writeln!(out, "Exported {}", data.exported_at);
    let _ = writeln!(out);

    if options.include_highlights {
        let _ = writeln!(out, "HIGHLIGHTS");
        if data.highlights.is_empty() {
            let _ = writeln!(out, "None.");
        } else {
            for highlight in &data.highlights {
                let chapter = js_trim(&highlight.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "[{chapter}]");
                }
                let _ = writeln!(out, "  \"{}\"", highlight.text);
                let _ = writeln!(out, "  - Highlighted {}", highlight.created_at);
                let _ = writeln!(out);
            }
        }
        let _ = writeln!(out);
    }

    if options.include_notes {
        let _ = writeln!(out, "NOTES");
        if data.notes.is_empty() {
            let _ = writeln!(out, "None.");
        } else {
            for note in &data.notes {
                let chapter = js_trim(&note.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "[{chapter}]");
                }
                if !js_trim(&note.context).is_empty() {
                    let _ = writeln!(out, "  On: \"{}\"", js_trim(&note.context));
                }
                for line in note.text.split('\n') {
                    let _ = writeln!(out, "  {line}");
                }
                let _ = writeln!(out, "  - Written {}", note.updated_at);
                let _ = writeln!(out);
            }
        }
        let _ = writeln!(out);
    }

    if options.include_bookmarks {
        let _ = writeln!(out, "BOOKMARKS");
        if data.bookmarks.is_empty() {
            let _ = writeln!(out, "None.");
        } else {
            for bookmark in &data.bookmarks {
                let chapter = js_trim(&bookmark.chapter_title);
                let prefix = if chapter.is_empty() {
                    String::new()
                } else {
                    format!("{chapter} — ")
                };
                let _ = writeln!(
                    out,
                    "  - {prefix}{} ({})",
                    bookmark.snippet, bookmark.created_at
                );
            }
        }
        let _ = writeln!(out);
    }

    if options.include_image_highlights {
        let _ = writeln!(out, "IMAGE HIGHLIGHTS");
        if data.image_highlights.is_empty() {
            let _ = writeln!(out, "None.");
        } else {
            for highlight in &data.image_highlights {
                let region = region_string(highlight);
                let _ = writeln!(out, "  - {} ({region})", highlight.target_description());
                if let Some(note) = &highlight.note {
                    let clean = js_trim(note);
                    if !clean.is_empty() {
                        for line in clean.split('\n') {
                            let _ = writeln!(out, "    {line}");
                        }
                    }
                }
            }
        }
        let _ = writeln!(out);
    }

    if options.include_positions {
        let _ = writeln!(out, "POSITIONS");
        if data.reading_position.is_none() && data.listening_position.is_none() {
            let _ = writeln!(out, "No saved positions.");
        } else {
            if let Some(reading) = &data.reading_position {
                let percent = percent_round(reading.percent);
                let chapter = js_trim(&reading.chapter_title);
                let label = if chapter.is_empty() {
                    "Reading position"
                } else {
                    chapter
                };
                let _ = writeln!(
                    out,
                    "  - Reading: {label} ({percent}%{})",
                    if reading.finished { ", finished" } else { "" }
                );
            }
            if let Some(listening) = &data.listening_position {
                let percent = percent_round(listening.percent);
                let chapter = js_trim(&listening.chapter_title);
                let label = if chapter.is_empty() {
                    "Listening position"
                } else {
                    chapter
                };
                let _ = writeln!(out, "  - Listening: {label} ({percent}%)");
            }
        }
    }
    out
}

// ---- HTML ----------------------------------------------------------------

pub fn build_annotation_html(
    data: &AnnotationExportData,
    options: AnnotationExportOptions,
) -> String {
    let raw_title = js_trim(&data.book_title);
    let title = escape_html_text(if raw_title.is_empty() {
        "Untitled"
    } else {
        raw_title
    });
    let author = escape_html_text(js_trim(&data.book_author));
    let mut out = String::new();
    let _ = writeln!(out, "<!DOCTYPE html>");
    let _ = writeln!(out, "<html lang=\"en\">");
    let _ = writeln!(out, "<head>");
    let _ = writeln!(out, "<meta charset=\"utf-8\">");
    let _ = writeln!(
        out,
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
    );
    let _ = writeln!(out, "<title>{title} — Goosh annotations</title>");
    let _ = writeln!(
        out,
        "<style>body{{font-family:Georgia,serif;max-width:44rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#464261;background:#faf4ed}}h1,h2,h3{{font-family:system-ui,sans-serif;line-height:1.2}}blockquote{{margin:.5rem 0;padding-left:1rem;border-left:3px solid #286983}}li{{margin:.35rem 0}}small{{color:#6f6189}}</style>"
    );
    let _ = writeln!(out, "</head>");
    let _ = writeln!(out, "<body>");
    let _ = writeln!(out, "<header>");
    let _ = writeln!(out, "<h1>{title}</h1>");
    if !author.is_empty() {
        let _ = writeln!(out, "<p>By {author}</p>");
    }
    let _ = writeln!(
        out,
        "<p><small>Exported {}</small></p>",
        escape_html_text(&data.exported_at)
    );
    let _ = writeln!(out, "</header>");

    if options.include_highlights {
        let _ = writeln!(out, "<section><h2>Highlights</h2>");
        if data.highlights.is_empty() {
            let _ = writeln!(out, "<p><em>None.</em></p>");
        } else {
            for highlight in &data.highlights {
                let chapter = js_trim(&highlight.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "<h3>{}</h3>", escape_html_text(chapter));
                }
                let _ = writeln!(
                    out,
                    "<blockquote>{}</blockquote>",
                    escape_html_text(&highlight.text)
                );
                let _ = writeln!(
                    out,
                    "<p><small>Highlighted {}</small></p>",
                    escape_html_text(&highlight.created_at)
                );
            }
        }
        let _ = writeln!(out, "</section>");
    }

    if options.include_notes {
        let _ = writeln!(out, "<section><h2>Notes</h2>");
        if data.notes.is_empty() {
            let _ = writeln!(out, "<p><em>None.</em></p>");
        } else {
            for note in &data.notes {
                let chapter = js_trim(&note.chapter_title);
                if !chapter.is_empty() {
                    let _ = writeln!(out, "<h3>{}</h3>", escape_html_text(chapter));
                }
                if !js_trim(&note.context).is_empty() {
                    let _ = writeln!(
                        out,
                        "<blockquote>{}</blockquote>",
                        escape_html_text(js_trim(&note.context))
                    );
                }
                for line in note.text.split('\n') {
                    let _ = writeln!(out, "<p>{}</p>", escape_html_text(line));
                }
                let _ = writeln!(
                    out,
                    "<p><small>Written {}</small></p>",
                    escape_html_text(&note.updated_at)
                );
            }
        }
        let _ = writeln!(out, "</section>");
    }

    if options.include_bookmarks {
        let _ = writeln!(out, "<section><h2>Bookmarks</h2>");
        if data.bookmarks.is_empty() {
            let _ = writeln!(out, "<p><em>None.</em></p>");
        } else {
            let _ = writeln!(out, "<ul>");
            for bookmark in &data.bookmarks {
                let chapter = js_trim(&bookmark.chapter_title);
                let prefix = if chapter.is_empty() {
                    String::new()
                } else {
                    format!("{} — ", escape_html_text(chapter))
                };
                let _ = writeln!(
                    out,
                    "<li>{prefix}{} <small>({})</small></li>",
                    escape_html_text(&bookmark.snippet),
                    escape_html_text(&bookmark.created_at)
                );
            }
            let _ = writeln!(out, "</ul>");
        }
        let _ = writeln!(out, "</section>");
    }

    if options.include_image_highlights {
        let _ = writeln!(out, "<section><h2>Image highlights</h2>");
        if data.image_highlights.is_empty() {
            let _ = writeln!(out, "<p><em>None.</em></p>");
        } else {
            let _ = writeln!(out, "<ul>");
            for highlight in &data.image_highlights {
                let region = region_string(highlight);
                let mut line = format!(
                    "<li><strong>{}</strong> ({})",
                    escape_html_text(&highlight.target_description()),
                    escape_html_text(&region)
                );
                if let Some(note) = &highlight.note {
                    let clean = js_trim(note);
                    if !clean.is_empty() {
                        let _ = write!(line, "<p>{}</p>", escape_html_text(clean));
                    }
                }
                let _ = write!(
                    line,
                    "<small>Marked {}</small>",
                    escape_html_text(&highlight.created_at)
                );
                let _ = writeln!(out, "{line}</li>");
            }
            let _ = writeln!(out, "</ul>");
        }
        let _ = writeln!(out, "</section>");
    }

    if options.include_positions {
        let _ = writeln!(out, "<section><h2>Positions</h2>");
        if data.reading_position.is_none() && data.listening_position.is_none() {
            let _ = writeln!(out, "<p><em>No saved positions.</em></p>");
        } else {
            let _ = writeln!(out, "<ul>");
            if let Some(reading) = &data.reading_position {
                let percent = percent_round(reading.percent);
                let chapter = js_trim(&reading.chapter_title);
                let label = if chapter.is_empty() {
                    "Reading position"
                } else {
                    chapter
                };
                let _ = writeln!(
                    out,
                    "<li>Reading: {} ({percent}%{})</li>",
                    escape_html_text(label),
                    if reading.finished { ", finished" } else { "" }
                );
            }
            if let Some(listening) = &data.listening_position {
                let percent = percent_round(listening.percent);
                let chapter = js_trim(&listening.chapter_title);
                let label = if chapter.is_empty() {
                    "Listening position"
                } else {
                    chapter
                };
                let _ = writeln!(
                    out,
                    "<li>Listening: {} ({percent}%)</li>",
                    escape_html_text(label)
                );
            }
            let _ = writeln!(out, "</ul>");
        }
        let _ = writeln!(out, "</section>");
    }
    let _ = writeln!(out, "</body>");
    let _ = writeln!(out, "</html>");
    out
}

// ---- Backup validation / serialization ------------------------------------

pub const BACKUP_FORMAT: &str = "goosh.backup";
pub const BACKUP_VERSION: i64 = 3;

fn default_backup_format() -> String {
    "pdf".to_string()
}

pub const BACKUP_FORMATS: &[&str] = &["pdf", "epub", "markdown", "html", "docx", "text", "image"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupSourceRef {
    pub document_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub start: i64,
    pub end: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupBook {
    pub id: String,
    #[serde(default = "default_backup_format")]
    pub format: String,
    pub title: String,
    pub author: String,
    pub page_count: i64,
    pub source_file_name: String,
    pub added_at: String,
    pub last_opened_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_refs: Vec<BackupSourceRef>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupReadingPosition {
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub char_offset: i64,
    pub percent: f64,
    pub finished: bool,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupListeningPosition {
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub char_offset: i64,
    pub percent: f64,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupHighlight {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub start_offset: i64,
    pub end_offset: i64,
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupBookmark {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub char_offset: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupNote {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub start_offset: i64,
    pub end_offset: i64,
    pub content: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupImageHighlight {
    pub id: String,
    pub book_id: String,
    pub target_kind: String,
    pub figure_id: Option<String>,
    pub page_number: i64,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupCollection {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupCollectionBook {
    pub collection_id: String,
    pub book_id: String,
    pub added_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupQueueItem {
    pub book_id: String,
    pub position: i64,
    pub added_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupData {
    #[serde(default)]
    pub exported_at: Option<String>,
    #[serde(default)]
    pub books: Vec<BackupBook>,
    #[serde(default)]
    pub reading_positions: Vec<BackupReadingPosition>,
    #[serde(default)]
    pub listening_positions: Vec<BackupListeningPosition>,
    #[serde(default)]
    pub highlights: Vec<BackupHighlight>,
    #[serde(default)]
    pub bookmarks: Vec<BackupBookmark>,
    #[serde(default)]
    pub notes: Vec<BackupNote>,
    #[serde(default)]
    pub image_highlights: Vec<BackupImageHighlight>,
    #[serde(default)]
    pub collections: Vec<BackupCollection>,
    #[serde(default)]
    pub collection_books: Vec<BackupCollectionBook>,
    #[serde(default)]
    pub reading_queue: Vec<BackupQueueItem>,
    #[serde(default)]
    pub reader_json: Option<String>,
    #[serde(default)]
    pub tts_json: Option<String>,
    #[serde(default)]
    pub text_filter_json: Option<String>,
    #[serde(default)]
    pub library_json: Option<String>,
}

impl BackupData {
    pub fn total_records(&self) -> usize {
        self.books.len()
            + self.reading_positions.len()
            + self.listening_positions.len()
            + self.highlights.len()
            + self.bookmarks.len()
            + self.notes.len()
            + self.image_highlights.len()
            + self.collections.len()
            + self.collection_books.len()
            + self.reading_queue.len()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BackupParseResult {
    pub valid: bool,
    pub errors: Vec<String>,
    pub data: Option<BackupData>,
    pub total_records: usize,
}

static ISO_DATE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|[+-]\d{2}:?\d{2})?)?$",
    )
    .unwrap()
});

fn is_valid_iso_date(value: &str) -> bool {
    let trimmed = js_trim(value);
    let Ok(Some(caps)) = ISO_DATE_RE.captures(trimmed) else {
        return false;
    };
    let num =
        |i: usize| -> Option<u32> { caps.get(i).and_then(|m| m.as_str().parse::<u32>().ok()) };
    let month = num(2).unwrap_or(0);
    let day = num(3).unwrap_or(0);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    if let Some(hour) = num(4) {
        if hour > 23 {
            return false;
        }
        if let Some(minute) = num(5) {
            if minute > 59 {
                return false;
            }
        }
        if let Some(second) = num(6) {
            if second > 60 {
                return false;
            }
        }
    }
    true
}

pub fn parse_backup_json(raw: &str) -> BackupParseResult {
    let invalid = |msg: &str| BackupParseResult {
        valid: false,
        errors: vec![msg.to_string()],
        data: None,
        total_records: 0,
    };
    let decoded: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(_) => return invalid("This file is not valid JSON. Choose a Goosh backup file."),
    };
    let Some(root) = decoded.as_object() else {
        return invalid("This file is not a Goosh backup.");
    };
    if root.get("format").and_then(Value::as_str) != Some(BACKUP_FORMAT) {
        return invalid("This file is not a Goosh backup file.");
    }
    let version_value = root.get("version");
    let version = match version_value {
        Some(Value::Number(n)) if n.is_i64() || n.is_u64() => n.as_i64().unwrap_or(0),
        _ => return invalid("The backup version is missing or invalid."),
    };
    if !(1..=BACKUP_VERSION).contains(&version) {
        return BackupParseResult {
            valid: false,
            errors: vec![format!(
                "This backup uses version {version}. This version of Goosh supports backup versions 1, 2, {BACKUP_VERSION}."
            )],
            data: None,
            total_records: 0,
        };
    }
    let Some(data) = root.get("data").and_then(Value::as_object) else {
        return invalid("The backup is missing its data section.");
    };

    let mut errors: Vec<String> = Vec::new();

    let parse_date = |value: Option<&Value>,
                      field: &str,
                      required: bool,
                      errors: &mut Vec<String>|
     -> Option<String> {
        match value {
            None | Some(Value::Null) => {
                if required {
                    errors.push(format!("{field} is missing."));
                }
                None
            }
            Some(Value::String(s)) => {
                if is_valid_iso_date(s) {
                    Some(js_trim(s).to_string())
                } else {
                    errors.push(format!("{field} is not a valid date."));
                    None
                }
            }
            Some(_) => {
                errors.push(format!("{field} is invalid."));
                None
            }
        }
    };

    let require_string = |map: &Map<String, Value>,
                          key: &str,
                          context: &str,
                          allow_empty: bool,
                          errors: &mut Vec<String>|
     -> Option<String> {
        match map.get(key) {
            None | Some(Value::Null) => {
                errors.push(format!("{context}.{key} is missing."));
                None
            }
            Some(Value::String(s)) => {
                if !allow_empty && js_trim(s).is_empty() {
                    errors.push(format!("{context}.{key} is invalid."));
                    None
                } else {
                    Some(s.clone())
                }
            }
            Some(_) => {
                errors.push(format!("{context}.{key} is invalid."));
                None
            }
        }
    };

    let require_nullable_string = |map: &Map<String, Value>,
                                   key: &str,
                                   context: &str,
                                   allow_empty: bool,
                                   errors: &mut Vec<String>|
     -> Option<String> {
        match map.get(key) {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                if !allow_empty && js_trim(s).is_empty() {
                    errors.push(format!("{context}.{key} is invalid."));
                    None
                } else {
                    Some(s.clone())
                }
            }
            Some(_) => {
                errors.push(format!("{context}.{key} is invalid."));
                None
            }
        }
    };

    let require_int = |map: &Map<String, Value>,
                       key: &str,
                       context: &str,
                       min: Option<i64>,
                       max: Option<i64>,
                       errors: &mut Vec<String>|
     -> i64 {
        match map.get(key) {
            Some(Value::Number(n)) if n.is_i64() || n.is_u64() => {
                let value = n.as_i64().unwrap_or(i64::MAX);
                if min.is_some_and(|m| value < m) || max.is_some_and(|m| value > m) {
                    errors.push(format!("{context}.{key} is out of range."));
                    0
                } else {
                    value
                }
            }
            _ => {
                errors.push(format!("{context}.{key} must be a whole number."));
                0
            }
        }
    };

    let require_double = |map: &Map<String, Value>,
                          key: &str,
                          context: &str,
                          min: Option<f64>,
                          max: Option<f64>,
                          errors: &mut Vec<String>|
     -> f64 {
        match map.get(key).and_then(Value::as_f64) {
            Some(value) if value.is_finite() => {
                if min.is_some_and(|m| value < m) || max.is_some_and(|m| value > m) {
                    errors.push(format!("{context}.{key} is out of range."));
                    0.0
                } else {
                    value
                }
            }
            _ => {
                errors.push(format!("{context}.{key} must be a number."));
                0.0
            }
        }
    };

    let require_list = |key: &str, errors: &mut Vec<String>| -> Vec<Map<String, Value>> {
        let Some(value) = data.get(key) else {
            return Vec::new();
        };
        if value.is_null() {
            return Vec::new();
        }
        let Some(array) = value.as_array() else {
            errors.push(format!("data.{key} must be a list."));
            return Vec::new();
        };
        let mut result = Vec::new();
        for (i, item) in array.iter().enumerate() {
            if let Some(map) = item.as_object() {
                result.push(map.clone());
            } else {
                errors.push(format!("data.{key}[{i}] is invalid."));
            }
        }
        result
    };

    let mut books: Vec<BackupBook> = Vec::new();
    let book_maps = require_list("books", &mut errors);
    for (i, map) in book_maps.iter().enumerate() {
        let context = format!("books[{i}]");
        let id = require_string(map, "id", &context, false, &mut errors);
        let title = require_string(map, "title", &context, true, &mut errors);
        let author = require_string(map, "author", &context, true, &mut errors);
        let page_count = require_int(map, "pageCount", &context, Some(0), None, &mut errors);
        let source = require_string(map, "sourceFileName", &context, true, &mut errors);
        let added_at = parse_date(
            map.get("addedAt"),
            &format!("{context}.addedAt"),
            true,
            &mut errors,
        );
        let last_opened = parse_date(
            map.get("lastOpenedAt"),
            &format!("{context}.lastOpenedAt"),
            false,
            &mut errors,
        );
        let format = match map.get("format") {
            None | Some(Value::Null) => "pdf".to_string(),
            Some(Value::String(value)) if BACKUP_FORMATS.contains(&value.as_str()) => value.clone(),
            Some(_) => {
                errors.push(format!("{context}.format is invalid."));
                "pdf".to_string()
            }
        };
        let content = match map.get("content") {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) => Some(value.clone()),
            Some(_) => {
                errors.push(format!("{context}.content is invalid."));
                None
            }
        };
        let word_count = match map.get("wordCount") {
            None | Some(Value::Null) => None,
            Some(Value::Number(n)) if n.is_i64() || n.is_u64() => {
                let value = n.as_i64().unwrap_or(0);
                if value < 0 {
                    errors.push(format!("{context}.wordCount is out of range."));
                    None
                } else {
                    Some(value)
                }
            }
            Some(_) => {
                errors.push(format!("{context}.wordCount must be a whole number."));
                None
            }
        };
        let mut source_refs: Vec<BackupSourceRef> = Vec::new();
        match map.get("sourceRefs") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                for (index, item) in items.iter().enumerate() {
                    let ref_context = format!("{context}.sourceRefs[{index}]");
                    let Some(ref_map) = item.as_object() else {
                        errors.push(format!("{ref_context} is invalid."));
                        continue;
                    };
                    let document_id =
                        require_string(ref_map, "documentId", &ref_context, false, &mut errors);
                    let chapter_id =
                        require_string(ref_map, "chapterId", &ref_context, true, &mut errors);
                    let paragraph_id =
                        require_string(ref_map, "paragraphId", &ref_context, true, &mut errors);
                    let start =
                        require_int(ref_map, "start", &ref_context, Some(0), None, &mut errors);
                    let end = require_int(ref_map, "end", &ref_context, Some(0), None, &mut errors);
                    let page = match ref_map.get("page") {
                        None | Some(Value::Null) => None,
                        Some(Value::Number(n)) if n.is_i64() || n.is_u64() => {
                            let value = n.as_i64().unwrap_or(0);
                            if value < 1 {
                                errors.push(format!("{ref_context}.page is out of range."));
                                None
                            } else {
                                Some(value)
                            }
                        }
                        Some(_) => {
                            errors.push(format!("{ref_context}.page must be a whole number."));
                            None
                        }
                    };
                    if let (Some(document_id), Some(chapter_id), Some(paragraph_id)) =
                        (document_id, chapter_id, paragraph_id)
                    {
                        source_refs.push(BackupSourceRef {
                            document_id,
                            chapter_id,
                            paragraph_id,
                            start,
                            end: end.max(start),
                            page,
                        });
                    }
                }
            }
            Some(_) => errors.push(format!("{context}.sourceRefs must be a list.")),
        }
        if let (Some(id), Some(title), Some(author), Some(source), Some(added_at)) =
            (id, title, author, source, added_at)
        {
            let title = if js_trim(&title).is_empty() {
                "Untitled".to_string()
            } else {
                title
            };
            books.push(BackupBook {
                id,
                format,
                title,
                author,
                page_count,
                source_file_name: source,
                added_at,
                last_opened_at: last_opened,
                content,
                word_count,
                source_refs,
            });
        }
    }

    let mut reading_positions: Vec<BackupReadingPosition> = Vec::new();
    for map in require_list("readingPositions", &mut errors) {
        let context = "readingPositions";
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let chapter_id = require_string(&map, "chapterId", context, true, &mut errors);
        let paragraph_id = require_string(&map, "paragraphId", context, true, &mut errors);
        let char_offset = require_int(&map, "charOffset", context, Some(0), None, &mut errors);
        let percent = require_double(&map, "percent", context, Some(0.0), Some(1.0), &mut errors);
        let finished = match map.get("finished") {
            Some(Value::Bool(v)) => Some(*v),
            _ => {
                errors.push("readingPositions.finished is invalid.".into());
                None
            }
        };
        let updated_at = parse_date(
            map.get("updatedAt"),
            "readingPositions.updatedAt",
            true,
            &mut errors,
        );
        if let (
            Some(book_id),
            Some(chapter_id),
            Some(paragraph_id),
            Some(finished),
            Some(updated_at),
        ) = (book_id, chapter_id, paragraph_id, finished, updated_at)
        {
            reading_positions.push(BackupReadingPosition {
                book_id,
                chapter_id,
                paragraph_id,
                char_offset,
                percent,
                finished,
                updated_at,
            });
        }
    }

    let mut listening_positions: Vec<BackupListeningPosition> = Vec::new();
    for map in require_list("listeningPositions", &mut errors) {
        let context = "listeningPositions";
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let chapter_id = require_string(&map, "chapterId", context, true, &mut errors);
        let paragraph_id = require_string(&map, "paragraphId", context, true, &mut errors);
        let char_offset = require_int(&map, "charOffset", context, Some(0), None, &mut errors);
        let percent = require_double(&map, "percent", context, Some(0.0), Some(1.0), &mut errors);
        let updated_at = parse_date(
            map.get("updatedAt"),
            "listeningPositions.updatedAt",
            true,
            &mut errors,
        );
        if let (Some(book_id), Some(chapter_id), Some(paragraph_id), Some(updated_at)) =
            (book_id, chapter_id, paragraph_id, updated_at)
        {
            listening_positions.push(BackupListeningPosition {
                book_id,
                chapter_id,
                paragraph_id,
                char_offset,
                percent,
                updated_at,
            });
        }
    }

    let mut highlights: Vec<BackupHighlight> = Vec::new();
    for map in require_list("highlights", &mut errors) {
        let context = "highlights";
        let id = require_string(&map, "id", context, false, &mut errors);
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let chapter_id = require_string(&map, "chapterId", context, true, &mut errors);
        let paragraph_id = require_string(&map, "paragraphId", context, true, &mut errors);
        let start_offset = require_int(&map, "startOffset", context, Some(0), None, &mut errors);
        let end_offset = require_int(&map, "endOffset", context, Some(0), None, &mut errors);
        if end_offset < start_offset {
            errors.push("highlights range is invalid.".into());
        }
        let color = require_string(&map, "color", context, true, &mut errors);
        let created_at = parse_date(
            map.get("createdAt"),
            "highlights.createdAt",
            true,
            &mut errors,
        );
        let updated_at = parse_date(
            map.get("updatedAt"),
            "highlights.updatedAt",
            true,
            &mut errors,
        );
        if let (
            Some(id),
            Some(book_id),
            Some(chapter_id),
            Some(paragraph_id),
            Some(color),
            Some(created_at),
            Some(updated_at),
        ) = (
            id,
            book_id,
            chapter_id,
            paragraph_id,
            color,
            created_at,
            updated_at,
        ) {
            if end_offset >= start_offset {
                highlights.push(BackupHighlight {
                    id,
                    book_id,
                    chapter_id,
                    paragraph_id,
                    start_offset,
                    end_offset,
                    color: if color.is_empty() {
                        "yellow".into()
                    } else {
                        color
                    },
                    created_at,
                    updated_at,
                });
            }
        }
    }

    let mut bookmarks: Vec<BackupBookmark> = Vec::new();
    for map in require_list("bookmarks", &mut errors) {
        let context = "bookmarks";
        let id = require_string(&map, "id", context, false, &mut errors);
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let chapter_id = require_string(&map, "chapterId", context, true, &mut errors);
        let paragraph_id = require_string(&map, "paragraphId", context, true, &mut errors);
        let char_offset = require_int(&map, "charOffset", context, Some(0), None, &mut errors);
        let created_at = parse_date(
            map.get("createdAt"),
            "bookmarks.createdAt",
            true,
            &mut errors,
        );
        if let (Some(id), Some(book_id), Some(chapter_id), Some(paragraph_id), Some(created_at)) =
            (id, book_id, chapter_id, paragraph_id, created_at)
        {
            bookmarks.push(BackupBookmark {
                id,
                book_id,
                chapter_id,
                paragraph_id,
                char_offset,
                created_at,
            });
        }
    }

    let mut notes: Vec<BackupNote> = Vec::new();
    for map in require_list("notes", &mut errors) {
        let context = "notes";
        let id = require_string(&map, "id", context, false, &mut errors);
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let chapter_id = require_string(&map, "chapterId", context, true, &mut errors);
        let paragraph_id = require_string(&map, "paragraphId", context, true, &mut errors);
        let start_offset = require_int(&map, "startOffset", context, Some(0), None, &mut errors);
        let end_offset = require_int(&map, "endOffset", context, Some(0), None, &mut errors);
        let content = require_string(&map, "content", context, false, &mut errors);
        let created_at = parse_date(map.get("createdAt"), "notes.createdAt", true, &mut errors);
        let updated_at = parse_date(map.get("updatedAt"), "notes.updatedAt", true, &mut errors);
        if let (
            Some(id),
            Some(book_id),
            Some(chapter_id),
            Some(paragraph_id),
            Some(content),
            Some(created_at),
            Some(updated_at),
        ) = (
            id,
            book_id,
            chapter_id,
            paragraph_id,
            content,
            created_at,
            updated_at,
        ) {
            notes.push(BackupNote {
                id,
                book_id,
                chapter_id,
                paragraph_id,
                start_offset,
                end_offset,
                content,
                created_at,
                updated_at,
            });
        }
    }

    let mut image_highlights: Vec<BackupImageHighlight> = Vec::new();
    for map in require_list("imageHighlights", &mut errors) {
        let context = "imageHighlights";
        let id = require_string(&map, "id", context, false, &mut errors);
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let target_kind = map
            .get("targetKind")
            .and_then(Value::as_str)
            .map(str::to_string);
        if target_kind.as_deref() != Some("figure") && target_kind.as_deref() != Some("page") {
            errors.push("imageHighlights.targetKind is invalid.".into());
        }
        let figure_id = require_nullable_string(&map, "figureId", context, true, &mut errors);
        let page_number = require_int(&map, "pageNumber", context, Some(1), None, &mut errors);
        let left = require_double(&map, "left", context, Some(0.0), Some(1.0), &mut errors);
        let top = require_double(&map, "top", context, Some(0.0), Some(1.0), &mut errors);
        let width = require_double(&map, "width", context, Some(0.0), Some(1.0), &mut errors);
        let height = require_double(&map, "height", context, Some(0.0), Some(1.0), &mut errors);
        if width <= 0.0 || height <= 0.0 {
            errors.push("imageHighlights rectangle is invalid.".into());
        }
        let note = match map.get("note") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => {
                errors.push("imageHighlights.note is invalid.".into());
                None
            }
        };
        let created_at = parse_date(
            map.get("createdAt"),
            "imageHighlights.createdAt",
            true,
            &mut errors,
        );
        let updated_at = parse_date(
            map.get("updatedAt"),
            "imageHighlights.updatedAt",
            true,
            &mut errors,
        );
        if let (Some(id), Some(book_id), Some(kind), Some(created_at), Some(updated_at)) = (
            id,
            book_id,
            target_kind.filter(|k| k == "figure" || k == "page"),
            created_at,
            updated_at,
        ) {
            if width > 0.0 && height > 0.0 {
                image_highlights.push(BackupImageHighlight {
                    id,
                    book_id,
                    target_kind: kind,
                    figure_id,
                    page_number,
                    left,
                    top,
                    width,
                    height,
                    note,
                    created_at,
                    updated_at,
                });
            }
        }
    }

    let mut collections: Vec<BackupCollection> = Vec::new();
    for map in require_list("collections", &mut errors) {
        let context = "collections";
        let id = require_string(&map, "id", context, false, &mut errors);
        let name = require_string(&map, "name", context, false, &mut errors);
        let created_at = parse_date(
            map.get("createdAt"),
            "collections.createdAt",
            true,
            &mut errors,
        );
        let updated_at = parse_date(
            map.get("updatedAt"),
            "collections.updatedAt",
            true,
            &mut errors,
        );
        if let (Some(id), Some(name), Some(created_at), Some(updated_at)) =
            (id, name, created_at, updated_at)
        {
            collections.push(BackupCollection {
                id,
                name,
                created_at,
                updated_at,
            });
        }
    }

    let mut collection_books: Vec<BackupCollectionBook> = Vec::new();
    for map in require_list("collectionBooks", &mut errors) {
        let context = "collectionBooks";
        let collection_id = require_string(&map, "collectionId", context, false, &mut errors);
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let added_at = parse_date(
            map.get("addedAt"),
            "collectionBooks.addedAt",
            true,
            &mut errors,
        );
        if let (Some(collection_id), Some(book_id), Some(added_at)) =
            (collection_id, book_id, added_at)
        {
            collection_books.push(BackupCollectionBook {
                collection_id,
                book_id,
                added_at,
            });
        }
    }

    let mut reading_queue: Vec<BackupQueueItem> = Vec::new();
    for map in require_list("readingQueue", &mut errors) {
        let context = "readingQueue";
        let book_id = require_string(&map, "bookId", context, false, &mut errors);
        let position = require_int(&map, "position", context, Some(0), None, &mut errors);
        let added_at = parse_date(
            map.get("addedAt"),
            "readingQueue.addedAt",
            true,
            &mut errors,
        );
        if let (Some(book_id), Some(added_at)) = (book_id, added_at) {
            reading_queue.push(BackupQueueItem {
                book_id,
                position,
                added_at,
            });
        }
    }

    let parse_settings_json = |key: &str, errors: &mut Vec<String>| -> Option<String> {
        let settings = data.get("settings")?;
        let settings = settings.as_object()?;
        let value = settings.get(key)?;
        if value.is_null() {
            return None;
        }
        let Some(source) = value.as_str() else {
            errors.push(format!("settings.{key} is invalid."));
            return None;
        };
        let parsed: Value = match serde_json::from_str(source) {
            Ok(value) => value,
            Err(_) => {
                errors.push(format!("settings.{key} is not valid JSON."));
                return None;
            }
        };
        let stripped = strip_sensitive(&parsed);
        if !stripped.is_object() {
            errors.push(format!("settings.{key} must be a JSON object."));
            return None;
        }
        serde_json::to_string(&stripped).ok()
    };
    let reader_json = parse_settings_json("readerJson", &mut errors);
    let tts_json = parse_settings_json("ttsJson", &mut errors);
    let text_filter_json = parse_settings_json("textFilterJson", &mut errors);
    let library_json = parse_settings_json("libraryJson", &mut errors);
    let exported_at = parse_date(root.get("exportedAt"), "exportedAt", false, &mut errors);

    if !errors.is_empty() {
        return BackupParseResult {
            valid: false,
            errors,
            data: None,
            total_records: 0,
        };
    }
    let data = BackupData {
        exported_at,
        books,
        reading_positions,
        listening_positions,
        highlights,
        bookmarks,
        notes,
        image_highlights,
        collections,
        collection_books,
        reading_queue,
        reader_json,
        tts_json,
        text_filter_json,
        library_json,
    };
    let total_records = data.total_records();
    BackupParseResult {
        valid: true,
        errors: Vec::new(),
        data: Some(data),
        total_records,
    }
}

static SENSITIVE_KEYS: &[&str] = &[
    "apikey",
    "api_key",
    "key",
    "token",
    "secret",
    "password",
    "authorization",
    "credential",
    "credentials",
];

pub fn strip_sensitive(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut result = Map::new();
            for (key, item) in map {
                if SENSITIVE_KEYS.contains(&key.to_lowercase().as_str()) {
                    continue;
                }
                result.insert(key.clone(), strip_sensitive(item));
            }
            Value::Object(result)
        }
        Value::Array(items) => Value::Array(items.iter().map(strip_sensitive).collect()),
        other => other.clone(),
    }
}

fn sanitize_settings_json(source: &str, default: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<Value>(source) else {
        return default.to_string();
    };
    let stripped = strip_sensitive(&parsed);
    if stripped.is_object() {
        serde_json::to_string(&stripped).unwrap_or_else(|_| default.to_string())
    } else {
        default.to_string()
    }
}

/// Builds the versioned local backup JSON (Dart `exportBackupJson` shape).
/// Callers pass already-filtered active rows.
pub fn build_backup_json(exported_at: &str, data: &BackupData) -> String {
    let payload = json!({
        "format": BACKUP_FORMAT,
        "version": BACKUP_VERSION,
        "exportedAt": exported_at,
        "app": "Goosh",
        "note": "Local library metadata, Markdown notes, annotations, collections, reading queue, and settings. PDF files, caches, and API keys are never included.",
        "data": {
            "books": data.books.iter().map(|book| {
                let mut row = serde_json::Map::new();
                row.insert("id".into(), json!(book.id));
                row.insert("format".into(), json!(book.format));
                row.insert("title".into(), json!(book.title));
                row.insert("author".into(), json!(book.author));
                row.insert("pageCount".into(), json!(book.page_count));
                row.insert("sourceFileName".into(), json!(book.source_file_name));
                row.insert("addedAt".into(), json!(book.added_at));
                row.insert("lastOpenedAt".into(), json!(book.last_opened_at));
                if let Some(content) = &book.content {
                    row.insert("content".into(), json!(content));
                }
                if let Some(word_count) = book.word_count {
                    row.insert("wordCount".into(), json!(word_count));
                }
                if !book.source_refs.is_empty() {
                    row.insert(
                        "sourceRefs".into(),
                        Value::Array(
                            book.source_refs
                                .iter()
                                .map(|source_ref| {
                                    let mut item = serde_json::Map::new();
                                    item.insert("documentId".into(), json!(source_ref.document_id));
                                    item.insert("chapterId".into(), json!(source_ref.chapter_id));
                                    item.insert("paragraphId".into(), json!(source_ref.paragraph_id));
                                    item.insert("start".into(), json!(source_ref.start));
                                    item.insert("end".into(), json!(source_ref.end));
                                    if let Some(page) = source_ref.page {
                                        item.insert("page".into(), json!(page));
                                    }
                                    Value::Object(item)
                                })
                                .collect(),
                        ),
                    );
                }
                Value::Object(row)
            }).collect::<Vec<_>>(),
            "readingPositions": data.reading_positions.iter().map(|row| json!({
                "bookId": row.book_id,
                "chapterId": row.chapter_id,
                "paragraphId": row.paragraph_id,
                "charOffset": row.char_offset,
                "percent": row.percent,
                "finished": row.finished,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "listeningPositions": data.listening_positions.iter().map(|row| json!({
                "bookId": row.book_id,
                "chapterId": row.chapter_id,
                "paragraphId": row.paragraph_id,
                "charOffset": row.char_offset,
                "percent": row.percent,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "highlights": data.highlights.iter().map(|row| json!({
                "id": row.id,
                "bookId": row.book_id,
                "chapterId": row.chapter_id,
                "paragraphId": row.paragraph_id,
                "startOffset": row.start_offset,
                "endOffset": row.end_offset,
                "color": row.color,
                "createdAt": row.created_at,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "bookmarks": data.bookmarks.iter().map(|row| json!({
                "id": row.id,
                "bookId": row.book_id,
                "chapterId": row.chapter_id,
                "paragraphId": row.paragraph_id,
                "charOffset": row.char_offset,
                "createdAt": row.created_at,
            })).collect::<Vec<_>>(),
            "notes": data.notes.iter().map(|row| json!({
                "id": row.id,
                "bookId": row.book_id,
                "chapterId": row.chapter_id,
                "paragraphId": row.paragraph_id,
                "startOffset": row.start_offset,
                "endOffset": row.end_offset,
                "content": row.content,
                "createdAt": row.created_at,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "imageHighlights": data.image_highlights.iter().map(|row| json!({
                "id": row.id,
                "bookId": row.book_id,
                "targetKind": row.target_kind,
                "figureId": row.figure_id,
                "pageNumber": row.page_number,
                "left": row.left,
                "top": row.top,
                "width": row.width,
                "height": row.height,
                "note": row.note,
                "createdAt": row.created_at,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "collections": data.collections.iter().map(|row| json!({
                "id": row.id,
                "name": row.name,
                "createdAt": row.created_at,
                "updatedAt": row.updated_at,
            })).collect::<Vec<_>>(),
            "collectionBooks": data.collection_books.iter().map(|row| json!({
                "collectionId": row.collection_id,
                "bookId": row.book_id,
                "addedAt": row.added_at,
            })).collect::<Vec<_>>(),
            "readingQueue": data.reading_queue.iter().map(|row| json!({
                "bookId": row.book_id,
                "position": row.position,
                "addedAt": row.added_at,
            })).collect::<Vec<_>>(),
            "settings": {
                "readerJson": sanitize_settings_json(
                    data.reader_json.as_deref().unwrap_or("{}"),
                    "{}",
                ),
                "ttsJson": sanitize_settings_json(
                    data.tts_json.as_deref().unwrap_or("{}"),
                    "{}",
                ),
                "textFilterJson": sanitize_settings_json(
                    data.text_filter_json.as_deref().unwrap_or("{}"),
                    "{}",
                ),
                "libraryJson": sanitize_settings_json(
                    data.library_json.as_deref().unwrap_or("{}"),
                    "{}",
                ),
            },
        },
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_markdown_and_html() {
        assert_eq!(
            escape_html_text("<b>& \"x\" 'y'</b>"),
            "&lt;b&gt;&amp; &quot;x&quot; &#39;y&#39;&lt;/b&gt;"
        );
        assert_eq!(
            escape_markdown_inline("a_b *c* [d]", false),
            "a\\_b \\*c\\* \\[d\\]"
        );
        assert_eq!(escape_markdown_body("- item\n1. one"), "\\- item\n\\1. one");
        assert_eq!(export_file_base_name("  Hello, World!  "), "hello-world");
        assert_eq!(export_file_base_name("!!!"), "goosh-annotations");
    }

    #[test]
    fn renders_markdown_and_json() {
        let data = AnnotationExportData {
            book_title: "My Book".into(),
            book_author: "Ada".into(),
            exported_at: "2024-05-01T12:00:00.000Z".into(),
            highlights: vec![ExportHighlight {
                id: "h1".into(),
                chapter_title: "One".into(),
                paragraph_id: "p1".into(),
                start_offset: 0,
                end_offset: 5,
                text: "Hello".into(),
                created_at: "2024-05-01T12:00:00.000Z".into(),
            }],
            bookmarks: vec![ExportBookmark {
                id: "b1".into(),
                chapter_title: "".into(),
                paragraph_id: "p1".into(),
                char_offset: 2,
                snippet: "Hello world".into(),
                created_at: "2024-05-01T12:00:00.000Z".into(),
            }],
            reading_position: Some(ExportPosition {
                chapter_title: "One".into(),
                paragraph_id: "p1".into(),
                char_offset: 3,
                percent: 0.5,
                finished: false,
            }),
            ..Default::default()
        };
        let md = build_annotation_markdown(&data, AnnotationExportOptions::default());
        assert!(md.starts_with("# My Book\n\n_By Ada_\n\n_Exported 2024-05-01T12:00:00.000Z_\n"));
        assert!(md.contains("> Hello\n- Highlighted 2024-05-01T12:00:00.000Z"));
        assert!(md.contains("- Reading: One (50%)"));
        let json = build_annotation_json(&data, AnnotationExportOptions::default());
        let parsed: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["format"], "goosh.annotations");
        assert_eq!(parsed["highlights"][0]["chapter"], "One");
        assert_eq!(parsed["positions"]["reading"]["percent"], 0.5);
        let plain = build_annotation_plain_text(&data, AnnotationExportOptions::default());
        assert!(plain.contains("HIGHLIGHTS\n[One]\n  \"Hello\""));
        let html = build_annotation_html(&data, AnnotationExportOptions::default());
        assert!(html.contains("<title>My Book — Goosh annotations</title>"));
    }

    #[test]
    fn validates_backup_json() {
        assert_eq!(
            parse_backup_json("nope").errors,
            vec!["This file is not valid JSON. Choose a Goosh backup file."]
        );
        assert_eq!(
            parse_backup_json("[]").errors,
            vec!["This file is not a Goosh backup."]
        );
        assert_eq!(
            parse_backup_json(r#"{"format":"x"}"#).errors,
            vec!["This file is not a Goosh backup file."]
        );
        let valid = json!({
            "format": "goosh.backup",
            "version": 1,
            "exportedAt": "2024-05-01T12:00:00.000Z",
            "data": {
                "books": [{
                    "id": "b1",
                    "title": "",
                    "author": "Ada",
                    "pageCount": 2,
                    "sourceFileName": "a.pdf",
                    "addedAt": "2024-05-01T12:00:00.000Z",
                    "lastOpenedAt": null
                }],
                "settings": {
                    "readerJson": "{\"fontSize\":18,\"apiKey\":\"secret\"}",
                    "ttsJson": "{\"voice\":\"x\"}"
                }
            }
        });
        let parsed = parse_backup_json(&valid.to_string());
        assert!(parsed.valid, "errors: {:?}", parsed.errors);
        let data = parsed.data.unwrap();
        assert_eq!(data.books[0].title, "Untitled");
        assert_eq!(data.reader_json.as_deref(), Some("{\"fontSize\":18}"));
        assert_eq!(data.total_records(), 1);

        let export = build_backup_json("2024-06-01T00:00:00.000Z", &data);
        let reparsed: Value = serde_json::from_str(&export).unwrap();
        assert_eq!(reparsed["format"], "goosh.backup");
        assert_eq!(reparsed["data"]["books"][0]["title"], "Untitled");
        assert_eq!(reparsed["data"]["books"][0]["format"], "pdf");
    }

    #[test]
    fn validates_and_builds_note_documents_in_backups() {
        let raw = json!({
            "format": "goosh.backup",
            "version": 3,
            "data": {
                "books": [
                    {
                        "id": "note-1",
                        "format": "markdown",
                        "title": "Reading notes",
                        "author": "",
                        "pageCount": 0,
                        "sourceFileName": "reading-notes.md",
                        "addedAt": "2026-01-01T00:00:00.000Z",
                        "lastOpenedAt": null,
                        "content": "# Reading notes\n\n> Quoted passage",
                        "wordCount": 4,
                        "sourceRefs": [
                            {
                                "documentId": "doc-1",
                                "chapterId": "c1",
                                "paragraphId": "p1",
                                "start": 0,
                                "end": 14,
                                "page": 3
                            }
                        ]
                    }
                ]
            }
        });
        let parsed = parse_backup_json(&raw.to_string());
        assert!(parsed.valid, "errors: {:?}", parsed.errors);
        let data = parsed.data.unwrap();
        let note = &data.books[0];
        assert_eq!(note.format, "markdown");
        assert_eq!(
            note.content.as_deref(),
            Some("# Reading notes\n\n> Quoted passage")
        );
        assert_eq!(note.word_count, Some(4));
        assert_eq!(note.source_refs.len(), 1);
        assert_eq!(note.source_refs[0].document_id, "doc-1");
        assert_eq!(note.source_refs[0].page, Some(3));

        let export = build_backup_json("2026-01-02T00:00:00.000Z", &data);
        let reparsed: Value = serde_json::from_str(&export).unwrap();
        assert_eq!(reparsed["version"], 3);
        assert_eq!(reparsed["data"]["books"][0]["format"], "markdown");
        assert_eq!(
            reparsed["data"]["books"][0]["content"],
            "# Reading notes\n\n> Quoted passage"
        );
        assert_eq!(
            reparsed["data"]["books"][0]["sourceRefs"][0]["documentId"],
            "doc-1"
        );
        assert_eq!(reparsed["data"]["books"][0]["sourceRefs"][0]["page"], 3);
        let round_trip = parse_backup_json(&export);
        assert!(round_trip.valid, "errors: {:?}", round_trip.errors);
        assert_eq!(round_trip.data.unwrap().books[0].format, "markdown");

        let invalid = json!({
            "format": "goosh.backup",
            "version": 3,
            "data": {
                "books": [{
                    "id": "bad",
                    "format": "zip",
                    "title": "Bad",
                    "author": "",
                    "pageCount": 0,
                    "sourceFileName": "bad.bin",
                    "addedAt": "2026-01-01T00:00:00.000Z",
                    "lastOpenedAt": null
                }]
            }
        });
        let rejected = parse_backup_json(&invalid.to_string());
        assert!(!rejected.valid);
        assert!(rejected
            .errors
            .iter()
            .any(|e| e == "books[0].format is invalid."));
    }
}
