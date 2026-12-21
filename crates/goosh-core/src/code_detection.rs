//! Deterministic lexical/structural code detection ported from
//! `apps/web/src/lib/codeDetection.ts` and
//! `lib/features/extraction/code_detection.dart`.
//!
//! Offsets returned by [`find_inline_code_runs`] are UTF-16 code-unit offsets
//! matching the JavaScript/Dart clients.

use std::collections::HashSet;
use std::sync::LazyLock;

use fancy_regex::Regex as FancyRegex;
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::util::{js_trim, js_trim_end, utf16_len, utf16_to_string};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodeLineInfo {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub indented: Option<bool>,
}

impl CodeLineInfo {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            indented: None,
        }
    }

    pub fn indented(text: impl Into<String>, indented: bool) -> Self {
        Self {
            text: text.into(),
            indented: Some(indented),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextRange {
    pub start: usize,
    pub end: usize,
}

static PROSE_STOPWORDS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    [
        "the",
        "a",
        "an",
        "of",
        "to",
        "in",
        "and",
        "or",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "being",
        "that",
        "this",
        "these",
        "those",
        "with",
        "for",
        "on",
        "as",
        "by",
        "it",
        "its",
        "at",
        "from",
        "but",
        "not",
        "have",
        "has",
        "had",
        "will",
        "would",
        "can",
        "could",
        "should",
        "we",
        "you",
        "they",
        "he",
        "she",
        "i",
        "their",
        "our",
        "your",
        "there",
        "which",
        "when",
        "then",
        "than",
        "so",
        "very",
        "also",
        "into",
        "about",
        "more",
        "most",
        "such",
        "over",
        "per",
        "each",
        "any",
        "all",
        "some",
        "no",
        "do",
        "does",
        "did",
        "how",
        "what",
        "who",
        "why",
        "where",
        "use",
        "using",
        "used",
        "example",
        "note",
        "see",
        "following",
        "below",
        "above",
    ]
    .into_iter()
    .collect()
});

static KNOWN_FUNCTIONS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    [
        "print",
        "len",
        "range",
        "str",
        "int",
        "float",
        "list",
        "dict",
        "set",
        "tuple",
        "open",
        "type",
        "isinstance",
        "bool",
        "sum",
        "min",
        "max",
        "sorted",
        "enumerate",
        "zip",
        "map",
        "filter",
        "input",
        "format",
        "repr",
        "super",
        "main",
        "log",
        "console",
        "require",
        "append",
        "join",
        "split",
        "replace",
        "strip",
        "lower",
        "upper",
        "keys",
        "values",
        "items",
        "get",
    ]
    .into_iter()
    .collect()
});

fn command_subcommands(command: &str) -> Option<&'static [&'static str]> {
    Some(match command {
        "git" => &[
            "status", "log", "diff", "show", "branch", "checkout", "switch", "commit", "push",
            "pull", "fetch", "clone", "add", "restore", "reset", "rebase", "merge", "stash", "tag",
            "remote", "init", "config",
        ],
        "pip" | "pip3" => &["install", "uninstall", "freeze", "list", "show", "search"],
        "npm" => &[
            "install",
            "run",
            "test",
            "start",
            "build",
            "ci",
            "publish",
            "init",
            "uninstall",
            "update",
            "list",
        ],
        "npx" => &["create", "run", "install"],
        "yarn" => &["install", "run", "build", "test", "add", "dev"],
        "pnpm" => &["install", "run", "build", "test", "add"],
        "docker" => &[
            "run", "build", "pull", "push", "ps", "exec", "compose", "images", "rm", "stop",
            "start", "logs",
        ],
        "flutter" => &["run", "build", "test", "pub", "get", "analyze", "doctor"],
        "dart" => &["run", "test", "analyze", "format", "compile", "pub"],
        "brew" => &["install", "upgrade", "list", "search", "info", "tap"],
        "apt" => &["install", "update", "upgrade", "remove", "search"],
        "apt-get" => &["install", "update", "upgrade", "remove", "search"],
        "cargo" => &["build", "run", "test", "check", "new", "add"],
        "go" => &["build", "run", "test", "get", "mod", "fmt", "vet"],
        "kubectl" => &["get", "apply", "delete", "describe", "logs", "create"],
        _ => return None,
    })
}

