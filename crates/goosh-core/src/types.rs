use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ParagraphKind {
    #[default]
    Body,
    Heading,
    Quote,
    ListItem,
    Code,
    PagePlaceholder,
}

impl ParagraphKind {
    pub fn as_wire(self) -> &'static str {
        match self {
            ParagraphKind::Body => "body",
            ParagraphKind::Heading => "heading",
            ParagraphKind::Quote => "quote",
            ParagraphKind::ListItem => "listItem",
            ParagraphKind::Code => "code",
            ParagraphKind::PagePlaceholder => "pagePlaceholder",
        }
    }

    /// Wire-name decode; unknown values fall back to `body` (Dart
    /// `ParagraphKind.fromWire`).
    pub fn from_wire(value: &str) -> Self {
        match value {
            "heading" => ParagraphKind::Heading,
            "quote" => ParagraphKind::Quote,
            "listItem" => ParagraphKind::ListItem,
            "code" => ParagraphKind::Code,
            "pagePlaceholder" => ParagraphKind::PagePlaceholder,
            _ => ParagraphKind::Body,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StructuralCategory {
    HeaderFooterFootnote,
    FigureImage,
    FigureCaption,
    TableChartGraph,
    TableChartGraphCaption,
    MathFormula,
}

impl StructuralCategory {
    pub fn as_wire(self) -> &'static str {
        match self {
            StructuralCategory::HeaderFooterFootnote => "headerFooterFootnote",
            StructuralCategory::FigureImage => "figureImage",
            StructuralCategory::FigureCaption => "figureCaption",
            StructuralCategory::TableChartGraph => "tableChartGraph",
            StructuralCategory::TableChartGraphCaption => "tableChartGraphCaption",
            StructuralCategory::MathFormula => "mathFormula",
        }
    }
}

fn de_clamped_usize<'de, D>(deserializer: D) -> Result<usize, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(deserializer)?;
    if let Some(v) = raw.as_i64() {
        return Ok(v.max(0) as usize);
    }
    if let Some(v) = raw.as_f64() {
        if v.is_finite() && v > 0.0 {
            return Ok(v.trunc() as usize);
        }
    }
    Ok(0)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSpan {
    #[serde(default, deserialize_with = "de_clamped_usize")]
    pub start: usize,
    #[serde(default, deserialize_with = "de_clamped_usize")]
    pub end: usize,
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LayoutRunFlag {
    #[serde(default, deserialize_with = "de_clamped_usize")]
    pub start: usize,
    #[serde(default, deserialize_with = "de_clamped_usize")]
    pub end: usize,
    #[serde(default = "default_kind")]
    pub kind: i32,
}

fn default_kind() -> i32 {
    1
}

/// Persisted per-paragraph layout metadata. JSON field names follow the web
/// TypeScript client (`superSubRuns`, `verticalRuns`, `inlineCodeRuns`,
/// `vertical`); Dart aliases are accepted on deserialization.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParagraphLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spans: Vec<LayoutSpan>,
    #[serde(default, alias = "superSub", skip_serializing_if = "Option::is_none")]
    pub super_sub_runs: Option<Vec<LayoutRunFlag>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertical_runs: Option<Vec<LayoutRunFlag>>,
    #[serde(default, alias = "inlineCode", skip_serializing_if = "Option::is_none")]
    pub inline_code_runs: Option<Vec<LayoutRunFlag>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structural: Option<Vec<StructuralCategory>>,
    #[serde(default)]
    pub font_size: f64,
    #[serde(default)]
    pub wide_gap_lines: usize,
    #[serde(default)]
    pub line_count: usize,
    #[serde(default, alias = "verticalBlock")]
    pub vertical: bool,
}

impl ParagraphLayout {
    pub fn super_sub(&self) -> &[LayoutRunFlag] {
        self.super_sub_runs.as_deref().unwrap_or(&[])
    }

    pub fn vertical_runs(&self) -> &[LayoutRunFlag] {
        self.vertical_runs.as_deref().unwrap_or(&[])
    }

    pub fn inline_code(&self) -> &[LayoutRunFlag] {
        self.inline_code_runs.as_deref().unwrap_or(&[])
    }

    pub fn structural_categories(&self) -> &[StructuralCategory] {
        self.structural.as_deref().unwrap_or(&[])
    }

    pub fn has_category(&self, category: StructuralCategory) -> bool {
        self.structural_categories().contains(&category)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub document_id: String,
    #[serde(default)]
    pub chapter_id: String,
    #[serde(default)]
    pub order_index: i64,
    #[serde(default)]
    pub kind: ParagraphKind,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub source_page: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<ParagraphLayout>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredChapter {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub document_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub order_index: i64,
    #[serde(default)]
    pub start_page: i32,
    #[serde(default)]
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TocEntry {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub depth: i32,
    pub order_index: usize,
    pub target_chapter_id: String,
    pub target_paragraph_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TextFilterSettings {
    pub skip_round_brackets: bool,
    pub skip_square_brackets: bool,
    pub skip_curly_brackets: bool,
    pub skip_urls: bool,
    pub skip_superscripts_subscripts: bool,
    pub skip_vertical_text: bool,
    pub skip_headers_footers_footnotes: bool,
    pub skip_figures_images: bool,
    pub skip_figure_captions: bool,
    pub skip_tables_charts_graphs: bool,
    pub skip_table_chart_graph_captions: bool,
    pub skip_math_formulas: bool,
    pub margin_top: f64,
    pub margin_bottom: f64,
    pub margin_left: f64,
    pub margin_right: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FilteredTextRun {
    pub filtered_start: usize,
    pub filtered_end: usize,
    pub original_start: usize,
    pub original_end: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FilteredParagraphText {
    pub text: String,
    pub runs: Vec<FilteredTextRun>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextFilterSummary {
    pub has_skip_text_filters: bool,
    pub has_ai_filters: bool,
    pub has_margins: bool,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NarrationUnit {
    pub index: usize,
    pub document_id: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub paragraph_id: String,
    pub speak_text: String,
    pub display_text: String,
    pub original_start: usize,
    pub original_end: usize,
}