static PLAIN_COMMANDS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    [
        "python", "python2", "python3", "node", "deno", "bun", "curl", "wget", "cd", "ls", "cat",
        "mkdir", "rmdir", "rm", "cp", "mv", "chmod", "make", "cmake", "gradle", "mvn", "java",
        "javac", "ssh", "scp", "rsync", "tar", "zip", "unzip", "grep", "sed", "awk", "find",
        "echo", "export", "source", "sudo", "sh", "bash",
    ]
    .into_iter()
    .collect()
});

static COMMAND_START_RE: LazyLock<FancyRegex> = LazyLock::new(|| {
    FancyRegex::new(
        r"(?<![A-Za-z0-9_/-])(?:git|pip3?|npm|npx|yarn|pnpm|python3?|node|deno|bun|flutter|dart|docker|kubectl|curl|wget|cd|ls|cat|mkdir|rmdir|rm|cp|mv|chmod|brew|apt-get|apt|cargo|go|make|cmake|gradle|mvn|java|javac|ssh|scp|rsync|tar|zip|unzip|grep|sed|awk|find)(?![A-Za-z0-9_])",
    )
    .expect("command start regex")
});

static DEF_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*\)\s*(?:->\s*[^:#]+)?:\s*(?:#.*)?$",
    )
    .unwrap()
});
static CLASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^class\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:\([^)]*\))?\s*:\s*(?:#.*)?$").unwrap()
});
static IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^import\s+[A-Za-z_][A-Za-z0-9_.]*(?:\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?(?:\s*,\s*[A-Za-z_][A-Za-z0-9_.]*(?:\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?)*\s*$").unwrap()
});
static FROM_IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^from\s+[A-Za-z0-9_.]+\s+import\s+[A-Za-z_*][A-Za-z0-9_*]*(?:\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?(?:\s*,\s*[A-Za-z_*][A-Za-z0-9_*]*(?:\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?)*\s*$").unwrap()
});
static DECORATOR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^@[A-Za-z_][A-Za-z0-9_.]*(?:\([^)]*\))?\s*$").unwrap());
static SIMPLE_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:else|try|finally)\s*:\s*(?:#.*)?$").unwrap());
static PREPROCESSOR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^#(?:include|define|ifn?def|endif|else|elif|pragma|undef|error)(?:[^A-Za-z0-9_]|$)",
    )
    .unwrap()
});
static BRACE_KEYWORD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:if|else\s+if|elif|for|while|switch|catch|function|class|struct|interface|namespace)\b[^;{}]*\{\s*$").unwrap()
});
static FOR_IN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:async\s+)?for\s+[A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)?\s+in\s+[A-Za-z_][A-Za-z0-9_.\[\]]*\s*:\s*(?:#.*)?$").unwrap()
});
static CONTROL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:if|elif|while|with|except)\b(.+):\s*(?:#.*)?$").unwrap());
static CONTROL_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:if|elif|while|with|except)").unwrap());
static RETURN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^return(?:\s.*)?$").unwrap());
static SIMPLE_STATEMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:pass|break|continue|raise|yield)(?:\s+.*)?$").unwrap());
static SHELL_PROMPT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\$\s+\S").unwrap());
static COMMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:#(?:!|\s|$)|//|/\*|\*/)").unwrap());
static ASSIGNMENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^([A-Za-z_][A-Za-z0-9_.\[\]]*\s*(?::\s*[A-Za-z_][A-Za-z0-9_\[\], .]*)?)=(\s*\S.*)$",
    )
    .unwrap()
});
static JS_DECL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:const|let|var|final|static|val|auto)\s+[A-Za-z_][A-Za-z0-9_]*\s*(?::\s*[A-Za-z_][A-Za-z0-9_\[\], .<>]*)?=\s*\S").unwrap()
});
static AUGMENTED_ASSIGN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_.\[\]]*\s*(?:[-+*/%]=|:=)\s*\S").unwrap());
static CALL_STATEMENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([A-Za-z_][A-Za-z0-9_.]*)\s*\(([^()]*)\)\s*(?:[;:])?\s*$").unwrap()
});
static BRACE_ONLY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[}\]\)]+[;,)]*$").unwrap());
static CODE_TERMINATOR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:.*[\{;]|\}\s*\)?;?|\{\s*)$").unwrap());
static JSON_LIKE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\{.*\}|\[.*\])\s*[,;]?$").unwrap());
static YAML_LIKE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_.-]*\s*:\s*[^\s].*$").unwrap());
static URL_ONLY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:https?://|www\.)\S+$").unwrap());
static INDENTED_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s{2,}").unwrap());
static PROSE_END_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[.!?]["')\]]?$"#).unwrap());
static PROSE_END_STRICT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"[.!?]["')\]]?$"#).unwrap());
static EXPR_CHARS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[=<>!+\-*/%()\[\]{}._0-9]").unwrap());
static ARG_EVIDENCE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"["'_=+\-*/<>\[\]{}:0-9,.()]"#).unwrap());
static CALL_EXPR_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*(?:\s+as\s+[A-Za-z_][A-Za-z0-9_]*)?$").unwrap()
});
static END_PUNCT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.!?]$").unwrap());
static SHELL_ARG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:--?[A-Za-z][A-Za-z0-9_-]*(?:=\S+)?|[A-Za-z_][A-Za-z0-9_./:=-]*|[0-9]+)$")
        .unwrap()
});
static DOTS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[/.=_0-9]").unwrap());
static OPERATOR_CHARS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[=+\-*/%<>!&|\[\]{}();:]").unwrap());
static NEXT_CONT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\]|\)|\}|else\b|elif\b|except\b|finally\b|\.)").unwrap());
static WORD_TOKEN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[A-Za-z]+(?:'[A-Za-z]+)?").unwrap());

// Inline code patterns.
static EMAIL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+").unwrap());
static BACKTICK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"`([^`\n]+)`").unwrap());
static PATH_SCOPE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_~][A-Za-z0-9_]*)+(?:\([^()\n]*\))?").unwrap()
});
static DOTTED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\b").unwrap()
});
static CALL_INLINE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\(([^()\n]{0,80})\)")
        .unwrap()
});
static URL_INLINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:https?://|www\.)\S+").unwrap());
static FILE_PATH_RE: LazyLock<FancyRegex> = LazyLock::new(|| {
    FancyRegex::new(
        r#"(?<![A-Za-z0-9_/.-])(?:\.{0,2}/)?(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+|(?<![A-Za-z0-9_.])[A-Za-z0-9_-]+\.(?:dart|py|js|ts|tsx|jsx|json|yaml|yml|toml|md|txt|pdf|html|css|xml|sh|zsh|bash|java|kt|kts|go|rs|cpp|hpp|rb|php|sql|env|ini|cfg|conf|lock|gradle|swift|m|mm)(?![A-Za-z0-9_])|[A-Za-z]:\\[^\s]+"#,
    )
    .unwrap()
});
static COMPARISON_RE: LazyLock<FancyRegex> = LazyLock::new(|| {
    FancyRegex::new(r"(?<![A-Za-z0-9_/.-])[A-Za-z_][A-Za-z0-9_.]*\s*(?:==|!=|<=|>=|\+=|-=|\*=|:=|=|<|>)\s*[A-Za-z0-9_][A-Za-z0-9_.]*").unwrap()
});
static COMPARISON_SKIP_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s[-<>]=?\s").unwrap());

fn word_tokens(text: &str) -> Vec<String> {
    WORD_TOKEN_RE
        .find_iter(text)
        .map(|m| m.as_str().to_ascii_lowercase())
        .collect()
}

fn stopword_ratio(text: &str) -> f64 {
    let tokens = word_tokens(text);
    if tokens.is_empty() {
        return 0.0;
    }
    let mut hits = 0usize;
    for token in &tokens {
        if PROSE_STOPWORDS.contains(token.as_str()) {
            hits += 1;
        }
    }
    hits as f64 / tokens.len() as f64
}

pub fn is_comment_line(text: &str) -> bool {
    let trimmed = js_trim(text);
    if PREPROCESSOR_RE.is_match(trimmed) {
        return false;
    }
    COMMENT_RE.is_match(trimmed)
}

fn looks_like_prose_sentence(trimmed: &str) -> bool {
    if utf16_len(trimmed) < 24 {
        return false;
    }
    if !PROSE_END_RE.is_match(trimmed) {
        return false;
    }
    let tokens = word_tokens(trimmed);
    if tokens.len() < 4 {
        return false;
    }
    stopword_ratio(trimmed) >= 0.2
}

fn looks_like_code_expression(expression: &str) -> bool {
    let trimmed = js_trim(expression);
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.contains(',') && stopword_ratio(trimmed) >= 0.3 {
        return false;
    }
    if EXPR_CHARS_RE.is_match(trimmed) {
        return stopword_ratio(trimmed) <= 0.34;
    }
    false
}

fn looks_like_call(callee: &str, args: &str) -> bool {
    if PROSE_STOPWORDS.contains(callee.to_ascii_lowercase().as_str()) {
        return false;
    }
    if KNOWN_FUNCTIONS.contains(callee) {
        return true;
    }
    if callee.contains('.') || callee.contains("::") {
        return true;
    }
    let trimmed_args = js_trim(args);
    if trimmed_args.is_empty() {
        return callee.contains('_');
    }
    if ARG_EVIDENCE_RE.is_match(trimmed_args) {
        return stopword_ratio(trimmed_args) < 0.34;
    }
    false
}

fn call_has_code_evidence(callee: &str, args: &str) -> bool {
    let trimmed_args = js_trim(args);
    if callee.contains('.') || callee.contains("::") {
        return true;
    }
    if KNOWN_FUNCTIONS.contains(callee) {
        return true;
    }
    if trimmed_args.is_empty() {
        return false;
    }
    ARG_EVIDENCE_RE.is_match(trimmed_args)
}

fn looks_like_shell_command(trimmed: &str) -> bool {
    if trimmed.contains('|') && trimmed.split(' ').count() > 8 {
        return false;
    }
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() < 2 || parts.len() > 7 {
        return false;
    }
    let command = parts[0];
    let subcommands = command_subcommands(command);
    if subcommands.is_none() && !PLAIN_COMMANDS.contains(command) {
        return false;
    }
    for part in &parts[1..] {
        let cleaned: String = part
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_lowercase())
            .collect();
        if PROSE_STOPWORDS.contains(cleaned.as_str()) {
            return false;
        }
    }
    if END_PUNCT_RE.is_match(trimmed) {
        return false;
    }
    let first_arg = parts[1];
    if first_arg.starts_with('-') && first_arg.len() > 1 {
        return true;
    }
    if let Some(subs) = subcommands {
        if subs.contains(&first_arg) {
            return true;
        }
    }
    DOTS_RE.is_match(first_arg)
}

/// Heuristic score for one visual line being source code (>= 2.0 is code).
pub fn line_score(text: &str, indented: bool) -> f64 {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    // Bare URLs are links, not code: do not let their "scheme:" read as YAML.
    if URL_ONLY_RE.is_match(trimmed) {
        return 0.0;
    }
    let effectively_indented = indented || INDENTED_RE.is_match(text);
    let stop_ratio = stopword_ratio(trimmed);
    let mut score = 0.0f64;
    let mut strong = false;

    if DEF_RE.is_match(trimmed)
        || CLASS_RE.is_match(trimmed)
        || IMPORT_RE.is_match(trimmed)
        || FROM_IMPORT_RE.is_match(trimmed)
        || DECORATOR_RE.is_match(trimmed)
        || SIMPLE_BLOCK_RE.is_match(trimmed)
        || FOR_IN_RE.is_match(trimmed)
        || PREPROCESSOR_RE.is_match(trimmed)
    {
        score += 3.5;
        strong = true;
    } else if BRACE_KEYWORD_RE.is_match(trimmed) {
        score += 3.0;
        strong = true;
    } else if let Some(caps) = CONTROL_RE.captures(trimmed) {
        if let Some(body) = caps.get(1).map(|m| m.as_str()) {
            if CONTROL_PREFIX_RE.is_match(trimmed)
                && (looks_like_code_expression(body) || CALL_EXPR_NAME_RE.is_match(js_trim(body)))
            {
                score += 3.0;
                strong = true;
            }
        }
    }

    if RETURN_RE.is_match(trimmed)
        && (trimmed == "return" || (stop_ratio <= 0.34 && !END_PUNCT_RE.is_match(trimmed)))
    {
        score += 2.6;
        strong = true;
    }
    if SIMPLE_STATEMENT_RE.is_match(trimmed) {
        score += 2.2;
        strong = true;
    }
    if SHELL_PROMPT_RE.is_match(trimmed) {
        score += 3.5;
        strong = true;
    } else if looks_like_shell_command(trimmed) {
        score += 3.0;
        strong = true;
    }

    let comment = COMMENT_RE.is_match(trimmed);
    if comment {
        score += 1.6;
    }

    let assignment_like = ASSIGNMENT_RE.captures(trimmed).is_some_and(|caps| {
        !caps
            .get(2)
            .map(|m| m.as_str().starts_with('='))
            .unwrap_or(false)
    }) || JS_DECL_RE.is_match(trimmed)
        || AUGMENTED_ASSIGN_RE.is_match(trimmed);
    if assignment_like {
        if stop_ratio <= 0.34 && !PROSE_END_STRICT_RE.is_match(trimmed) {
            score += 2.4;
        }
    } else if let Some(caps) = CALL_STATEMENT_RE.captures(trimmed) {
        let callee = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let args = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        if looks_like_call(callee, args) {
            score += 1.9;
        }
    }

    if BRACE_ONLY_RE.is_match(trimmed) || CODE_TERMINATOR_RE.is_match(trimmed) {
        score += 1.2;
    }
    if (JSON_LIKE_RE.is_match(trimmed) || YAML_LIKE_RE.is_match(trimmed))
        && stop_ratio <= 0.3
        && !PROSE_END_STRICT_RE.is_match(trimmed)
    {
        score += 2.4;
    }
    let non_space: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if !non_space.is_empty() {
        let operator_count = OPERATOR_CHARS_RE.find_iter(&non_space).count();
        if utf16_len(&non_space) >= 4
            && operator_count >= 2
            && operator_count as f64 / utf16_len(&non_space) as f64 >= 0.16
        {
            score += 0.9;
        }
    }
    if effectively_indented {
        score += 1.0;
    }

    if !strong && !comment {
        if looks_like_prose_sentence(trimmed) {
            score -= 2.6;
        }
        if stop_ratio >= 0.34 {
            score -= 1.8;
        }
        if utf16_len(trimmed) > 150 {
            score -= 1.0;
        }
    }
    score
}

pub fn is_likely_code_line(text: &str, indented: bool) -> bool {
    line_score(text, indented) >= 2.0
}

/// Conservative threshold for a contiguous group of lines to be code.
pub fn is_likely_code_block(lines: &[CodeLineInfo]) -> bool {
    if lines.is_empty() {
        return false;
    }
    let mut non_comment_code_lines = 0usize;
    let mut evidence = 0.0f64;
    let mut max_score = 0.0f64;
    let mut prose_lines = 0usize;
    for line in lines {
        let trimmed = js_trim(&line.text);
        if trimmed.is_empty() {
            continue;
        }
        let score = line_score(&line.text, line.indented.unwrap_or(false));
        if score > max_score {
            max_score = score;
        }
        if !is_comment_line(trimmed) && score >= 2.0 {
            non_comment_code_lines += 1;
            evidence += score;
        }
        if looks_like_prose_sentence(trimmed) {
            prose_lines += 1;
        }
    }
    if lines.len() == 1 {
        return max_score >= 3.5
            && non_comment_code_lines == 1
            && prose_lines == 0
            && !looks_like_prose_sentence(js_trim(&lines[0].text));
    }
    if lines.len() < 2 || non_comment_code_lines == 0 {
        return false;
    }
    if prose_lines * 2 > lines.len() {
        return false;
    }
    if non_comment_code_lines == 1 && evidence < 3.5 {
        return false;
    }
    evidence >= 4.0 || non_comment_code_lines >= 2
}

pub fn code_blocks_continue_across_pages(
    previous_text: &str,
    next_text: &str,
    aligned_left: bool,
) -> bool {
    if !aligned_left {
        return false;
    }
    let prev_lines: Vec<&str> = previous_text.split('\n').collect();
    let next_lines: Vec<&str> = next_text.split('\n').collect();
    if prev_lines.is_empty() || next_lines.is_empty() {
        return false;
    }
    let prev_last = prev_lines[prev_lines.len() - 1];
    let next_first = next_lines[0];
    let prev_trimmed = js_trim_end(prev_last);
    let next_trimmed = js_trim(next_first);
    if prev_trimmed.is_empty() || next_trimmed.is_empty() {
        return false;
    }
    if prev_last
        .chars()
        .next()
        .is_some_and(crate::util::js_is_whitespace)
        || next_first
            .chars()
            .next()
            .is_some_and(crate::util::js_is_whitespace)
    {
        return true;
    }
    let last_char = prev_trimmed.chars().last().unwrap_or('\0');
    if "':,\\(".contains(last_char) || "[,{".contains(last_char) {
        return true;
    }
    NEXT_CONT_RE.is_match(next_first)
}

#[inline]
fn is_word_unit(unit: u16) -> bool {
    (0x30..=0x39).contains(&unit)
        || (0x41..=0x5A).contains(&unit)
        || (0x61..=0x7A).contains(&unit)
        || unit == 0x5F
}

fn is_boundary(units: &[u16], start: usize, end: usize) -> bool {
    if start > 0 && is_word_unit(units[start - 1]) {
        return false;
    }
    if end < units.len() && is_word_unit(units[end]) {
        return false;
    }
    true
}

fn inside_range(start: usize, end: usize, ranges: &[TextRange]) -> bool {
    ranges.iter().any(|range| {
        (start >= range.start && end <= range.end) || (start < range.end && end > range.start)
    })
}

fn byte_to_utf16_map(s: &str) -> Vec<usize> {
    let mut map = vec![0usize; s.len() + 1];
    let mut u16_pos = 0usize;
    let mut last_end = 0usize;
    for (byte, ch) in s.char_indices() {
        for slot in map.iter_mut().take(byte).skip(last_end) {
            *slot = u16_pos;
        }
        map[byte] = u16_pos;
        u16_pos += ch.len_utf16();
        last_end = byte + ch.len_utf8();
    }
    for slot in map.iter_mut().skip(last_end) {
        *slot = u16_pos;
    }
    map
}

/// Inline code spans inside ordinary prose; offsets never alter stored text.
pub fn find_inline_code_runs(text: &str) -> Vec<TextRange> {
    if js_trim(text).is_empty() {
        return Vec::new();
    }
    let units: Vec<u16> = text.encode_utf16().collect();
    let map = byte_to_utf16_map(text);
    let mut runs: Vec<TextRange> = Vec::new();
    let mut blocked: Vec<TextRange> = Vec::new();

    for m in EMAIL_RE.find_iter(text) {
        let start = map[m.start()];
        let end = map[m.end()];
        blocked.push(TextRange { start, end });
    }

    for caps in BACKTICK_RE.captures_iter(text) {
        let Some(full) = caps.get(0) else { continue };
        let Some(inner) = caps.get(1) else { continue };
        let start = map[full.start()] + 1;
        let end = start + utf16_len(inner.as_str());
        if end > start && !inside_range(start, end, &blocked) {
            runs.push(TextRange { start, end });
        }
    }

    fn add_inline_match(
        runs: &mut Vec<TextRange>,
        blocked: &[TextRange],
        units: &[u16],
        start: usize,
        end: usize,
        validate_boundary: bool,
    ) {
        if validate_boundary && !is_boundary(units, start, end) {
            return;
        }
        if end <= start {
            return;
        }
        if inside_range(start, end, blocked) {
            return;
        }
        runs.push(TextRange { start, end });
    }

    for caps in PATH_SCOPE_RE.captures_iter(text) {
        if let Some(full) = caps.get(0) {
            add_inline_match(
                &mut runs,
                &blocked,
                &units,
                map[full.start()],
                map[full.end()],
                true,
            );
        }
    }

    for m in DOTTED_RE.find_iter(text) {
        let token = m.as_str();
        let parts: Vec<&str> = token.split('.').collect();
        let all_single_letter = parts.iter().all(|p| utf16_len(p) == 1);
        let acronym_only = parts
            .iter()
            .all(|p| utf16_len(p) == 1 || p.chars().all(|c| c.is_ascii_uppercase()));
        if all_single_letter || acronym_only {
            continue;
        }
        if parts
            .iter()
            .all(|p| utf16_len(p) <= 2 && p.to_ascii_uppercase() == *p)
        {
            continue;
        }
        let start = map[m.start()];
        let end = map[m.end()];
        add_inline_match(&mut runs, &blocked, &units, start, end, true);
    }

    for caps in CALL_INLINE_RE.captures_iter(text) {
        let Some(full) = caps.get(0) else { continue };
        let callee = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let args = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        if !looks_like_call(callee, args) {
            continue;
        }
        if !call_has_code_evidence(callee, args) {
            continue;
        }
        add_inline_match(
            &mut runs,
            &blocked,
            &units,
            map[full.start()],
            map[full.end()],
            true,
        );
    }

    for m in URL_INLINE_RE.find_iter(text) {
        let start = map[m.start()];
        let full_end = map[m.end()];
        let mut end = full_end;
        while end > start
            && matches!(
                units[end - 1],
                0x2E | 0x2C | 0x3B | 0x3A | 0x21 | 0x3F | 0x29 | 0x5D | 0x7D | 0x27 | 0x22
            )
        {
            end -= 1;
        }
        if end > start {
            runs.push(TextRange { start, end });
        }
        blocked.push(TextRange {
            start,
            end: full_end,
        });
    }

    for m in FILE_PATH_RE.find_iter(text).flatten() {
        add_inline_match(
            &mut runs,
            &blocked,
            &units,
            map[m.start()],
            map[m.end()],
            true,
        );
    }

    for m in COMPARISON_RE.find_iter(text).flatten() {
        if COMPARISON_SKIP_RE.is_match(m.as_str()) {
            continue;
        }
        add_inline_match(
            &mut runs,
            &blocked,
            &units,
            map[m.start()],
            map[m.end()],
            false,
        );
    }

    for m in COMMAND_START_RE.find_iter(text).flatten() {
        let command = m.as_str();
        let subcommands = command_subcommands(command);
        let mut arg_ends: Vec<usize> = Vec::new();
        let match_start_u = map[m.start()];
        let mut cursor = match_start_u + command.len();
        while arg_ends.len() < 5 && cursor < units.len() {
            if !crate::util::js_unit_is_whitespace(units[cursor]) {
                break;
            }
            while cursor < units.len() && crate::util::js_unit_is_whitespace(units[cursor]) {
                cursor += 1;
            }
            if cursor >= units.len() {
                break;
            }
            let token_start = cursor;
            while cursor < units.len() && !crate::util::js_unit_is_whitespace(units[cursor]) {
                cursor += 1;
            }
            let raw_token_units = &units[token_start..cursor];
            let raw_token = utf16_to_string(raw_token_units);
            let token = raw_token
                .trim_end_matches(['.', '!', '?', ',', ';', ':'])
                .to_string();
            if token.is_empty() {
                break;
            }
            if !SHELL_ARG_RE.is_match(&token) {
                break;
            }
            let lower_word: String = token
                .to_ascii_lowercase()
                .chars()
                .filter(|c| c.is_ascii_lowercase())
                .collect();
            if PROSE_STOPWORDS.contains(lower_word.as_str()) {
                break;
            }
            if arg_ends.is_empty() {
                let valid_first_arg = (token.starts_with('-') && utf16_len(&token) > 1)
                    || subcommands
                        .map(|subs| subs.contains(&token.to_lowercase().as_str()))
                        .unwrap_or(false)
                    || DOTS_RE.is_match(&token);
                if !valid_first_arg {
                    break;
                }
            }
            let trailing = raw_token_units.len() - utf16_len(&token);
            arg_ends.push(cursor - trailing);
            if trailing > 0 {
                break;
            }
        }
        if arg_ends.is_empty() {
            continue;
        }
        let start = match_start_u;
        let end = *arg_ends.last().unwrap();
        if inside_range(start, end, &blocked) {
            continue;
        }
        if start > 0 && units[start - 1] == 0x2D {
            continue;
        }
        runs.push(TextRange { start, end });
    }

    if runs.is_empty() {
        return Vec::new();
    }
    runs.sort_by(|a, b| {
        if a.start != b.start {
            a.start.cmp(&b.start)
        } else {
            b.end.cmp(&a.end)
        }
    });
    let mut merged: Vec<TextRange> = Vec::new();
    for run in runs {
        if let Some(last) = merged.last_mut() {
            if run.start < last.end {
                last.end = last.end.max(run.end);
                continue;
            }
        }
        merged.push(run);
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scores_python_and_shell() {
        assert!(line_score("def greet(name):", false) >= 3.5);
        assert!(is_likely_code_line("def greet(name):", false));
        assert!(is_likely_code_line("git status --short", false));
        assert!(is_likely_code_line("$ pnpm install", false));
        assert!(is_likely_code_line("const total = items.length;", false));
        assert!(is_likely_code_line("total_count = 0", false));
    }

    #[test]
    fn keeps_prose_and_urls_calm() {
        let prose = "This is an ordinary sentence that should read as prose rather than code.";
        assert!(line_score(prose, false) < 2.0);
        assert!(!is_likely_code_line(prose, false));
        assert!(!is_likely_code_line("https://example.com/docs", false));
        assert!(!is_likely_code_block(&[CodeLineInfo::new(prose)]));
        assert!(is_likely_code_block(&[
            CodeLineInfo::new("def greet(name):"),
            CodeLineInfo::indented("    return f\"Hello {name}\"", true),
        ]));
    }

    #[test]
    fn finds_inline_runs() {
        let text = "Run `go test ./...`, then call os.path.join(base, \"x\") or sys.argv and check https://example.com/a.";
        let runs = find_inline_code_runs(text);
        let units: Vec<u16> = text.encode_utf16().collect();
        let slices: Vec<String> = runs
            .iter()
            .map(|r| utf16_to_string(&units[r.start..r.end]))
            .collect();
        assert!(slices.iter().any(|s| s == "go test ./..."));
        assert!(slices.iter().any(|s| s.starts_with("os.path.join")));
        assert!(slices.iter().any(|s| s == "sys.argv"));
        assert!(slices.iter().any(|s| s == "https://example.com/a"));
    }

    #[test]
    fn ignores_emails_and_snake_case() {
        assert!(find_inline_code_runs("The total_count value is fine here.").is_empty());
        assert!(find_inline_code_runs("Email reader@example.com for details.").is_empty());
        assert!(find_inline_code_runs("Simple prose with no code at all.").is_empty());
    }

    #[test]
    fn marks_paths_and_merges() {
        let text = "Edit src/main.ts and read config.yaml before running.";
        let runs = find_inline_code_runs(text);
        let units: Vec<u16> = text.encode_utf16().collect();
        let slices: Vec<String> = runs
            .iter()
            .map(|r| utf16_to_string(&units[r.start..r.end]))
            .collect();
        assert!(slices.iter().any(|s| s == "src/main.ts"));
        assert!(slices.iter().any(|s| s == "config.yaml"));
    }

    #[test]
    fn continues_blocks_across_pages() {
        assert!(code_blocks_continue_across_pages(
            "def run():\n    value = 1",
            "    return value",
            true
        ));
        assert!(!code_blocks_continue_across_pages(
            "value = 1",
            "return value",
            true
        ));
        assert!(code_blocks_continue_across_pages(
            "value = 1,",
            "next_value = 2",
            true
        ));
        assert!(!code_blocks_continue_across_pages(
            "value = 1,",
            "next_value = 2",
            false
        ));
    }
}
