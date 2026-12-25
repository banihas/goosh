//! Local SQLite store mirroring the web app's IndexedDB model.
//!
//! Tables hold small indexed columns plus the original web JSON row in a
//! `data` column so the desktop adapter round-trips the same objects the web
//! app stores in IndexedDB. Schema changes go through `MIGRATIONS`.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const SCHEMA_MIGRATIONS: &[(i64, &str)] = &[
    (
        1,
        r#"
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  content_hash TEXT,
  dirty INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
CREATE INDEX idx_books_content_hash ON books(content_hash);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_chapters_book ON chapters(book_id, order_index);

CREATE TABLE figures (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_figures_book ON figures(book_id, order_index);

CREATE TABLE positions (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
CREATE INDEX idx_positions_book ON positions(book_id);

CREATE TABLE bookmarks (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_bookmarks_book ON bookmarks(book_id, created_at);

CREATE TABLE highlights (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  dirty INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
CREATE INDEX idx_highlights_book ON highlights(book_id, created_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE audio_cache (
  cache_key TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  audio BLOB NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_audio_cache_book ON audio_cache(book_id);

CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE collection_books (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_collection_books_collection ON collection_books(collection_id, added_at);
CREATE INDEX idx_collection_books_book ON collection_books(book_id);

CREATE TABLE reading_queue (
  book_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE pdfs (
  book_id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  stored_at INTEGER NOT NULL
);
"#,
    ),
    (
        2,
        r#"
CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_assessments_book ON assessments(book_id, created_at);

CREATE TABLE assessment_attempts (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_assessment_attempts_book ON assessment_attempts(book_id, created_at);
CREATE INDEX idx_assessment_attempts_assessment ON assessment_attempts(assessment_id, created_at);
"#,
    ),
    (
        3,
        r#"
CREATE TABLE study_review_cards (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_study_review_cards_book ON study_review_cards(book_id);
CREATE INDEX idx_study_review_cards_assessment ON study_review_cards(assessment_id);
CREATE INDEX idx_study_review_cards_due ON study_review_cards(due_at);

CREATE TABLE study_review_events (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_study_review_events_book ON study_review_events(book_id);
CREATE INDEX idx_study_review_events_card ON study_review_events(card_id, created_at);
"#,
    ),
    (
        4,
        r#"
ALTER TABLE books RENAME TO documents;
ALTER TABLE chapters RENAME COLUMN book_id TO document_id;
ALTER TABLE figures RENAME COLUMN book_id TO document_id;
ALTER TABLE positions RENAME COLUMN book_id TO document_id;
ALTER TABLE bookmarks RENAME COLUMN book_id TO document_id;
ALTER TABLE highlights RENAME COLUMN book_id TO document_id;
ALTER TABLE audio_cache RENAME COLUMN book_id TO document_id;
ALTER TABLE collection_books RENAME TO collection_documents;
ALTER TABLE collection_documents RENAME COLUMN book_id TO document_id;
ALTER TABLE reading_queue RENAME COLUMN book_id TO document_id;
ALTER TABLE pdfs RENAME COLUMN book_id TO document_id;
ALTER TABLE assessments RENAME COLUMN book_id TO document_id;
ALTER TABLE assessment_attempts RENAME COLUMN book_id TO document_id;
ALTER TABLE study_review_cards RENAME COLUMN book_id TO document_id;
ALTER TABLE study_review_events RENAME COLUMN book_id TO document_id;
"#,
    ),
    (
        5,
        r#"
CREATE TABLE search_documents (
  document_id TEXT PRIMARY KEY,
  format TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags_filter TEXT NOT NULL DEFAULT '',
  tags_raw TEXT NOT NULL DEFAULT '[]',
  collection_filter TEXT NOT NULL DEFAULT '',
  collection_raw TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE search_index USING fts5(
  document_id UNINDEXED,
  chapter_id UNINDEXED,
  paragraph_id UNINDEXED,
  kind UNINDEXED,
  format UNINDEXED,
  title,
  chapter_title,
  tags,
  collection,
  text,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE search_index_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#,
    ),
    (
        6,
        r#"
CREATE TABLE links (
  id TEXT PRIMARY KEY,
  from_document_id TEXT NOT NULL,
  target_document_id TEXT,
  target_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_links_from ON links(from_document_id);
CREATE INDEX idx_links_target ON links(target_document_id);
CREATE INDEX idx_links_target_key ON links(target_key);
CREATE INDEX idx_links_kind ON links(kind);

CREATE TABLE graph_entities (
  id TEXT PRIMARY KEY,
  normalized_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_graph_entities_name ON graph_entities(normalized_name);
CREATE INDEX idx_graph_entities_kind ON graph_entities(kind);

CREATE TABLE graph_relations (
  id TEXT PRIMARY KEY,
  from_entity_id TEXT NOT NULL,
  to_entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_graph_relations_from ON graph_relations(from_entity_id);
CREATE INDEX idx_graph_relations_to ON graph_relations(to_entity_id);
CREATE INDEX idx_graph_relations_kind ON graph_relations(kind);

CREATE TABLE graph_evidence (
  id TEXT PRIMARY KEY,
  relation_id TEXT,
  entity_id TEXT,
  document_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_graph_evidence_relation ON graph_evidence(relation_id);
CREATE INDEX idx_graph_evidence_document ON graph_evidence(document_id);

CREATE TABLE graph_tags (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);

CREATE TABLE graph_docs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
CREATE INDEX idx_graph_docs_document ON graph_docs(document_id);

CREATE TABLE graph_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#,
    ),
    (
        7,
        r#"
CREATE TABLE retrieval_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  paragraph_id TEXT NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_retrieval_chunks_document ON retrieval_chunks(document_id, order_index);

CREATE TABLE retrieval_vectors (
  chunk_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  dim INTEGER NOT NULL,
  scale REAL NOT NULL,
  vector BLOB NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX idx_retrieval_vectors_document ON retrieval_vectors(document_id);

CREATE TABLE retrieval_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#,
    ),
];

pub struct Db {
    conn: Connection,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRowInput {
    pub cache_key: String,
    pub document_id: String,
    pub bytes: i64,
    pub data: Value,
    pub audio_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioRowOutput {
    pub data: Value,
    pub audio_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioCacheUsage {
    pub document_id: String,
    pub clip_count: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum StorageOp {
    Put { store: String, value: Value },
    Delete { store: String, key: String },
    Clear { store: String },
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn jstr(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn required_str(value: &Value, key: &str, store: &str) -> Result<String, String> {
    jstr(value, key).ok_or_else(|| format!("{store} row is missing string field `{key}`"))
}

fn jint(value: &Value, key: &str) -> Option<i64> {
    value
        .get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}

fn jbool(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn search_relevant_fields(value: &Value) -> String {
    json!({
        "title": value.get("title"),
        "format": value.get("format"),
        "description": value.get("description"),
        "tags": value.get("tags"),
        "collection": value.get("collection"),
        "content": value.get("content"),
        "deletedAt": value.get("deletedAt"),
    })
    .to_string()
}

fn decode(data: String) -> Result<Value, String> {
    serde_json::from_str(&data).map_err(|e| format!("stored JSON row is invalid: {e}"))
}

fn encode(value: &Value) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| format!("could not serialize row: {e}"))
}

struct ParsedRetrievalVector {
    chunk_id: String,
    document_id: String,
    content_hash: String,
    model_id: String,
    model_version: String,
    dim: i64,
    scale: f64,
    bytes: Vec<u8>,
    data: String,
}

/// Validates a wire vector row (int8-quantized bytes as base64) before any
/// existing index rows are touched.
fn parse_retrieval_vector(row: &Value) -> Result<ParsedRetrievalVector, String> {
    if !row.is_object() {
        return Err("retrieval vector row must be an object".to_string());
    }
    let chunk_id = required_str(row, "chunkId", "retrieval_vectors")?;
    let document_id = required_str(row, "documentId", "retrieval_vectors")?;
    let content_hash = required_str(row, "contentHash", "retrieval_vectors")?;
    let model_id = required_str(row, "modelId", "retrieval_vectors")?;
    let model_version = required_str(row, "modelVersion", "retrieval_vectors")?;
    let dim = jint(row, "dim").ok_or_else(|| "retrieval vector is missing `dim`".to_string())?;
    if !(1..=4096).contains(&dim) {
        return Err("retrieval vector dimension is out of range".to_string());
    }
    let scale = row
        .get("scale")
        .and_then(Value::as_f64)
        .ok_or_else(|| "retrieval vector is missing `scale`".to_string())?;
    if !scale.is_finite() {
        return Err("retrieval vector scale is not finite".to_string());
    }
    let encoded = required_str(row, "vector", "retrieval_vectors")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map_err(|_| "retrieval vector is not valid base64".to_string())?;
    if bytes.len() as i64 != dim {
        return Err(format!(
            "retrieval vector has {} bytes for dimension {dim}",
            bytes.len()
        ));
    }
    let mut data = row.clone();
    if let Some(obj) = data.as_object_mut() {
        obj.remove("vector");
    }
    Ok(ParsedRetrievalVector {
        chunk_id,
        document_id,
        content_hash,
        model_id,
        model_version,
        dim,
        scale,
        bytes,
        data: encode(&data)?,
    })
}

fn insert_retrieval_chunk(
    tx: &Transaction,
    chunk: &Value,
    document_id: &str,
) -> Result<(), String> {
    let id = required_str(chunk, "id", "retrieval_chunks")?;
    let chunk_document_id = required_str(chunk, "documentId", "retrieval_chunks")?;
    if chunk_document_id != document_id {
        return Err("retrieval chunk belongs to another document".to_string());
    }
    let chapter_id = required_str(chunk, "chapterId", "retrieval_chunks")?;
    let paragraph_id = required_str(chunk, "paragraphId", "retrieval_chunks")?;
    let content_hash = required_str(chunk, "contentHash", "retrieval_chunks")?;
    let order_index = jint(chunk, "orderIndex").unwrap_or(0);
    tx.execute(
        "INSERT OR REPLACE INTO retrieval_chunks
           (id, document_id, chapter_id, paragraph_id, order_index, content_hash, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            chunk_document_id,
            chapter_id,
            paragraph_id,
            order_index,
            content_hash,
            encode(chunk)?
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn insert_retrieval_vector(tx: &Transaction, row: &ParsedRetrievalVector) -> Result<(), String> {
    tx.execute(
        "INSERT OR REPLACE INTO retrieval_vectors
           (chunk_id, document_id, content_hash, model_id, model_version, dim, scale, vector, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            row.chunk_id,
            row.document_id,
            row.content_hash,
            row.model_id,
            row.model_version,
            row.dim,
            row.scale,
            row.bytes,
            row.data
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn write_retrieval_meta(tx: &Transaction, meta: &Value) -> Result<(), String> {
    if !meta.is_object() {
        return Err("retrieval meta must be an object".to_string());
    }
    tx.execute(
        "INSERT INTO retrieval_meta (key, value) VALUES ('meta', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![encode(meta)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Row upserts shared by commands and the transaction op layer ----

fn put_document_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "documents")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    let updated_at = jint(value, "updatedAt").unwrap_or(created_at);
    let deleted_at = jint(value, "deletedAt");
    let content_hash = jstr(value, "contentHash");
    let dirty = i64::from(jbool(value, "dirty"));
    // PDF bytes live in the app-data `pdfs/` file store, never duplicated in
    // the SQLite JSON row.
    let data = match value.as_object() {
        Some(map) => {
            let mut trimmed = map.clone();
            trimmed.remove("pdfBytes");
            encode(&Value::Object(trimmed))?
        }
        None => encode(value)?,
    };
    conn.execute(
        "INSERT INTO documents (id, created_at, updated_at, deleted_at, content_hash, dirty, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at,
           content_hash = excluded.content_hash,
           dirty = excluded.dirty,
           data = excluded.data",
        params![
            id,
            created_at,
            updated_at,
            deleted_at,
            content_hash,
            dirty,
            data
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_chapter_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "chapters")?;
    let document_id = required_str(value, "documentId", "chapters")?;
    let order_index = jint(value, "orderIndex").unwrap_or(0);
    conn.execute(
        "INSERT INTO chapters (id, document_id, order_index, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           order_index = excluded.order_index,
           data = excluded.data",
        params![id, document_id, order_index, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_figure_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "figures")?;
    let document_id = required_str(value, "documentId", "figures")?;
    let order_index = jint(value, "orderIndex").unwrap_or(0);
    conn.execute(
        "INSERT INTO figures (id, document_id, order_index, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           order_index = excluded.order_index,
           data = excluded.data",
        params![id, document_id, order_index, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_position_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "positions")?;
    let document_id = required_str(value, "documentId", "positions")?;
    let kind = jstr(value, "kind").unwrap_or_else(|| "reading".to_string());
    let dirty = i64::from(jbool(value, "dirty"));
    conn.execute(
        "INSERT INTO positions (id, document_id, kind, dirty, data) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           kind = excluded.kind,
           dirty = excluded.dirty,
           data = excluded.data",
        params![id, document_id, kind, dirty, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_bookmark_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "bookmarks")?;
    let document_id = required_str(value, "documentId", "bookmarks")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO bookmarks (id, document_id, created_at, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           created_at = excluded.created_at,
           data = excluded.data",
        params![id, document_id, created_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_highlight_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "highlights")?;
    let document_id = required_str(value, "documentId", "highlights")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    let deleted_at = jint(value, "deletedAt");
    let dirty = i64::from(jbool(value, "dirty"));
    conn.execute(
        "INSERT INTO highlights (id, document_id, created_at, deleted_at, dirty, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           created_at = excluded.created_at,
           deleted_at = excluded.deleted_at,
           dirty = excluded.dirty,
           data = excluded.data",
        params![
            id,
            document_id,
            created_at,
            deleted_at,
            dirty,
            encode(value)?
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_collection_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "collections")?;
    let name = jstr(value, "name").unwrap_or_default();
    let created_at = jint(value, "createdAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO collections (id, name, created_at, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           created_at = excluded.created_at,
           data = excluded.data",
        params![id, name, created_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_collection_document_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "collectionDocuments")?;
    let collection_id = required_str(value, "collectionId", "collectionDocuments")?;
    let document_id = required_str(value, "documentId", "collectionDocuments")?;
    let added_at = jint(value, "addedAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO collection_documents (id, collection_id, document_id, added_at, data)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           collection_id = excluded.collection_id,
           document_id = excluded.document_id,
           added_at = excluded.added_at,
           data = excluded.data",
        params![id, collection_id, document_id, added_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_assessment_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "assessments")?;
    let document_id = required_str(value, "documentId", "assessments")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO assessments (id, document_id, created_at, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           created_at = excluded.created_at,
           data = excluded.data",
        params![id, document_id, created_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_assessment_attempt_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "assessmentAttempts")?;
    let assessment_id = required_str(value, "assessmentId", "assessmentAttempts")?;
    let document_id = required_str(value, "documentId", "assessmentAttempts")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    let updated_at = jint(value, "updatedAt").unwrap_or(created_at);
    conn.execute(
        "INSERT INTO assessment_attempts (id, assessment_id, document_id, created_at, updated_at, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           assessment_id = excluded.assessment_id,
           document_id = excluded.document_id,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           data = excluded.data",
        params![
            id,
            assessment_id,
            document_id,
            created_at,
            updated_at,
            encode(value)?
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_study_review_card_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "studyReviewCards")?;
    let document_id = required_str(value, "documentId", "studyReviewCards")?;
    let assessment_id = required_str(value, "assessmentId", "studyReviewCards")?;
    let due_at = jint(value, "dueAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO study_review_cards (id, document_id, assessment_id, due_at, data)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           document_id = excluded.document_id,
           assessment_id = excluded.assessment_id,
           due_at = excluded.due_at,
           data = excluded.data",
        params![id, document_id, assessment_id, due_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_study_review_event_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let id = required_str(value, "id", "studyReviewEvents")?;
    let card_id = required_str(value, "cardId", "studyReviewEvents")?;
    let document_id = required_str(value, "documentId", "studyReviewEvents")?;
    let created_at = jint(value, "createdAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO study_review_events (id, card_id, document_id, created_at, data)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           card_id = excluded.card_id,
           document_id = excluded.document_id,
           created_at = excluded.created_at,
           data = excluded.data",
        params![id, card_id, document_id, created_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn put_reading_queue_conn(conn: &Connection, value: &Value) -> Result<(), String> {
    let document_id = required_str(value, "documentId", "readingQueue")?;
    let position = jint(value, "position").unwrap_or(0);
    let added_at = jint(value, "addedAt").unwrap_or(0);
    conn.execute(
        "INSERT INTO reading_queue (document_id, position, added_at, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(document_id) DO UPDATE SET
           position = excluded.position,
           added_at = excluded.added_at,
           data = excluded.data",
        params![document_id, position, added_at, encode(value)?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn load_store(conn: &Connection, store: &str) -> Result<Vec<Value>, String> {
    let sql = match store {
        "documents" => "SELECT data FROM documents",
        "chapters" => "SELECT data FROM chapters",
        "figures" => "SELECT data FROM figures",
        "positions" => "SELECT data FROM positions",
        "bookmarks" => "SELECT data FROM bookmarks",
        "highlights" => "SELECT data FROM highlights",
        "collections" => "SELECT data FROM collections",
        "collectionDocuments" => "SELECT data FROM collection_documents",
        "readingQueue" => "SELECT data FROM reading_queue",
        "assessments" => "SELECT data FROM assessments",
        "assessmentAttempts" => "SELECT data FROM assessment_attempts",
        "studyReviewCards" => "SELECT data FROM study_review_cards",
        "studyReviewEvents" => "SELECT data FROM study_review_events",
        other => return Err(format!("unknown object store `{other}`")),
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(decode(row.map_err(|e| e.to_string())?)?);
    }
    Ok(out)
}

fn put_store_row(conn: &Connection, store: &str, value: &Value) -> Result<(), String> {
    match store {
        "documents" => put_document_conn(conn, value),
        "chapters" => put_chapter_conn(conn, value),
        "figures" => put_figure_conn(conn, value),
        "positions" => put_position_conn(conn, value),
        "bookmarks" => put_bookmark_conn(conn, value),
        "highlights" => put_highlight_conn(conn, value),
        "collections" => put_collection_conn(conn, value),
        "collectionDocuments" => put_collection_document_conn(conn, value),
        "readingQueue" => put_reading_queue_conn(conn, value),
        "assessments" => put_assessment_conn(conn, value),
        "assessmentAttempts" => put_assessment_attempt_conn(conn, value),
        "studyReviewCards" => put_study_review_card_conn(conn, value),
        "studyReviewEvents" => put_study_review_event_conn(conn, value),
        other => Err(format!("unknown object store `{other}`")),
    }
}

fn delete_store_row(conn: &Connection, store: &str, key: &str) -> Result<(), String> {
    let sql = match store {
        "documents" => "DELETE FROM documents WHERE id = ?1",
        "chapters" => "DELETE FROM chapters WHERE id = ?1",
        "figures" => "DELETE FROM figures WHERE id = ?1",
        "positions" => "DELETE FROM positions WHERE id = ?1",
        "bookmarks" => "DELETE FROM bookmarks WHERE id = ?1",
        "highlights" => "DELETE FROM highlights WHERE id = ?1",
        "collections" => "DELETE FROM collections WHERE id = ?1",
        "collectionDocuments" => "DELETE FROM collection_documents WHERE id = ?1",
        "readingQueue" => "DELETE FROM reading_queue WHERE document_id = ?1",
        "assessments" => "DELETE FROM assessments WHERE id = ?1",
        "assessmentAttempts" => "DELETE FROM assessment_attempts WHERE id = ?1",
        "studyReviewCards" => "DELETE FROM study_review_cards WHERE id = ?1",
        "studyReviewEvents" => "DELETE FROM study_review_events WHERE id = ?1",
        other => return Err(format!("unknown object store `{other}`")),
    };
    conn.execute(sql, params![key]).map_err(|e| e.to_string())?;
    Ok(())
}

fn clear_store(conn: &Connection, store: &str) -> Result<(), String> {
    let sql = match store {
        "documents" => "DELETE FROM documents",
        "chapters" => "DELETE FROM chapters",
        "figures" => "DELETE FROM figures",
        "positions" => "DELETE FROM positions",
        "bookmarks" => "DELETE FROM bookmarks",
        "highlights" => "DELETE FROM highlights",
        "collections" => "DELETE FROM collections",
        "collectionDocuments" => "DELETE FROM collection_documents",
        "readingQueue" => "DELETE FROM reading_queue",
        "assessments" => "DELETE FROM assessments",
        "assessmentAttempts" => "DELETE FROM assessment_attempts",
        "studyReviewCards" => "DELETE FROM study_review_cards",
        "studyReviewEvents" => "DELETE FROM study_review_events",
        other => return Err(format!("unknown object store `{other}`")),
    };
    conn.execute(sql, []).map_err(|e| e.to_string())?;
    Ok(())
}

fn query_values(conn: &Connection, sql: &str, key: &str) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![key], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(decode(row.map_err(|e| e.to_string())?)?);
    }
    Ok(out)
}

fn query_all_values(conn: &Connection, sql: &str) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(decode(row.map_err(|e| e.to_string())?)?);
    }
    Ok(out)
}

fn query_one(conn: &Connection, sql: &str, key: &str) -> Result<Option<Value>, String> {
    let data = conn
        .query_row(sql, params![key], |row| row.get::<_, String>(0))
        .optional()
        .map_err(|e| e.to_string())?;
    match data {
        Some(raw) => Ok(Some(decode(raw)?)),
        None => Ok(None),
    }
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("could not create data directory: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("could not open database: {e}"))?;
        Self::init(conn, true)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        Self::init(conn, false)
    }

    fn init(mut conn: Connection, wal: bool) -> Result<Self, String> {
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
        if wal {
            let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
        }
        migrate(&mut conn)?;
        crate::library_search::ensure_index_version(&conn)?;
        Ok(Self { conn })
    }

    pub fn schema_version(&self) -> Result<i64, String> {
        let version: Option<i64> = self
            .conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        Ok(version.unwrap_or(0))
    }

    /* ---------- Books ---------- */

    pub fn list_documents(&self, include_deleted: bool) -> Result<Vec<Value>, String> {
        if include_deleted {
            query_all_values(
                &self.conn,
                "SELECT data FROM documents ORDER BY created_at DESC",
            )
        } else {
            query_all_values(
                &self.conn,
                "SELECT data FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC",
            )
        }
    }

    pub fn get_document(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(&self.conn, "SELECT data FROM documents WHERE id = ?1", id)
    }

    pub fn put_document(&self, book: &Value) -> Result<(), String> {
        let id = required_str(book, "id", "documents")?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let previous: Option<String> = tx
            .query_row(
                "SELECT data FROM documents WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let should_reindex = match previous {
            None => true,
            Some(raw) => match serde_json::from_str::<Value>(&raw) {
                Ok(previous_value) => {
                    search_relevant_fields(&previous_value) != search_relevant_fields(book)
                }
                Err(_) => true,
            },
        };
        put_document_conn(&tx, book)?;
        if should_reindex {
            crate::library_search::reindex_document(&tx, &id)?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn put_document_details(
        &self,
        book: &Value,
        chapters: &[Value],
        figures: &[Value],
    ) -> Result<(), String> {
        let document_id = required_str(book, "id", "documents")?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        // Replace derived rows so note edits do not leave stale chapters.
        tx.execute(
            "DELETE FROM chapters WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM figures WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        put_document_conn(&tx, book)?;
        for chapter in chapters {
            put_chapter_conn(&tx, chapter)?;
        }
        for figure in figures {
            put_figure_conn(&tx, figure)?;
        }
        crate::library_search::reindex_document(&tx, &document_id)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn get_chapters(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM chapters WHERE document_id = ?1 ORDER BY order_index ASC",
            document_id,
        )
    }

    pub fn get_figures(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM figures WHERE document_id = ?1 ORDER BY order_index ASC",
            document_id,
        )
    }

    pub fn delete_document_cascade(&self, document_id: &str) -> Result<Option<Value>, String> {
        let Some(book) = self.get_document(document_id)? else {
            return Ok(None);
        };
        let chapters = self.get_chapters(document_id)?;
        let figures = self.get_figures(document_id)?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let positions = query_values(
            &tx,
            "SELECT data FROM positions WHERE document_id = ?1",
            document_id,
        )?;
        let bookmarks = query_values(
            &tx,
            "SELECT data FROM bookmarks WHERE document_id = ?1",
            document_id,
        )?;
        let highlights = query_values(
            &tx,
            "SELECT data FROM highlights WHERE document_id = ?1",
            document_id,
        )?;
        let assessments = query_values(
            &tx,
            "SELECT data FROM assessments WHERE document_id = ?1",
            document_id,
        )?;
        let assessment_attempts = query_values(
            &tx,
            "SELECT data FROM assessment_attempts WHERE document_id = ?1",
            document_id,
        )?;
        let review_cards = query_values(
            &tx,
            "SELECT data FROM study_review_cards WHERE document_id = ?1",
            document_id,
        )?;
        let review_events = query_values(
            &tx,
            "SELECT data FROM study_review_events WHERE document_id = ?1",
            document_id,
        )?;
        for table in [
            "chapters",
            "figures",
            "positions",
            "bookmarks",
            "highlights",
            "assessments",
            "assessment_attempts",
            "study_review_cards",
            "study_review_events",
            "documents",
        ] {
            tx.execute(
                &format!("DELETE FROM {table} WHERE document_id = ?1"),
                params![document_id],
            )
            .or_else(|e| {
                if table == "documents" {
                    tx.execute("DELETE FROM documents WHERE id = ?1", params![document_id])
                } else {
                    Err(e)
                }
            })
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "DELETE FROM pdfs WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM links WHERE from_document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM graph_docs WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM retrieval_chunks WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM retrieval_vectors WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        crate::library_search::remove_document(&tx, document_id)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(json!({
            "document": book,
            "chapters": chapters,
            "figures": figures,
            "positions": positions,
            "bookmarks": bookmarks,
            "highlights": highlights,
            "assessments": assessments,
            "assessmentAttempts": assessment_attempts,
            "reviewCards": review_cards,
            "reviewEvents": review_events,
        })))
    }

    pub fn restore_document_snapshot(&self, snapshot: &Value) -> Result<(), String> {
        let Some(book) = snapshot.get("document") else {
            return Err("snapshot is missing `document`".to_string());
        };
        let mut restored = book.clone();
        if let Some(obj) = restored.as_object_mut() {
            obj.insert("deletedAt".to_string(), Value::Null);
            obj.insert("dirty".to_string(), Value::Bool(true));
        }
        let document_id = required_str(&restored, "id", "documents")?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        put_document_conn(&tx, &restored)?;
        for (field, put) in [
            (
                "chapters",
                put_chapter_conn as fn(&Connection, &Value) -> Result<(), String>,
            ),
            ("figures", put_figure_conn),
            ("positions", put_position_conn),
            ("bookmarks", put_bookmark_conn),
            ("highlights", put_highlight_conn),
            ("assessments", put_assessment_conn),
            ("assessmentAttempts", put_assessment_attempt_conn),
            ("reviewCards", put_study_review_card_conn),
            ("reviewEvents", put_study_review_event_conn),
        ] {
            if let Some(rows) = snapshot.get(field).and_then(Value::as_array) {
                for row in rows {
                    put(&tx, row)?;
                }
            }
        }
        crate::library_search::reindex_document(&tx, &document_id)?;
        tx.commit().map_err(|e| e.to_string())
    }

    /* ---------- Positions ---------- */

    pub fn list_positions(&self) -> Result<Vec<Value>, String> {
        query_all_values(&self.conn, "SELECT data FROM positions")
    }

    pub fn get_position(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(&self.conn, "SELECT data FROM positions WHERE id = ?1", id)
    }

    pub fn put_position(&self, position: &Value) -> Result<(), String> {
        put_position_conn(&self.conn, position)
    }

    /* ---------- Bookmarks ---------- */

    pub fn list_bookmarks(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM bookmarks WHERE document_id = ?1 ORDER BY created_at DESC",
            document_id,
        )
    }

    pub fn put_bookmark(&self, bookmark: &Value) -> Result<(), String> {
        put_bookmark_conn(&self.conn, bookmark)
    }

    pub fn delete_bookmark(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM bookmarks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /* ---------- Highlights ---------- */

    pub fn list_highlights(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM highlights WHERE document_id = ?1 AND deleted_at IS NULL ORDER BY created_at ASC",
            document_id,
        )
    }

    pub fn list_all_highlights(&self) -> Result<Vec<Value>, String> {
        query_all_values(
            &self.conn,
            "SELECT data FROM highlights ORDER BY created_at ASC",
        )
    }

    pub fn get_highlight(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(&self.conn, "SELECT data FROM highlights WHERE id = ?1", id)
    }

    pub fn put_highlight(&self, highlight: &Value) -> Result<(), String> {
        put_highlight_conn(&self.conn, highlight)
    }

    pub fn delete_highlight(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM highlights WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /* ---------- Settings ---------- */

    pub fn get_setting(&self, key: &str) -> Result<Option<Value>, String> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match raw {
            Some(text) => decode(text).map(Some),
            None => Ok(None),
        }
    }

    pub fn set_setting(&self, key: &str, value: &Value) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, encode(value)?],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /* ---------- Narration audio cache ---------- */

    pub fn get_audio(&self, cache_key: &str) -> Result<Option<AudioRowOutput>, String> {
        let row = self
            .conn
            .query_row(
                "SELECT data, audio FROM audio_cache WHERE cache_key = ?1",
                params![cache_key],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        match row {
            Some((data, audio)) => Ok(Some(AudioRowOutput {
                data: decode(data)?,
                audio_base64: base64::engine::general_purpose::STANDARD.encode(audio),
            })),
            None => Ok(None),
        }
    }

    pub fn put_audio(&self, input: &AudioRowInput) -> Result<(), String> {
        let audio = base64::engine::general_purpose::STANDARD
            .decode(input.audio_base64.as_bytes())
            .map_err(|e| format!("invalid audio payload: {e}"))?;
        self.conn
            .execute(
                "INSERT INTO audio_cache (cache_key, document_id, bytes, audio, data)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(cache_key) DO UPDATE SET
                   document_id = excluded.document_id,
                   bytes = excluded.bytes,
                   audio = excluded.audio,
                   data = excluded.data",
                params![
                    input.cache_key,
                    input.document_id,
                    input.bytes,
                    audio,
                    encode(&input.data)?
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_audio(&self, cache_key: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM audio_cache WHERE cache_key = ?1",
                params![cache_key],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_audio_for_document(
        &self,
        document_id: &str,
    ) -> Result<Vec<AudioRowOutput>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT data, audio FROM audio_cache WHERE document_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![document_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (data, audio) = row.map_err(|e| e.to_string())?;
            out.push(AudioRowOutput {
                data: decode(data)?,
                audio_base64: base64::engine::general_purpose::STANDARD.encode(audio),
            });
        }
        Ok(out)
    }

    pub fn clear_audio_cache(&self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM audio_cache", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_audio_for_document(&self, document_id: &str) -> Result<usize, String> {
        self.conn
            .execute(
                "DELETE FROM audio_cache WHERE document_id = ?1",
                params![document_id],
            )
            .map_err(|e| e.to_string())
    }

    pub fn audio_cache_usage(&self) -> Result<Vec<AudioCacheUsage>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT document_id, COUNT(*), COALESCE(SUM(bytes), 0)
                 FROM audio_cache GROUP BY document_id ORDER BY document_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AudioCacheUsage {
                    document_id: row.get(0)?,
                    clip_count: row.get(1)?,
                    bytes: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn prune_audio_cache(&self, valid_document_ids: &[String]) -> Result<usize, String> {
        if valid_document_ids.is_empty() {
            return self
                .conn
                .execute("DELETE FROM audio_cache", [])
                .map_err(|e| e.to_string());
        }
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let existing: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT DISTINCT document_id FROM audio_cache")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut ids = Vec::new();
            for row in rows {
                ids.push(row.map_err(|e| e.to_string())?);
            }
            ids
        };
        let mut removed = 0usize;
        for document_id in existing {
            if !valid_document_ids.iter().any(|valid| valid == &document_id) {
                removed += tx
                    .execute(
                        "DELETE FROM audio_cache WHERE document_id = ?1",
                        params![document_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /* ---------- Collections ---------- */

    pub fn list_collections(&self) -> Result<Vec<Value>, String> {
        query_all_values(
            &self.conn,
            "SELECT data FROM collections ORDER BY created_at ASC",
        )
    }

    pub fn get_collection(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(&self.conn, "SELECT data FROM collections WHERE id = ?1", id)
    }

    pub fn put_collection(&self, collection: &Value) -> Result<(), String> {
        let id = required_str(collection, "id", "collections")?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        put_collection_conn(&tx, collection)?;
        for document_id in crate::library_search::collection_document_ids(&tx, &id) {
            crate::library_search::reindex_document(&tx, &document_id)?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn delete_collection(&self, id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let document_ids = crate::library_search::collection_document_ids(&tx, id);
        tx.execute(
            "DELETE FROM collection_documents WHERE collection_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM collections WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        for document_id in document_ids {
            crate::library_search::reindex_document(&tx, &document_id)?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn list_collection_documents(
        &self,
        collection_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        match collection_id {
            Some(id) => query_values(
                &self.conn,
                "SELECT data FROM collection_documents WHERE collection_id = ?1 ORDER BY added_at ASC",
                id,
            ),
            None => query_all_values(
                &self.conn,
                "SELECT data FROM collection_documents ORDER BY added_at ASC",
            ),
        }
    }

    pub fn add_document_to_collection(
        &self,
        collection_id: &str,
        document_id: &str,
    ) -> Result<(), String> {
        if self.get_collection(collection_id)?.is_none() {
            return Ok(());
        }
        let Some(book) = self.get_document(document_id)? else {
            return Ok(());
        };
        if book.get("deletedAt").and_then(Value::as_i64).is_some() {
            return Ok(());
        }
        let id = format!("{collection_id}:{document_id}");
        let row = json!({
            "id": id,
            "collectionId": collection_id,
            "documentId": document_id,
            "addedAt": now_ms(),
        });
        self.conn
            .execute(
                "INSERT OR IGNORE INTO collection_documents (id, collection_id, document_id, added_at, data)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    row["id"].as_str(),
                    collection_id,
                    document_id,
                    row["addedAt"].as_i64(),
                    encode(&row)?
                ],
            )
            .map_err(|e| e.to_string())?;
        crate::library_search::reindex_document(&self.conn, document_id)?;
        Ok(())
    }

    pub fn remove_document_from_collection(
        &self,
        collection_id: &str,
        document_id: &str,
    ) -> Result<(), String> {
        let id = format!("{collection_id}:{document_id}");
        self.conn
            .execute(
                "DELETE FROM collection_documents WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        crate::library_search::reindex_document(&self.conn, document_id)?;
        Ok(())
    }

    pub fn replace_document_collections(
        &self,
        document_id: &str,
        collection_ids: &[String],
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let existing = query_values(
            &tx,
            "SELECT data FROM collection_documents WHERE document_id = ?1",
            document_id,
        )?;
        for row in &existing {
            let cid = jstr(row, "collectionId").unwrap_or_default();
            if !collection_ids.iter().any(|id| id == &cid) {
                let key = jstr(row, "id").unwrap_or_default();
                tx.execute(
                    "DELETE FROM collection_documents WHERE id = ?1",
                    params![key],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        for cid in collection_ids {
            let exists: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM collections WHERE id = ?1",
                    params![cid],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if exists.is_none() {
                continue;
            }
            let id = format!("{cid}:{document_id}");
            let already: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM collection_documents WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if already.is_none() {
                let row = json!({
                    "id": id,
                    "collectionId": cid,
                    "documentId": document_id,
                    "addedAt": now_ms(),
                });
                put_collection_document_conn(&tx, &row)?;
            }
        }
        crate::library_search::reindex_document(&tx, document_id)?;
        tx.commit().map_err(|e| e.to_string())
    }

    /* ---------- Reading queue ---------- */

    pub fn list_reading_queue(&self) -> Result<Vec<Value>, String> {
        query_all_values(
            &self.conn,
            "SELECT data FROM reading_queue ORDER BY position ASC",
        )
    }

    pub fn save_reading_queue(&self, items: &[Value]) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM reading_queue", [])
            .map_err(|e| e.to_string())?;
        for (index, item) in items.iter().enumerate() {
            let mut row = item.clone();
            if let Some(obj) = row.as_object_mut() {
                obj.insert("position".to_string(), json!(index));
            }
            put_reading_queue_conn(&tx, &row)?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /* ---------- PDF index ---------- */

    /* ---------- Chapter checks ---------- */

    pub fn put_assessment(&self, assessment: &Value) -> Result<(), String> {
        put_assessment_conn(&self.conn, assessment)
    }

    pub fn get_assessment(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(&self.conn, "SELECT data FROM assessments WHERE id = ?1", id)
    }

    pub fn list_assessments(&self, document_id: Option<&str>) -> Result<Vec<Value>, String> {
        match document_id {
            Some(book) => query_values(
                &self.conn,
                "SELECT data FROM assessments WHERE document_id = ?1 ORDER BY created_at DESC",
                book,
            ),
            None => query_all_values(
                &self.conn,
                "SELECT data FROM assessments ORDER BY created_at DESC",
            ),
        }
    }

    pub fn delete_assessment(&self, id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM assessment_attempts WHERE assessment_id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM assessments WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn put_assessment_attempt(&self, attempt: &Value) -> Result<(), String> {
        put_assessment_attempt_conn(&self.conn, attempt)
    }

    pub fn get_assessment_attempt(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(
            &self.conn,
            "SELECT data FROM assessment_attempts WHERE id = ?1",
            id,
        )
    }

    pub fn list_assessment_attempts(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM assessment_attempts WHERE document_id = ?1 ORDER BY created_at DESC, updated_at DESC",
            document_id,
        )
    }

    pub fn list_attempts_for_assessment(&self, assessment_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM assessment_attempts WHERE assessment_id = ?1 ORDER BY created_at DESC, updated_at DESC",
            assessment_id,
        )
    }

    pub fn list_all_assessment_attempts(&self) -> Result<Vec<Value>, String> {
        query_all_values(
            &self.conn,
            "SELECT data FROM assessment_attempts ORDER BY created_at DESC, updated_at DESC",
        )
    }

    /* ---------- Spaced review ---------- */

    pub fn put_review_card(&self, card: &Value) -> Result<(), String> {
        put_study_review_card_conn(&self.conn, card)
    }

    pub fn get_review_card(&self, id: &str) -> Result<Option<Value>, String> {
        query_one(
            &self.conn,
            "SELECT data FROM study_review_cards WHERE id = ?1",
            id,
        )
    }

    pub fn list_review_cards(
        &self,
        document_id: Option<&str>,
        assessment_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        match (document_id, assessment_id) {
            (Some(book), Some(assessment)) => {
                let rows = query_values(
                    &self.conn,
                    "SELECT data FROM study_review_cards
                     WHERE assessment_id = ?1 ORDER BY due_at ASC, id ASC",
                    assessment,
                )?;
                Ok(rows
                    .into_iter()
                    .filter(|row| row.get("documentId").and_then(Value::as_str) == Some(book))
                    .collect())
            }
            (Some(book), None) => query_values(
                &self.conn,
                "SELECT data FROM study_review_cards
                 WHERE document_id = ?1 ORDER BY due_at ASC, id ASC",
                book,
            ),
            (None, Some(assessment)) => query_values(
                &self.conn,
                "SELECT data FROM study_review_cards
                 WHERE assessment_id = ?1 ORDER BY due_at ASC, id ASC",
                assessment,
            ),
            (None, None) => query_all_values(
                &self.conn,
                "SELECT data FROM study_review_cards ORDER BY due_at ASC, id ASC",
            ),
        }
    }

    pub fn delete_review_card(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM study_review_cards WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn due_review_cards(&self, now: i64) -> Result<Vec<Value>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT data FROM study_review_cards
                 WHERE due_at <= ?1 ORDER BY due_at ASC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![now], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(decode(row.map_err(|e| e.to_string())?)?);
        }
        Ok(out)
    }

    pub fn put_review_event(&self, event: &Value) -> Result<(), String> {
        put_study_review_event_conn(&self.conn, event)
    }

    pub fn list_review_events(
        &self,
        document_id: Option<&str>,
        card_id: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        match (document_id, card_id) {
            (Some(book), Some(card)) => {
                let rows = query_values(
                    &self.conn,
                    "SELECT data FROM study_review_events
                     WHERE card_id = ?1 ORDER BY created_at ASC, id ASC",
                    card,
                )?;
                Ok(rows
                    .into_iter()
                    .filter(|row| row.get("documentId").and_then(Value::as_str) == Some(book))
                    .collect())
            }
            (Some(book), None) => query_values(
                &self.conn,
                "SELECT data FROM study_review_events
                 WHERE document_id = ?1 ORDER BY created_at ASC, id ASC",
                book,
            ),
            (None, Some(card)) => query_values(
                &self.conn,
                "SELECT data FROM study_review_events
                 WHERE card_id = ?1 ORDER BY created_at ASC, id ASC",
                card,
            ),
            (None, None) => query_all_values(
                &self.conn,
                "SELECT data FROM study_review_events ORDER BY created_at ASC, id ASC",
            ),
        }
    }

    pub fn put_pdf_meta(
        &self,
        document_id: &str,
        file_name: &str,
        size_bytes: i64,
        sha256: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO pdfs (document_id, file_name, size_bytes, sha256, stored_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(document_id) DO UPDATE SET
                   file_name = excluded.file_name,
                   size_bytes = excluded.size_bytes,
                   sha256 = excluded.sha256,
                   stored_at = excluded.stored_at",
                params![document_id, file_name, size_bytes, sha256, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    #[cfg(test)]
    pub fn get_pdf_meta(&self, document_id: &str) -> Result<Option<Value>, String> {
        let row = self
            .conn
            .query_row(
                "SELECT file_name, size_bytes, sha256, stored_at FROM pdfs WHERE document_id = ?1",
                params![document_id],
                |row| {
                    Ok(json!({
                        "documentId": document_id,
                        "fileName": row.get::<_, String>(0)?,
                        "sizeBytes": row.get::<_, i64>(1)?,
                        "sha256": row.get::<_, String>(2)?,
                        "storedAt": row.get::<_, i64>(3)?,
                    }))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(row)
    }

    pub fn delete_pdf_meta(&self, document_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM pdfs WHERE document_id = ?1",
                params![document_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /* ---------- Full wipe & generic transaction ops ---------- */

    pub fn remove_all(&self) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for table in [
            "documents",
            "chapters",
            "figures",
            "positions",
            "bookmarks",
            "highlights",
            "settings",
            "audio_cache",
            "collections",
            "collection_documents",
            "reading_queue",
            "pdfs",
            "assessments",
            "assessment_attempts",
            "study_review_cards",
            "study_review_events",
            "links",
            "graph_entities",
            "graph_relations",
            "graph_evidence",
            "graph_tags",
            "graph_docs",
            "graph_meta",
            "retrieval_chunks",
            "retrieval_vectors",
            "retrieval_meta",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| e.to_string())?;
        }
        crate::library_search::clear_index(&tx)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn apply_ops(&self, ops: &[StorageOp]) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let mut affected: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut rebuild_all = false;
        for op in ops {
            match op {
                StorageOp::Put { store, value } => {
                    match store.as_str() {
                        "documents" => {
                            if let Some(id) = jstr(value, "id") {
                                affected.insert(id);
                            }
                        }
                        "chapters" => {
                            if let Some(id) = jstr(value, "documentId") {
                                affected.insert(id);
                            }
                        }
                        "collectionDocuments" => {
                            if let Some(id) = jstr(value, "id") {
                                if let Some(previous) =
                                    crate::library_search::collection_document_row_document_id(
                                        &tx, &id,
                                    )
                                {
                                    affected.insert(previous);
                                }
                            }
                            if let Some(id) = jstr(value, "documentId") {
                                affected.insert(id);
                            }
                        }
                        "collections" => {
                            if let Some(id) = jstr(value, "id") {
                                for document_id in
                                    crate::library_search::collection_document_ids(&tx, &id)
                                {
                                    affected.insert(document_id);
                                }
                            }
                        }
                        _ => {}
                    }
                    put_store_row(&tx, store, value)?;
                }
                StorageOp::Delete { store, key } => {
                    match store.as_str() {
                        "documents" => {
                            affected.insert(key.clone());
                        }
                        "chapters" => {
                            if let Some(document_id) =
                                crate::library_search::chapter_document_id(&tx, key)
                            {
                                affected.insert(document_id);
                            }
                        }
                        "collectionDocuments" => {
                            if let Some(document_id) =
                                crate::library_search::collection_document_row_document_id(&tx, key)
                            {
                                affected.insert(document_id);
                            }
                        }
                        "collections" => {
                            for document_id in
                                crate::library_search::collection_document_ids(&tx, key)
                            {
                                affected.insert(document_id);
                            }
                        }
                        _ => {}
                    }
                    delete_store_row(&tx, store, key)?;
                }
                StorageOp::Clear { store } => {
                    match store.as_str() {
                        "documents" | "chapters" => {
                            rebuild_all = true;
                        }
                        "collectionDocuments" | "collections" => {
                            for document_id in
                                crate::library_search::all_collection_document_ids(&tx)
                            {
                                affected.insert(document_id);
                            }
                        }
                        _ => {}
                    }
                    clear_store(&tx, store)?;
                }
            }
        }
        if rebuild_all {
            crate::library_search::rebuild_index(&tx)?;
        } else {
            for document_id in affected {
                crate::library_search::reindex_document(&tx, &document_id)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn load_store_rows(&self, store: &str) -> Result<Vec<Value>, String> {
        load_store(&self.conn, store)
    }

    /* ---------- Library search (SQLite FTS5) ---------- */

    pub fn search_library(
        &self,
        query: &str,
        filters: Option<&goosh_core::search::LibrarySearchFilters>,
        limit: Option<usize>,
    ) -> Result<crate::library_search::SearchResponse, String> {
        crate::library_search::search_library(&self.conn, query, filters, limit)
    }

    pub fn search_index_status(&self) -> Result<crate::library_search::SearchIndexStatus, String> {
        crate::library_search::index_status(&self.conn)
    }

    pub fn search_index_document(&self, document_id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        crate::library_search::reindex_document(&tx, document_id)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn search_remove_document(&self, document_id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        crate::library_search::remove_document(&tx, document_id)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn search_rebuild_index(&self) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        crate::library_search::rebuild_index(&tx)?;
        tx.commit().map_err(|e| e.to_string())
    }

    /* ---------- Local knowledge graph (derived, rebuildable) ---------- */

    pub fn load_knowledge_state(&self) -> Result<Option<Value>, String> {
        let meta_raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM graph_meta WHERE key = 'meta'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(meta_raw) = meta_raw else {
            return Ok(None);
        };
        let meta: Value = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;
        let links = query_all_values(&self.conn, "SELECT data FROM links ORDER BY id ASC")?;
        let entities = query_all_values(
            &self.conn,
            "SELECT data FROM graph_entities ORDER BY id ASC",
        )?;
        let relations = query_all_values(
            &self.conn,
            "SELECT data FROM graph_relations ORDER BY id ASC",
        )?;
        let evidence = query_all_values(
            &self.conn,
            "SELECT data FROM graph_evidence ORDER BY id ASC",
        )?;
        let tags = query_all_values(&self.conn, "SELECT data FROM graph_tags ORDER BY id ASC")?;
        let docs = query_all_values(
            &self.conn,
            "SELECT data FROM graph_docs ORDER BY document_id ASC",
        )?;
        let version = meta.get("version").and_then(Value::as_i64).unwrap_or(0);
        Ok(Some(json!({
            "version": version,
            "links": links,
            "entities": entities,
            "relations": relations,
            "evidence": evidence,
            "tags": tags,
            "docs": docs,
            "meta": meta,
        })))
    }

    pub fn replace_knowledge_state(&self, knowledge: &Value) -> Result<(), String> {
        let links = knowledge
            .get("links")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `links`".to_string())?;
        let entities = knowledge
            .get("entities")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `entities`".to_string())?;
        let relations = knowledge
            .get("relations")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `relations`".to_string())?;
        let evidence = knowledge
            .get("evidence")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `evidence`".to_string())?;
        let tags = knowledge
            .get("tags")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `tags`".to_string())?;
        let docs = knowledge
            .get("docs")
            .and_then(Value::as_array)
            .ok_or_else(|| "knowledge state is missing `docs`".to_string())?;
        let meta = knowledge
            .get("meta")
            .ok_or_else(|| "knowledge state is missing `meta`".to_string())?;
        if links.iter().any(|row| jstr(row, "id").is_none())
            || entities.iter().any(|row| jstr(row, "id").is_none())
            || relations.iter().any(|row| jstr(row, "id").is_none())
            || evidence.iter().any(|row| jstr(row, "id").is_none())
            || tags.iter().any(|row| jstr(row, "id").is_none())
            || docs.iter().any(|row| jstr(row, "id").is_none())
        {
            return Err("knowledge rows are missing `id`".to_string());
        }
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for table in [
            "links",
            "graph_entities",
            "graph_relations",
            "graph_evidence",
            "graph_tags",
            "graph_docs",
            "graph_meta",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| e.to_string())?;
        }
        for row in links {
            let id = required_str(row, "id", "links")?;
            let from_document_id = jstr(row, "fromDocumentId").unwrap_or_default();
            let target_document_id = jstr(row, "targetDocumentId");
            let target_key = jstr(row, "targetKey").unwrap_or_default();
            let kind = jstr(row, "kind").unwrap_or_default();
            tx.execute(
                "INSERT INTO links (id, from_document_id, target_document_id, target_key, kind, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    from_document_id,
                    target_document_id,
                    target_key,
                    kind,
                    encode(row)?
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in entities {
            let id = required_str(row, "id", "graph_entities")?;
            let normalized_name = jstr(row, "normalizedName").unwrap_or_default();
            let kind = jstr(row, "kind").unwrap_or_default();
            tx.execute(
                "INSERT INTO graph_entities (id, normalized_name, kind, data) VALUES (?1, ?2, ?3, ?4)",
                params![id, normalized_name, kind, encode(row)?],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in relations {
            let id = required_str(row, "id", "graph_relations")?;
            let from_entity_id = jstr(row, "fromEntityId").unwrap_or_default();
            let to_entity_id = jstr(row, "toEntityId").unwrap_or_default();
            let kind = jstr(row, "kind").unwrap_or_default();
            tx.execute(
                "INSERT INTO graph_relations (id, from_entity_id, to_entity_id, kind, data)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, from_entity_id, to_entity_id, kind, encode(row)?],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in evidence {
            let id = required_str(row, "id", "graph_evidence")?;
            let relation_id = jstr(row, "relationId");
            let entity_id = jstr(row, "entityId");
            let document_id = jstr(row, "documentId").unwrap_or_default();
            tx.execute(
                "INSERT INTO graph_evidence (id, relation_id, entity_id, document_id, data)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, relation_id, entity_id, document_id, encode(row)?],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in tags {
            let id = required_str(row, "id", "graph_tags")?;
            tx.execute(
                "INSERT INTO graph_tags (id, data) VALUES (?1, ?2)",
                params![id, encode(row)?],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in docs {
            let id = required_str(row, "id", "graph_docs")?;
            let document_id = jstr(row, "documentId").unwrap_or_else(|| id.clone());
            let updated_at = jint(row, "updatedAt").unwrap_or(0);
            tx.execute(
                "INSERT INTO graph_docs (id, document_id, updated_at, data) VALUES (?1, ?2, ?3, ?4)",
                params![id, document_id, updated_at, encode(row)?],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "INSERT INTO graph_meta (key, value) VALUES ('meta', ?1)",
            params![encode(meta)?],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn clear_knowledge_state(&self) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for table in [
            "links",
            "graph_entities",
            "graph_relations",
            "graph_evidence",
            "graph_tags",
            "graph_docs",
            "graph_meta",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /* ---------- Local retrieval index (derived, rebuildable) ---------- */

    pub fn load_retrieval_index(&self) -> Result<Option<Value>, String> {
        let meta_raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM retrieval_meta WHERE key = 'meta'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(meta_raw) = meta_raw else {
            return Ok(None);
        };
        let meta: Value = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;
        let chunks = query_all_values(
            &self.conn,
            "SELECT data FROM retrieval_chunks
             ORDER BY document_id ASC, order_index ASC, id ASC",
        )?;
        let mut stmt = self
            .conn
            .prepare("SELECT data, vector FROM retrieval_vectors ORDER BY chunk_id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut vectors = Vec::new();
        for row in rows {
            let (data_raw, bytes) = row.map_err(|e| e.to_string())?;
            let mut data = decode(data_raw)?;
            if let Some(obj) = data.as_object_mut() {
                obj.insert(
                    "vector".to_string(),
                    Value::String(base64::engine::general_purpose::STANDARD.encode(bytes)),
                );
            }
            vectors.push(data);
        }
        Ok(Some(json!({
            "meta": meta,
            "chunks": chunks,
            "vectors": vectors,
        })))
    }

    pub fn replace_retrieval_index(&self, index: &Value) -> Result<(), String> {
        if !index.is_object() {
            return Err("retrieval index payload must be an object".to_string());
        }
        let meta = index
            .get("meta")
            .ok_or_else(|| "retrieval index is missing `meta`".to_string())?;
        if !meta.is_object() {
            return Err("retrieval `meta` must be an object".to_string());
        }
        let chunks = index
            .get("chunks")
            .and_then(Value::as_array)
            .ok_or_else(|| "retrieval index is missing `chunks`".to_string())?;
        let vectors = index
            .get("vectors")
            .and_then(Value::as_array)
            .ok_or_else(|| "retrieval index is missing `vectors`".to_string())?;
        // Validate every row before clearing the current derived index.
        let mut chunk_documents = Vec::with_capacity(chunks.len());
        for chunk in chunks {
            let document_id = required_str(chunk, "documentId", "retrieval_chunks")?;
            required_str(chunk, "id", "retrieval_chunks")?;
            required_str(chunk, "chapterId", "retrieval_chunks")?;
            required_str(chunk, "paragraphId", "retrieval_chunks")?;
            required_str(chunk, "contentHash", "retrieval_chunks")?;
            chunk_documents.push(document_id);
        }
        let parsed_vectors = vectors
            .iter()
            .map(parse_retrieval_vector)
            .collect::<Result<Vec<_>, _>>()?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for table in ["retrieval_chunks", "retrieval_vectors", "retrieval_meta"] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| e.to_string())?;
        }
        for (chunk, document_id) in chunks.iter().zip(chunk_documents.iter()) {
            insert_retrieval_chunk(&tx, chunk, document_id)?;
        }
        for row in &parsed_vectors {
            insert_retrieval_vector(&tx, row)?;
        }
        write_retrieval_meta(&tx, meta)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn apply_retrieval_document(
        &self,
        document_id: &str,
        update: &Value,
    ) -> Result<(), String> {
        if !update.is_object() {
            return Err("retrieval update must be an object".to_string());
        }
        let meta = update
            .get("meta")
            .ok_or_else(|| "retrieval update is missing `meta`".to_string())?;
        if !meta.is_object() {
            return Err("retrieval `meta` must be an object".to_string());
        }
        let chunks = match update.get("chunks") {
            None | Some(Value::Null) => None,
            Some(Value::Array(rows)) => Some(rows),
            Some(_) => return Err("retrieval `chunks` must be an array".to_string()),
        };
        let upsert_vectors = match update.get("upsertVectors") {
            None | Some(Value::Null) => None,
            Some(Value::Array(rows)) => Some(
                rows.iter()
                    .map(parse_retrieval_vector)
                    .collect::<Result<Vec<_>, _>>()?,
            ),
            Some(_) => return Err("retrieval `upsertVectors` must be an array".to_string()),
        };
        let delete_ids: Vec<String> = match update.get("deleteVectorIds") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(rows)) => rows
                .iter()
                .map(|row| {
                    row.as_str()
                        .map(str::to_owned)
                        .ok_or_else(|| "vector ids must be strings".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?,
            Some(_) => return Err("retrieval `deleteVectorIds` must be an array".to_string()),
        };
        if let Some(rows) = chunks {
            for chunk in rows {
                let chunk_document_id = required_str(chunk, "documentId", "retrieval_chunks")?;
                if chunk_document_id != document_id {
                    return Err("retrieval chunk belongs to another document".to_string());
                }
                required_str(chunk, "id", "retrieval_chunks")?;
                required_str(chunk, "chapterId", "retrieval_chunks")?;
                required_str(chunk, "paragraphId", "retrieval_chunks")?;
                required_str(chunk, "contentHash", "retrieval_chunks")?;
            }
        }
        if let Some(rows) = &upsert_vectors {
            for row in rows {
                if row.document_id != document_id {
                    return Err("retrieval vector belongs to another document".to_string());
                }
            }
        }
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        if let Some(rows) = chunks {
            tx.execute(
                "DELETE FROM retrieval_chunks WHERE document_id = ?1",
                params![document_id],
            )
            .map_err(|e| e.to_string())?;
            for chunk in rows {
                insert_retrieval_chunk(&tx, chunk, document_id)?;
            }
        }
        for chunk_id in &delete_ids {
            tx.execute(
                "DELETE FROM retrieval_vectors WHERE chunk_id = ?1",
                params![chunk_id],
            )
            .map_err(|e| e.to_string())?;
        }
        for row in upsert_vectors.unwrap_or_default() {
            insert_retrieval_vector(&tx, &row)?;
        }
        write_retrieval_meta(&tx, meta)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn remove_retrieval_document(&self, document_id: &str, meta: &Value) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM retrieval_chunks WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM retrieval_vectors WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        write_retrieval_meta(&tx, meta)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn clear_retrieval_index(&self) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for table in ["retrieval_chunks", "retrieval_vectors", "retrieval_meta"] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    #[cfg(test)]
    pub fn knowledge_links_from(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM links WHERE from_document_id = ?1 ORDER BY id ASC",
            document_id,
        )
    }

    #[cfg(test)]
    pub fn knowledge_backlinks(&self, document_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM links WHERE target_document_id = ?1 ORDER BY id ASC",
            document_id,
        )
    }

    #[cfg(test)]
    pub fn knowledge_entities(&self, query: &str) -> Result<Vec<Value>, String> {
        let needle = goosh_core::search::normalize_for_search(query);
        if needle.trim().is_empty() {
            return query_all_values(
                &self.conn,
                "SELECT data FROM graph_entities ORDER BY id ASC",
            );
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT data FROM graph_entities WHERE normalized_name LIKE '%' || ?1 || '%' ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![needle], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(decode(row.map_err(|e| e.to_string())?)?);
        }
        Ok(out)
    }

    #[cfg(test)]
    pub fn knowledge_relations_for(&self, entity_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM graph_relations WHERE from_entity_id = ?1 OR to_entity_id = ?1 ORDER BY id ASC",
            entity_id,
        )
    }

    #[cfg(test)]
    pub fn knowledge_evidence_for_relation(&self, relation_id: &str) -> Result<Vec<Value>, String> {
        query_values(
            &self.conn,
            "SELECT data FROM graph_evidence WHERE relation_id = ?1 ORDER BY id ASC",
            relation_id,
        )
    }

    #[cfg(test)]
    pub fn knowledge_tags(&self) -> Result<Vec<Value>, String> {
        query_all_values(&self.conn, "SELECT data FROM graph_tags ORDER BY id ASC")
    }
}

fn migrate(conn: &mut Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version INTEGER PRIMARY KEY,
           applied_at INTEGER NOT NULL
         );",
    )
    .map_err(|e| e.to_string())?;
    let applied: Vec<i64> = {
        let mut stmt = conn
            .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        out
    };
    for (version, sql) in SCHEMA_MIGRATIONS {
        if applied.contains(version) {
            continue;
        }
        let tx: Transaction = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(sql).map_err(|e| e.to_string())?;
        if *version == 4 {
            migrate_v4_rows(&tx)?;
        }
        if *version == 5 {
            crate::library_search::populate_after_migration(&tx)?;
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![version, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn migrate_book_id_field(value: &mut Value) {
    if let Some(obj) = value.as_object_mut() {
        if let Some(book_id) = obj.remove("bookId") {
            obj.insert("documentId".to_string(), book_id);
        }
    }
}

/// Rewrites legacy v3 JSON rows after migration 4 renames the tables/columns:
/// documents gain `format: "pdf"`, chapters/paragraphs and all document-scoped
/// rows map `bookId` → `documentId`, and settings map `activeBookId`.
fn migrate_v4_rows(tx: &Transaction) -> Result<(), String> {
    let tables = [
        "documents",
        "chapters",
        "figures",
        "positions",
        "bookmarks",
        "highlights",
        "audio_cache",
        "collection_documents",
        "reading_queue",
        "assessments",
        "assessment_attempts",
        "study_review_cards",
        "study_review_events",
    ];
    for table in tables {
        let rows: Vec<(i64, String)> = {
            let mut stmt = tx
                .prepare(&format!("SELECT rowid, data FROM {table}"))
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };
        for (rowid, raw) in rows {
            let mut value = decode(raw)?;
            if table == "documents" {
                if let Some(obj) = value.as_object_mut() {
                    obj.entry("format".to_string())
                        .or_insert_with(|| Value::String("pdf".to_string()));
                }
            } else if table == "chapters" {
                migrate_book_id_field(&mut value);
                if let Some(paragraphs) = value.get_mut("paragraphs").and_then(Value::as_array_mut)
                {
                    for paragraph in paragraphs {
                        migrate_book_id_field(paragraph);
                    }
                }
            } else {
                migrate_book_id_field(&mut value);
            }
            tx.execute(
                &format!("UPDATE {table} SET data = ?1 WHERE rowid = ?2"),
                params![encode(&value)?, rowid],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    if let Some(raw) = tx
        .query_row(
            "SELECT value FROM settings WHERE key = 'appSettings'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        if let Ok(mut value) = serde_json::from_str::<Value>(&raw) {
            if let Some(obj) = value.as_object_mut() {
                if let Some(active_book_id) = obj.remove("activeBookId") {
                    obj.insert("activeDocumentId".to_string(), active_book_id);
                    tx.execute(
                        "UPDATE settings SET value = ?1 WHERE key = 'appSettings'",
                        params![encode(&value)?],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_book(id: &str) -> Value {
        json!({
            "id": id,
            "title": "Sample",
            "author": "Ada",
            "createdAt": 10,
            "updatedAt": 20,
            "deletedAt": null,
            "contentHash": "hash-a",
            "dirty": true
        })
    }

    #[test]
    fn migration_sets_version_and_is_idempotent() {
        let mut db = Db::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), 7);
        migrate(&mut db.conn).unwrap();
        assert_eq!(db.schema_version().unwrap(), 7);
        let tables: Vec<String> = {
            let mut stmt = db
                .conn
                .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .unwrap();
            let rows = stmt.query_map([], |row| row.get(0)).unwrap();
            rows.map(Result::unwrap).collect()
        };
        for expected in [
            "documents",
            "chapters",
            "figures",
            "positions",
            "bookmarks",
            "highlights",
            "settings",
            "audio_cache",
            "collections",
            "collection_documents",
            "reading_queue",
            "pdfs",
            "assessments",
            "assessment_attempts",
            "study_review_cards",
            "study_review_events",
            "search_documents",
            "search_index",
            "search_index_meta",
            "links",
            "graph_entities",
            "graph_relations",
            "graph_evidence",
            "graph_tags",
            "graph_docs",
            "graph_meta",
            "retrieval_chunks",
            "retrieval_vectors",
            "retrieval_meta",
            "schema_migrations",
        ] {
            assert!(tables.iter().any(|t| t == expected), "missing {expected}");
        }
    }

    fn sample_knowledge_state() -> Value {
        json!({
            "version": 1,
            "links": [{
                "id": "lk:wiki:note-1:10:target",
                "fromDocumentId": "note-1",
                "fromChapterId": "note-1-c0",
                "fromParagraphId": "note-1:b1",
                "fromBlockId": "b1",
                "targetDocumentId": "target-1",
                "targetTitle": "Target",
                "targetKey": "target",
                "kind": "wikilink",
                "contextSnippet": "See [[Target]]",
                "fromOffset": 10,
                "createdAt": 10,
                "updatedAt": 20
            }],
            "entities": [{
                "id": "ge:doc:note-1",
                "normalizedName": "source note",
                "displayName": "Source Note",
                "kind": "document",
                "documentIds": ["note-1"],
                "occurrences": 1,
                "evidence": [{
                    "documentId": "note-1",
                    "chapterId": "note-1-c0",
                    "blockId": "b1",
                    "snippet": "Source Note"
                }]
            }],
            "relations": [{
                "id": "gr:links_to:1234abcd",
                "fromEntityId": "ge:doc:note-1",
                "toEntityId": "ge:doc:target-1",
                "kind": "links_to",
                "weight": 1,
                "evidence": [{
                    "documentId": "note-1",
                    "chapterId": "note-1-c0",
                    "blockId": "b1",
                    "snippet": "See [[Target]]"
                }]
            }],
            "evidence": [{
                "id": "ev:1234abcd",
                "relationId": "gr:links_to:1234abcd",
                "documentId": "note-1",
                "chapterId": "note-1-c0",
                "blockId": "b1",
                "snippet": "See [[Target]]"
            }],
            "tags": [{
                "id": "research",
                "name": "research",
                "normalized": "research",
                "documentIds": ["note-1"],
                "occurrences": 1,
                "inline": true
            }],
            "docs": [{
                "id": "note-1",
                "documentId": "note-1",
                "title": "Source Note",
                "aliases": [],
                "updatedAt": 20,
                "contentHash": "k12345678",
                "tags": ["research"],
                "inlineTags": ["research"],
                "entities": [],
                "relations": []
            }],
            "meta": {
                "version": 1,
                "indexedDocuments": 1,
                "totalDocuments": 1,
                "entities": 1,
                "relations": 1,
                "links": 1,
                "tags": 1,
                "builtAt": 20
            }
        })
    }

    #[test]
    fn knowledge_tables_migrate_replace_roundtrip_and_clear() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), 7);
        assert!(db.load_knowledge_state().unwrap().is_none());
        let state = sample_knowledge_state();
        db.replace_knowledge_state(&state).unwrap();
        let loaded = db.load_knowledge_state().unwrap().unwrap();
        assert_eq!(loaded, state);
        let links = db.knowledge_links_from("note-1").unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0]["targetTitle"], "Target");
        assert_eq!(db.knowledge_backlinks("target-1").unwrap().len(), 1);
        let entities = db.knowledge_entities("source").unwrap();
        assert_eq!(entities.len(), 1);
        assert_eq!(entities[0]["displayName"], "Source Note");
        let relations = db.knowledge_relations_for("ge:doc:target-1").unwrap();
        assert_eq!(relations.len(), 1);
        assert_eq!(relations[0]["kind"], "links_to");
        let evidence = db
            .knowledge_evidence_for_relation("gr:links_to:1234abcd")
            .unwrap();
        assert_eq!(evidence.len(), 1);
        assert_eq!(evidence[0]["snippet"], "See [[Target]]");
        let tags = db.knowledge_tags().unwrap();
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0]["name"], "research");
        // Invalid payloads fail before touching existing rows.
        let bad = json!({"links": "nope"});
        assert!(db.replace_knowledge_state(&bad).is_err());
        assert_eq!(db.load_knowledge_state().unwrap().unwrap(), state);
        db.clear_knowledge_state().unwrap();
        assert!(db.load_knowledge_state().unwrap().is_none());
    }

    #[test]
    fn v5_database_migrates_to_v6_and_indexes_inline_tags() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
        )
        .unwrap();
        for (version, sql) in SCHEMA_MIGRATIONS.iter().take(5) {
            conn.execute_batch(sql).unwrap();
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, 1)",
                params![version],
            )
            .unwrap();
        }
        let document = json!({
            "id": "legacy-note",
            "format": "markdown",
            "title": "Legacy Note",
            "content": "# Legacy Note\n\nBody #legacy",
            "tags": ["kept"],
            "createdAt": 5,
            "updatedAt": 7
        });
        conn.execute(
            "INSERT INTO documents (id, created_at, updated_at, deleted_at, content_hash, dirty, data)
             VALUES ('legacy-note', 5, 7, NULL, 'h', 1, ?1)",
            params![encode(&document).unwrap()],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        let db = Db { conn };
        assert_eq!(db.schema_version().unwrap(), 7);
        assert_eq!(
            db.get_document("legacy-note").unwrap().unwrap()["title"],
            "Legacy Note"
        );
        let tables: Vec<String> = {
            let mut stmt = db
                .conn
                .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
                .unwrap();
            let rows = stmt.query_map([], |row| row.get(0)).unwrap();
            rows.map(Result::unwrap).collect()
        };
        for expected in [
            "links",
            "graph_entities",
            "graph_relations",
            "graph_evidence",
            "graph_tags",
            "graph_docs",
            "graph_meta",
        ] {
            assert!(
                tables.iter().any(|table| table == expected),
                "missing {expected}"
            );
        }
        let status = db.search_index_status().unwrap();
        assert_eq!(status.indexed_documents, 1);
        assert_eq!(search(&db, "tag:legacy").total, 1);
        assert_eq!(search(&db, "tag:kept").total, 1);
    }

    #[test]
    fn inline_tags_are_extracted_for_markdown_search_but_not_code_or_urls() {
        let db = Db::open_in_memory().unwrap();
        let content = "# Research Heading\n\nInline #research and #café tags. \\#escaped\n\n`#inline-code` and https://example.com/#fragment\n\n```md\n#fenced-code\n#another\n```\n\n--- ### and #__\n";
        db.put_document_details(
            &search_doc(
                "inline-note",
                "Inline Tag Note",
                "markdown",
                &[],
                None,
                Some(content),
            ),
            &[],
            &[],
        )
        .unwrap();
        let tags = crate::library_search::extract_inline_tags(content);
        assert_eq!(tags, vec!["research", "café"]);
        let research = search(&db, "tag:research");
        assert_eq!(research.total, 1);
        assert_eq!(research.items[0].document_id, "inline-note");
        assert!(research.items[0].tags.contains(&"research".to_string()));
        assert_eq!(search(&db, "tag:cafe").total, 1);
        assert_eq!(search(&db, "tag:inline-code").total, 0);
        assert_eq!(search(&db, "tag:fenced-code").total, 0);
        assert_eq!(search(&db, "tag:another").total, 0);
        assert_eq!(search(&db, "tag:escaped").total, 0);
        assert_eq!(search(&db, "tag:fragment").total, 0);
    }

    #[test]
    fn migrates_v3_database_preserving_rows() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               applied_at INTEGER NOT NULL
             );",
        )
        .unwrap();
        for (version, sql) in &SCHEMA_MIGRATIONS[..3] {
            conn.execute_batch(sql).unwrap();
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![version, 1_000],
            )
            .unwrap();
        }
        let legacy_document = json!({
            "id": "b1",
            "title": "Legacy PDF",
            "author": "Ada",
            "createdAt": 10,
            "updatedAt": 20,
            "deletedAt": null,
            "contentHash": "hash-a",
            "dirty": true,
            "sample": false
        });
        let legacy_chapter = json!({
            "id": "c1",
            "bookId": "b1",
            "title": "Chapter 1",
            "orderIndex": 0,
            "startPage": 1,
            "paragraphs": [
                {"id": "p1", "bookId": "b1", "chapterId": "c1", "orderIndex": 0, "kind": "body", "text": "Hello", "sourcePage": 1}
            ]
        });
        conn.execute(
            "INSERT INTO books (id, created_at, updated_at, deleted_at, content_hash, dirty, data)
             VALUES ('b1', 10, 20, NULL, 'hash-a', 1, ?1)",
            params![encode(&legacy_document).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chapters (id, book_id, order_index, data) VALUES ('c1', 'b1', 0, ?1)",
            params![encode(&legacy_chapter).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO positions (id, book_id, kind, dirty, data)
             VALUES ('b1:reading', 'b1', 'reading', 1, ?1)",
            params![encode(
                &json!({"id": "b1:reading", "bookId": "b1", "kind": "reading", "percent": 42})
            )
            .unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, book_id, created_at, data)
             VALUES ('m1', 'b1', 5, ?1)",
            params![encode(&json!({"id": "m1", "bookId": "b1", "createdAt": 5})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlights (id, book_id, created_at, deleted_at, dirty, data)
             VALUES ('h1', 'b1', 6, NULL, 1, ?1)",
            params![
                encode(&json!({"id": "h1", "bookId": "b1", "createdAt": 6, "note": "Keep"}))
                    .unwrap()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collections (id, name, created_at, data)
             VALUES ('col1', 'Research', 7, ?1)",
            params![encode(&json!({"id": "col1", "name": "Research"})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collection_books (id, collection_id, book_id, added_at, data)
             VALUES ('col1:b1', 'col1', 'b1', 8, ?1)",
            params![
                encode(&json!({"id": "col1:b1", "collectionId": "col1", "bookId": "b1"})).unwrap()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO reading_queue (book_id, position, added_at, data)
             VALUES ('b1', 0, 9, ?1)",
            params![encode(&json!({"bookId": "b1", "position": 0})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_cache (cache_key, book_id, bytes, audio, data)
             VALUES ('tts-1', 'b1', 2, X'0102', ?1)",
            params![encode(&json!({"cacheKey": "tts-1", "bookId": "b1", "bytes": 2})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO pdfs (book_id, file_name, size_bytes, sha256, stored_at)
             VALUES ('b1', 'legacy.pdf', 4, 'sha', 10)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('appSettings', ?1)",
            params![encode(&json!({"activeBookId": "b1", "sidebarCollapsed": true})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO assessments (id, book_id, created_at, data)
             VALUES ('a1', 'b1', 11, ?1)",
            params![encode(&json!({"id": "a1", "bookId": "b1"})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO assessment_attempts (id, assessment_id, book_id, created_at, updated_at, data)
             VALUES ('att1', 'a1', 'b1', 12, 12, ?1)",
            params![encode(&json!({"id": "att1", "bookId": "b1"})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO study_review_cards (id, book_id, assessment_id, due_at, data)
             VALUES ('rc1', 'b1', 'a1', 13, ?1)",
            params![encode(&json!({"id": "rc1", "bookId": "b1"})).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO study_review_events (id, card_id, book_id, created_at, data)
             VALUES ('re1', 'rc1', 'b1', 14, ?1)",
            params![encode(&json!({"id": "re1", "bookId": "b1"})).unwrap()],
        )
        .unwrap();

        migrate(&mut conn).unwrap();
        let db = Db { conn };

        assert_eq!(db.schema_version().unwrap(), 7);
        let table_exists = |name: &str| -> bool {
            db.conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    params![name],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap()
                > 0
        };
        assert!(table_exists("documents"));
        assert!(!table_exists("books"));
        assert!(table_exists("collection_documents"));
        assert!(!table_exists("collection_books"));

        let documents = db.list_documents(false).unwrap();
        assert_eq!(documents.len(), 1);
        assert_eq!(documents[0]["id"], "b1");
        assert_eq!(documents[0]["format"], "pdf");
        assert_eq!(documents[0]["title"], "Legacy PDF");

        let chapters = db.get_chapters("b1").unwrap();
        assert_eq!(chapters.len(), 1);
        assert_eq!(chapters[0]["documentId"], "b1");
        assert_eq!(chapters[0]["paragraphs"][0]["documentId"], "b1");
        assert!(chapters[0].get("bookId").is_none());

        let position = db.get_position("b1:reading").unwrap().unwrap();
        assert_eq!(position["documentId"], "b1");
        assert_eq!(position["percent"], 42);
        let bookmarks = db.list_bookmarks("b1").unwrap();
        assert_eq!(bookmarks[0]["documentId"], "b1");
        let highlights = db.list_highlights("b1").unwrap();
        assert_eq!(highlights[0]["documentId"], "b1");
        assert_eq!(highlights[0]["note"], "Keep");
        let members = db.list_collection_documents(Some("col1")).unwrap();
        assert_eq!(members[0]["documentId"], "b1");
        let queue = db.list_reading_queue().unwrap();
        assert_eq!(queue[0]["documentId"], "b1");
        let audio = db.list_audio_for_document("b1").unwrap();
        assert_eq!(audio[0].data["documentId"], "b1");
        let meta = db.get_pdf_meta("b1").unwrap().unwrap();
        assert_eq!(meta["fileName"], "legacy.pdf");
        let settings = db.get_setting("appSettings").unwrap().unwrap();
        assert_eq!(settings["activeDocumentId"], "b1");
        assert!(settings.get("activeBookId").is_none());
        assert_eq!(
            db.list_assessments(Some("b1")).unwrap()[0]["documentId"],
            "b1"
        );
        assert_eq!(
            db.list_assessment_attempts("b1").unwrap()[0]["documentId"],
            "b1"
        );
        assert_eq!(
            db.list_review_cards(Some("b1"), None).unwrap()[0]["documentId"],
            "b1"
        );
        assert_eq!(
            db.list_review_events(Some("b1"), None).unwrap()[0]["documentId"],
            "b1"
        );
    }

    #[test]
    fn books_chapters_and_figures_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let mut with_pdf = sample_book("b1");
        with_pdf["pdfBytes"] = json!([1, 2, 3, 4]);
        db.put_document(&with_pdf).unwrap();
        let stored = db.get_document("b1").unwrap().unwrap();
        assert!(
            stored.get("pdfBytes").is_none(),
            "pdfBytes must not be stored in SQLite"
        );
        let mut deleted = sample_book("b2");
        deleted["createdAt"] = json!(30);
        deleted["deletedAt"] = json!(40);
        db.put_document(&deleted).unwrap();
        let live = db.list_documents(false).unwrap();
        assert_eq!(live.len(), 1);
        assert_eq!(live[0]["id"], "b1");
        let all = db.list_documents(true).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0]["id"], "b2");
        assert_eq!(db.get_document("b1").unwrap().unwrap()["title"], "Sample");

        let chapters = vec![
            json!({"id": "c2", "documentId": "b1", "orderIndex": 2}),
            json!({"id": "c1", "documentId": "b1", "orderIndex": 1}),
        ];
        let figures = vec![json!({"id": "f1", "documentId": "b1", "orderIndex": 0})];
        db.put_document_details(
            &json!({"id": "b3", "createdAt": 1, "updatedAt": 2}),
            &chapters,
            &figures,
        )
        .unwrap();
        let loaded = db.get_chapters("b1").unwrap();
        assert_eq!(
            loaded.iter().map(|c| c["id"].clone()).collect::<Vec<_>>(),
            vec![json!("c1"), json!("c2")]
        );
        assert_eq!(db.get_figures("b1").unwrap().len(), 1);
    }

    #[test]
    fn settings_positions_bookmarks_highlights_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        db.set_setting("appSettings", &json!({"theme": "rose-pine", "n": 2}))
            .unwrap();
        assert_eq!(
            db.get_setting("appSettings").unwrap().unwrap()["theme"],
            "rose-pine"
        );
        assert!(db.get_setting("missing").unwrap().is_none());

        let pos = json!({"id": "b1:reading", "documentId": "b1", "kind": "reading", "dirty": true, "percent": 55});
        db.put_position(&pos).unwrap();
        assert_eq!(
            db.get_position("b1:reading").unwrap().unwrap()["percent"],
            55
        );
        assert_eq!(db.list_positions().unwrap().len(), 1);
        let updated = json!({"id": "b1:reading", "documentId": "b1", "kind": "reading", "dirty": false, "percent": 60});
        db.put_position(&updated).unwrap();
        assert_eq!(
            db.get_position("b1:reading").unwrap().unwrap()["dirty"],
            false
        );

        db.put_bookmark(&json!({"id": "m1", "documentId": "b1", "createdAt": 1}))
            .unwrap();
        db.put_bookmark(&json!({"id": "m2", "documentId": "b1", "createdAt": 5}))
            .unwrap();
        let marks = db.list_bookmarks("b1").unwrap();
        assert_eq!(marks[0]["id"], "m2");
        db.delete_bookmark("m2").unwrap();
        assert_eq!(db.list_bookmarks("b1").unwrap().len(), 1);

        db.put_highlight(
            &json!({"id": "h1", "documentId": "b1", "createdAt": 1, "deletedAt": null}),
        )
        .unwrap();
        db.put_highlight(&json!({"id": "h2", "documentId": "b1", "createdAt": 2, "deletedAt": 9}))
            .unwrap();
        assert_eq!(db.list_highlights("b1").unwrap().len(), 1);
        assert_eq!(db.list_all_highlights().unwrap().len(), 2);
        assert_eq!(db.get_highlight("h2").unwrap().unwrap()["deletedAt"], 9);
        db.delete_highlight("h1").unwrap();
        assert!(db.get_highlight("h1").unwrap().is_none());
    }

    #[test]
    fn reading_queue_and_collections_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        db.put_document(&sample_book("b1")).unwrap();
        db.put_document(&sample_book("b2")).unwrap();
        db.put_collection(&json!({"id": "col1", "name": "Research", "createdAt": 1}))
            .unwrap();
        db.add_document_to_collection("col1", "b1").unwrap();
        db.add_document_to_collection("col1", "missing").unwrap();
        assert_eq!(db.list_collection_documents(Some("col1")).unwrap().len(), 1);
        db.replace_document_collections("b1", &["col1".into(), "missing".into()])
            .unwrap();
        assert_eq!(db.list_collection_documents(None).unwrap().len(), 1);
        db.replace_document_collections("b1", &[]).unwrap();
        assert!(db.list_collection_documents(None).unwrap().is_empty());
        db.add_document_to_collection("col1", "b1").unwrap();
        db.delete_collection("col1").unwrap();
        assert!(db.list_collections().unwrap().is_empty());
        assert!(db.list_collection_documents(None).unwrap().is_empty());

        db.save_reading_queue(&[
            json!({"documentId": "b1", "position": 9, "addedAt": 1}),
            json!({"documentId": "b2", "position": 4, "addedAt": 2}),
        ])
        .unwrap();
        let queue = db.list_reading_queue().unwrap();
        assert_eq!(queue[0]["documentId"], "b1");
        assert_eq!(queue[0]["position"], 0);
        assert_eq!(queue[1]["position"], 1);
    }

    #[test]
    fn cascade_delete_returns_snapshot_and_restore_revives() {
        let db = Db::open_in_memory().unwrap();
        db.put_document_details(
            &sample_book("b1"),
            &[json!({"id": "c1", "documentId": "b1", "orderIndex": 0})],
            &[json!({"id": "f1", "documentId": "b1", "orderIndex": 0})],
        )
        .unwrap();
        db.put_position(&json!({"id": "b1:reading", "documentId": "b1", "kind": "reading"}))
            .unwrap();
        db.put_bookmark(&json!({"id": "m1", "documentId": "b1", "createdAt": 1}))
            .unwrap();
        db.put_highlight(&json!({"id": "h1", "documentId": "b1", "createdAt": 1}))
            .unwrap();
        db.put_pdf_meta("b1", "book.pdf", 12, "abc").unwrap();

        let snapshot = db.delete_document_cascade("b1").unwrap().unwrap();
        assert_eq!(snapshot["chapters"].as_array().unwrap().len(), 1);
        assert!(db.get_document("b1").unwrap().is_none());
        assert!(db.get_chapters("b1").unwrap().is_empty());
        assert!(db.get_pdf_meta("b1").unwrap().is_none());
        assert!(db.delete_document_cascade("missing").unwrap().is_none());

        db.restore_document_snapshot(&snapshot).unwrap();
        let book = db.get_document("b1").unwrap().unwrap();
        assert!(book["deletedAt"].is_null());
        assert_eq!(book["dirty"], true);
        assert_eq!(db.get_chapters("b1").unwrap().len(), 1);
        assert_eq!(db.get_figures("b1").unwrap().len(), 1);
        assert_eq!(db.list_positions().unwrap().len(), 1);
        assert_eq!(db.list_bookmarks("b1").unwrap().len(), 1);
        assert_eq!(db.list_all_highlights().unwrap().len(), 1);
    }

    #[test]
    fn audio_cache_stores_blobs_and_prunes_orphans() {
        let db = Db::open_in_memory().unwrap();
        let input = |key: &str, book: &str, audio: &[u8]| AudioRowInput {
            cache_key: key.to_string(),
            document_id: book.to_string(),
            bytes: audio.len() as i64,
            data: json!({"cacheKey": key, "documentId": book, "bytes": audio.len()}),
            audio_base64: base64::engine::general_purpose::STANDARD.encode(audio),
        };
        db.put_audio(&input("k1", "b1", b"abc")).unwrap();
        db.put_audio(&input("k2", "b1", b"defg")).unwrap();
        db.put_audio(&input("k3", "b2", b"h")).unwrap();
        let row = db.get_audio("k1").unwrap().unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(row.audio_base64.as_bytes())
                .unwrap(),
            b"abc"
        );
        assert_eq!(
            db.audio_cache_usage().unwrap(),
            vec![
                AudioCacheUsage {
                    document_id: "b1".into(),
                    clip_count: 2,
                    bytes: 7
                },
                AudioCacheUsage {
                    document_id: "b2".into(),
                    clip_count: 1,
                    bytes: 1
                },
            ]
        );
        assert_eq!(db.prune_audio_cache(&["b1".into()]).unwrap(), 1);
        assert!(db.get_audio("k3").unwrap().is_none());
        assert_eq!(db.list_audio_for_document("b1").unwrap().len(), 2);
        assert_eq!(db.delete_audio_for_document("b1").unwrap(), 2);
        assert_eq!(db.prune_audio_cache(&[]).unwrap(), 0);
        db.put_audio(&input("k4", "b3", b"x")).unwrap();
        assert_eq!(db.prune_audio_cache(&[]).unwrap(), 1);
        db.put_audio(&input("k5", "b4", b"x")).unwrap();
        db.clear_audio_cache().unwrap();
        assert!(db.get_audio("k5").unwrap().is_none());
    }

    #[test]
    fn apply_ops_commits_many_writes_atomically() {
        let db = Db::open_in_memory().unwrap();
        db.apply_ops(&[
            StorageOp::Put {
                store: "documents".into(),
                value: sample_book("b1"),
            },
            StorageOp::Put {
                store: "positions".into(),
                value: json!({"id": "b1:reading", "documentId": "b1", "kind": "reading"}),
            },
            StorageOp::Put {
                store: "readingQueue".into(),
                value: json!({"documentId": "b1", "position": 0, "addedAt": 1}),
            },
            StorageOp::Clear {
                store: "readingQueue".into(),
            },
            StorageOp::Put {
                store: "readingQueue".into(),
                value: json!({"documentId": "b1", "position": 0, "addedAt": 2}),
            },
        ])
        .unwrap();
        assert_eq!(db.list_documents(false).unwrap().len(), 1);
        assert_eq!(db.list_positions().unwrap().len(), 1);
        assert_eq!(db.list_reading_queue().unwrap().len(), 1);

        let err = db.apply_ops(&[
            StorageOp::Put {
                store: "documents".into(),
                value: sample_book("b2"),
            },
            StorageOp::Put {
                store: "unknown".into(),
                value: json!({}),
            },
        ]);
        assert!(err.is_err());
        assert_eq!(
            db.list_documents(false).unwrap().len(),
            1,
            "failed batch must roll back"
        );

        db.apply_ops(&[StorageOp::Delete {
            store: "documents".into(),
            key: "b1".into(),
        }])
        .unwrap();
        assert!(db.get_document("b1").unwrap().is_none());
        assert_eq!(db.load_store_rows("positions").unwrap().len(), 1);
        assert!(db.load_store_rows("nope").is_err());
    }

    #[test]
    fn assessments_and_attempts_roundtrip_and_cascade() {
        let db = Db::open_in_memory().unwrap();
        db.put_document(&sample_book("b1")).unwrap();
        db.put_document(&sample_book("b2")).unwrap();
        let assessment = json!({
            "id": "study-1",
            "documentId": "b1",
            "contentHash": "hash-a",
            "scope": "chapter",
            "targetChapterId": "c1",
            "questions": [{"id": "q-1", "type": "true-false"}],
            "createdAt": 10
        });
        let attempt = json!({
            "id": "attempt-1",
            "assessmentId": "study-1",
            "documentId": "b1",
            "status": "in-progress",
            "answers": {},
            "createdAt": 11,
            "updatedAt": 12
        });
        db.put_assessment(&assessment).unwrap();
        db.put_assessment_attempt(&attempt).unwrap();
        assert_eq!(
            db.get_assessment("study-1").unwrap().unwrap()["targetChapterId"],
            "c1"
        );
        assert_eq!(db.list_assessments(Some("b1")).unwrap().len(), 1);
        assert_eq!(db.list_assessments(None).unwrap().len(), 1);
        assert_eq!(db.list_assessment_attempts("b1").unwrap().len(), 1);
        assert_eq!(db.list_attempts_for_assessment("study-1").unwrap().len(), 1);

        let mut submitted = attempt.clone();
        submitted["status"] = json!("submitted");
        submitted["updatedAt"] = json!(20);
        db.put_assessment_attempt(&submitted).unwrap();
        assert_eq!(
            db.get_assessment_attempt("attempt-1").unwrap().unwrap()["status"],
            "submitted"
        );

        db.apply_ops(&[
            StorageOp::Put {
                store: "assessments".into(),
                value: json!({"id": "study-2", "documentId": "b2", "createdAt": 30}),
            },
            StorageOp::Put {
                store: "assessmentAttempts".into(),
                value: json!({"id": "attempt-2", "assessmentId": "study-2", "documentId": "b2", "createdAt": 31, "updatedAt": 31}),
            },
        ])
        .unwrap();
        assert_eq!(db.load_store_rows("assessments").unwrap().len(), 2);
        assert_eq!(db.load_store_rows("assessmentAttempts").unwrap().len(), 2);
        let all_attempts = db.list_all_assessment_attempts().unwrap();
        assert_eq!(all_attempts.len(), 2);
        assert_eq!(all_attempts[0]["id"], "attempt-2");
        assert_eq!(all_attempts[1]["id"], "attempt-1");

        let snapshot = db.delete_document_cascade("b1").unwrap().unwrap();
        assert_eq!(snapshot["assessments"].as_array().unwrap().len(), 1);
        assert_eq!(snapshot["assessmentAttempts"].as_array().unwrap().len(), 1);
        assert!(db.get_assessment("study-1").unwrap().is_none());
        assert!(db.get_assessment_attempt("attempt-1").unwrap().is_none());
        assert!(db.get_assessment("study-2").unwrap().is_some());

        db.restore_document_snapshot(&snapshot).unwrap();
        assert!(db.get_assessment("study-1").unwrap().is_some());
        assert!(db.get_assessment_attempt("attempt-1").unwrap().is_some());

        db.delete_assessment("study-1").unwrap();
        assert!(db.get_assessment("study-1").unwrap().is_none());
        assert!(db.get_assessment_attempt("attempt-1").unwrap().is_none());

        db.apply_ops(&[StorageOp::Clear {
            store: "assessmentAttempts".into(),
        }])
        .unwrap();
        assert!(db.load_store_rows("assessmentAttempts").unwrap().is_empty());
        assert!(db
            .apply_ops(&[StorageOp::Delete {
                store: "assessments".into(),
                key: "study-2".into(),
            }])
            .is_ok());
        assert!(db.load_store_rows("assessments").unwrap().is_empty());
    }

    #[test]
    fn review_cards_and_events_roundtrip_and_cascade() {
        let db = Db::open_in_memory().unwrap();
        db.put_document(&sample_book("b1")).unwrap();
        db.put_document(&sample_book("b2")).unwrap();
        let card = |id: &str, book: &str, assessment: &str, due: i64| {
            json!({
                "id": id,
                "documentId": book,
                "assessmentId": assessment,
                "dueAt": due,
                "state": "review",
                "createdAt": 10
            })
        };
        db.put_review_card(&card("rc-1", "b1", "study-1", 200))
            .unwrap();
        db.put_review_card(&card("rc-2", "b1", "study-1", 100))
            .unwrap();
        db.put_review_card(&card("rc-3", "b2", "study-2", 50))
            .unwrap();
        db.put_review_card(&card("rc-4", "b1", "study-9", 400))
            .unwrap();
        assert_eq!(
            db.get_review_card("rc-1").unwrap().unwrap()["documentId"],
            "b1"
        );
        let all = db.list_review_cards(None, None).unwrap();
        assert_eq!(
            all.iter().map(|row| row["id"].clone()).collect::<Vec<_>>(),
            vec![json!("rc-3"), json!("rc-2"), json!("rc-1"), json!("rc-4")]
        );
        let book_only = db.list_review_cards(Some("b1"), None).unwrap();
        assert_eq!(book_only.len(), 3);
        let assessment_only = db.list_review_cards(None, Some("study-1")).unwrap();
        assert_eq!(assessment_only.len(), 2);
        let both = db.list_review_cards(Some("b1"), Some("study-1")).unwrap();
        assert_eq!(
            both.iter().map(|row| row["id"].clone()).collect::<Vec<_>>(),
            vec![json!("rc-2"), json!("rc-1")]
        );
        assert_eq!(
            db.due_review_cards(100)
                .unwrap()
                .iter()
                .map(|row| row["id"].clone())
                .collect::<Vec<_>>(),
            vec![json!("rc-3"), json!("rc-2")]
        );

        let event = |id: &str, card_id: &str, book: &str, created: i64| {
            json!({
                "id": id,
                "cardId": card_id,
                "documentId": book,
                "rating": "good",
                "createdAt": created
            })
        };
        db.put_review_event(&event("ev-1", "rc-1", "b1", 300))
            .unwrap();
        db.put_review_event(&event("ev-2", "rc-1", "b1", 200))
            .unwrap();
        db.put_review_event(&event("ev-3", "rc-3", "b2", 100))
            .unwrap();
        assert_eq!(db.list_review_events(None, None).unwrap().len(), 3);
        assert_eq!(db.list_review_events(Some("b1"), None).unwrap().len(), 2);
        assert_eq!(db.list_review_events(None, Some("rc-1")).unwrap().len(), 2);
        assert_eq!(
            db.list_review_events(Some("b1"), Some("rc-1"))
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            db.list_review_events(Some("b2"), Some("rc-1"))
                .unwrap()
                .len(),
            0
        );

        db.apply_ops(&[
            StorageOp::Put {
                store: "studyReviewCards".into(),
                value: card("rc-5", "b1", "study-2", 300),
            },
            StorageOp::Put {
                store: "studyReviewEvents".into(),
                value: event("ev-4", "rc-5", "b1", 400),
            },
        ])
        .unwrap();
        assert_eq!(db.load_store_rows("studyReviewCards").unwrap().len(), 5);
        assert_eq!(db.load_store_rows("studyReviewEvents").unwrap().len(), 4);

        let snapshot = db.delete_document_cascade("b1").unwrap().unwrap();
        assert_eq!(snapshot["reviewCards"].as_array().unwrap().len(), 4);
        assert_eq!(snapshot["reviewEvents"].as_array().unwrap().len(), 3);
        assert!(db.get_review_card("rc-1").unwrap().is_none());
        assert!(db.list_review_cards(Some("b1"), None).unwrap().is_empty());
        assert!(db.list_review_events(Some("b1"), None).unwrap().is_empty());
        assert!(db.get_review_card("rc-3").unwrap().is_some());

        db.restore_document_snapshot(&snapshot).unwrap();
        assert!(db.get_review_card("rc-1").unwrap().is_some());
        assert_eq!(db.list_review_events(Some("b1"), None).unwrap().len(), 3);

        db.delete_review_card("rc-1").unwrap();
        assert!(db.get_review_card("rc-1").unwrap().is_none());
        assert_eq!(
            db.list_review_events(None, Some("rc-1")).unwrap().len(),
            2,
            "deleting a card keeps its historical events"
        );

        db.apply_ops(&[StorageOp::Clear {
            store: "studyReviewEvents".into(),
        }])
        .unwrap();
        assert!(db.load_store_rows("studyReviewEvents").unwrap().is_empty());
        assert!(db
            .apply_ops(&[StorageOp::Delete {
                store: "studyReviewCards".into(),
                key: "rc-5".into(),
            }])
            .is_ok());
        assert_eq!(db.load_store_rows("studyReviewCards").unwrap().len(), 3);
    }

    #[test]
    fn notes_roundtrip_with_content_and_derived_chapters() {
        let db = Db::open_in_memory().unwrap();
        let note = json!({
            "id": "note-1",
            "format": "markdown",
            "title": "Research note",
            "author": "",
            "fileName": "research-note.md",
            "contentHash": "",
            "pageCount": 0,
            "coverDataUrl": null,
            "description": "",
            "tags": ["research", "ideas"],
            "collection": null,
            "createdAt": 1,
            "updatedAt": 2,
            "lastOpenedAt": null,
            "listenedAt": null,
            "sizeBytes": 20,
            "toc": [],
            "progressPercent": 0,
            "progressChapterTitle": null,
            "sample": false,
            "hasLocalPdf": false,
            "content": "# Research note\n\nBody with a quote.",
            "wordCount": 6,
            "sourceRefs": [{
                "documentId": "pdf-1",
                "chapterId": "c1",
                "paragraphId": "p1",
                "start": 0,
                "end": 5,
                "page": 2
            }]
        });
        let chapters = vec![json!({
            "id": "note-1-c0",
            "documentId": "note-1",
            "title": "Research note",
            "orderIndex": 0,
            "startPage": 0,
            "paragraphs": [{
                "id": "note-1-p0",
                "documentId": "note-1",
                "chapterId": "note-1-c0",
                "orderIndex": 0,
                "kind": "body",
                "text": "Body with a quote.",
                "sourcePage": 0
            }]
        })];
        db.put_document_details(&note, &chapters, &[]).unwrap();
        let stored = db.get_document("note-1").unwrap().unwrap();
        assert_eq!(stored["format"], "markdown");
        assert_eq!(stored["content"], "# Research note\n\nBody with a quote.");
        assert_eq!(stored["wordCount"], 6);
        assert_eq!(stored["sourceRefs"][0]["documentId"], "pdf-1");
        assert_eq!(db.list_documents(false).unwrap().len(), 1);
        let loaded_chapters = db.get_chapters("note-1").unwrap();
        assert_eq!(loaded_chapters.len(), 1);
        assert_eq!(loaded_chapters[0]["documentId"], "note-1");

        let snapshot = db.delete_document_cascade("note-1").unwrap().unwrap();
        assert_eq!(
            snapshot["document"]["content"],
            "# Research note\n\nBody with a quote."
        );
        assert!(db.get_document("note-1").unwrap().is_none());
        db.restore_document_snapshot(&snapshot).unwrap();
        assert_eq!(
            db.get_document("note-1").unwrap().unwrap()["content"],
            "# Research note\n\nBody with a quote."
        );
        assert_eq!(db.get_chapters("note-1").unwrap().len(), 1);
    }

    #[test]
    fn remove_all_clears_every_table() {
        let db = Db::open_in_memory().unwrap();
        db.put_document(&sample_book("b1")).unwrap();
        db.set_setting("k", &json!(1)).unwrap();
        db.put_pdf_meta("b1", "a.pdf", 1, "h").unwrap();
        db.put_assessment(&json!({"id": "study-1", "documentId": "b1", "createdAt": 1}))
            .unwrap();
        db.put_assessment_attempt(&json!({
            "id": "attempt-1",
            "assessmentId": "study-1",
            "documentId": "b1",
            "createdAt": 1,
            "updatedAt": 1
        }))
        .unwrap();
        db.put_review_card(&json!({
            "id": "rc-1",
            "documentId": "b1",
            "assessmentId": "study-1",
            "dueAt": 1
        }))
        .unwrap();
        db.put_review_event(&json!({
            "id": "ev-1",
            "cardId": "rc-1",
            "documentId": "b1",
            "createdAt": 1
        }))
        .unwrap();
        db.remove_all().unwrap();
        assert!(db.list_documents(true).unwrap().is_empty());
        assert!(db.get_setting("k").unwrap().is_none());
        assert!(db.get_pdf_meta("b1").unwrap().is_none());
        assert!(db.list_assessments(None).unwrap().is_empty());
        assert!(db.list_assessment_attempts("b1").unwrap().is_empty());
        assert!(db.list_review_cards(None, None).unwrap().is_empty());
        assert!(db.list_review_events(None, None).unwrap().is_empty());
    }

    fn search_doc(
        id: &str,
        title: &str,
        format: &str,
        tags: &[&str],
        collection: Option<&str>,
        content: Option<&str>,
    ) -> Value {
        json!({
            "id": id,
            "format": format,
            "title": title,
            "author": "Ada",
            "fileName": format!("{id}.{format}"),
            "contentHash": format!("hash-{id}"),
            "pageCount": 1,
            "coverDataUrl": null,
            "description": "",
            "tags": tags,
            "collection": collection,
            "createdAt": 10,
            "updatedAt": 20,
            "lastOpenedAt": null,
            "listenedAt": null,
            "sizeBytes": 10,
            "toc": [],
            "progressPercent": 0,
            "progressChapterTitle": null,
            "sample": false,
            "content": content,
            "dirty": true
        })
    }

    fn search_paragraph(
        document_id: &str,
        chapter_id: &str,
        id: &str,
        order_index: i64,
        text: &str,
    ) -> Value {
        json!({
            "id": id,
            "documentId": document_id,
            "chapterId": chapter_id,
            "orderIndex": order_index,
            "kind": "body",
            "text": text,
            "sourcePage": 1
        })
    }

    fn search_chapter(
        document_id: &str,
        id: &str,
        title: &str,
        order_index: i64,
        paragraphs: Vec<Value>,
    ) -> Value {
        json!({
            "id": id,
            "documentId": document_id,
            "title": title,
            "orderIndex": order_index,
            "startPage": 1,
            "paragraphs": paragraphs
        })
    }

    fn seed_search_library(db: &Db) {
        db.put_document_details(
            &search_doc(
                "pdf-1",
                "Café Field Guide",
                "pdf",
                &["research", "ideas"],
                Some("Reading Room"),
                None,
            ),
            &[search_chapter(
                "pdf-1",
                "c1",
                "First Chapter",
                0,
                vec![
                    search_paragraph(
                        "pdf-1",
                        "c1",
                        "p1",
                        0,
                        "A quiet reading room with a café menu and café notes.",
                    ),
                    search_paragraph(
                        "pdf-1",
                        "c1",
                        "p2",
                        1,
                        "Cafeteria words and naive résumé examples.",
                    ),
                    json!({
                        "id": "p-placeholder",
                        "documentId": "pdf-1",
                        "chapterId": "c1",
                        "orderIndex": 2,
                        "kind": "pagePlaceholder",
                        "text": "Page placeholder café",
                        "sourcePage": 2
                    }),
                ],
            )],
            &[],
        )
        .unwrap();
        db.put_document_details(
            &search_doc(
                "note-1",
                "Research notes",
                "markdown",
                &["ideas"],
                Some("Reading Room"),
                Some("# Research notes\n\nA café note with reading room plans.\n\n## Details\n\nCafeteria and resume notes."),
            ),
            &[],
            &[],
        )
        .unwrap();
        db.put_document_details(
            &search_doc("pdf-2", "Other Book", "pdf", &["history"], None, None),
            &[search_chapter(
                "pdf-2",
                "c2",
                "Unrelated",
                0,
                vec![search_paragraph(
                    "pdf-2",
                    "c2",
                    "p9",
                    0,
                    "Nothing matches here at all.",
                )],
            )],
            &[],
        )
        .unwrap();
    }

    fn search(db: &Db, query: &str) -> crate::library_search::SearchResponse {
        db.search_library(query, None, None).unwrap()
    }

    #[test]
    fn search_indexes_pdf_and_markdown_with_semantics_filters_snippets_and_links() {
        let db = Db::open_in_memory().unwrap();
        seed_search_library(&db);

        let status = db.search_index_status().unwrap();
        assert_eq!(status.state, "ready");
        assert_eq!(status.total_documents, 3);
        assert_eq!(status.indexed_documents, 3);

        let cafe = search(&db, "CAFE");
        assert!(!cafe.idle);
        assert_eq!(cafe.groups.notes.len(), 1);
        assert_eq!(cafe.groups.notes[0].document_id, "note-1");
        assert_eq!(cafe.groups.notes[0].href, "/note/note-1");
        assert!(cafe.groups.notes[0].snippet.to_lowercase().contains("caf"));
        assert!(!cafe.groups.notes[0].snippet.contains('<'));
        assert!(cafe.groups.passages.len() >= 2);
        let first_passage = &cafe.groups.passages[0];
        assert_eq!(first_passage.document_id, "pdf-1");
        assert!(first_passage
            .href
            .starts_with("/reader/pdf-1?chapter=c1&paragraph="));
        let passage = cafe
            .groups
            .passages
            .iter()
            .find(|item| item.paragraph_id.as_deref() == Some("p1"))
            .unwrap();
        assert!(passage.snippet.contains("café"));
        assert!(!passage.matches.is_empty());
        let units: Vec<u16> = passage.snippet.encode_utf16().collect();
        let marked: String = passage
            .matches
            .iter()
            .map(|range| String::from_utf16_lossy(&units[range.start..range.end]))
            .collect::<Vec<_>>()
            .join("|");
        assert!(marked.to_lowercase().contains("café") || marked.to_lowercase().contains("cafe"));
        assert!(passage.href.contains("start=") && passage.href.contains("end="));
        // Ranking favors the passage with more matching occurrences.
        let p1_index = cafe
            .groups
            .passages
            .iter()
            .position(|item| item.paragraph_id.as_deref() == Some("p1"))
            .unwrap();
        let p2_index = cafe
            .groups
            .passages
            .iter()
            .position(|item| item.paragraph_id.as_deref() == Some("p2"))
            .unwrap();
        assert!(p1_index < p2_index);
        assert!(cafe.groups.passages[p1_index].score > cafe.groups.passages[p2_index].score);
        // Placeholders are never indexed.
        assert!(cafe
            .items
            .iter()
            .all(|item| item.paragraph_id.as_deref() != Some("p-placeholder")));

        // Diacritics and prefix matching.
        let resume = search(&db, "resume");
        assert!(resume.items.iter().any(|item| item.document_id == "pdf-1"));
        let prefix = search(&db, "caf");
        assert!(prefix.items.iter().any(|item| item.document_id == "pdf-1"));
        assert!(prefix.items.iter().any(|item| item.document_id == "note-1"));

        // Phrase matching.
        let phrase = search(&db, "\"reading room\"");
        assert!(phrase.items.iter().any(|item| item.document_id == "note-1"));
        assert!(phrase.items.iter().any(|item| item.document_id == "pdf-1"));
        let non_phrase = search(&db, "\"room reading\"");
        assert!(non_phrase.items.is_empty());

        // AND semantics.
        let both = search(&db, "cafe reading");
        assert!(both
            .groups
            .notes
            .iter()
            .any(|item| item.document_id == "note-1"));
        assert!(both
            .groups
            .passages
            .iter()
            .any(|item| item.document_id == "pdf-1" && item.paragraph_id.as_deref() == Some("p1")));
        let missing = search(&db, "cafe quantum");
        assert!(missing.items.is_empty());

        // Special characters and operators never error or act as operators.
        for query in [
            "AND",
            "OR",
            "NOT",
            "NEAR",
            "*",
            "-",
            "(",
            "\"",
            "cafe*",
            "-cafe",
            "(cafe)",
            "AND OR NOT NEAR * - \"",
            "cafe AND quantum",
        ] {
            let result = db.search_library(query, None, None).unwrap();
            assert!(!result.idle);
        }
        assert!(search(&db, "cafe AND quantum").items.is_empty());
        assert!(search(&db, "-cafe")
            .items
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "\"cafe")
            .items
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "***").items.is_empty());

        // Filters: token syntax and explicit values.
        let notes_only = search(&db, "format:markdown");
        assert!(notes_only.groups.notes.len() == 1);
        assert!(notes_only.groups.passages.is_empty());
        let pdf_only = search(&db, "cafe format:pdf");
        assert_eq!(pdf_only.groups.notes.len(), 0);
        assert!(pdf_only
            .groups
            .passages
            .iter()
            .all(|item| item.format == "pdf"));
        let tag_only = search(&db, "tag:history");
        assert_eq!(tag_only.groups.documents.len(), 1);
        assert_eq!(tag_only.groups.documents[0].document_id, "pdf-2");
        let collection_only = search(&db, "collection:\"Reading Room\"");
        assert_eq!(collection_only.items.len(), 2);
        let explicit = db
            .search_library(
                "cafe",
                Some(&goosh_core::search::LibrarySearchFilters {
                    format: vec!["markdown".into()],
                    tag: vec!["ideas".into()],
                    collection: vec![],
                }),
                None,
            )
            .unwrap();
        assert_eq!(explicit.groups.notes.len(), 1);
        assert!(explicit.groups.passages.is_empty());

        // Empty query is idle; limit truncates; large limits are safe.
        assert!(search(&db, "   ").idle);
        let limited = db.search_library("cafe", None, Some(1)).unwrap();
        assert_eq!(limited.total, 1);
        assert!(limited.truncated);
        assert!(!db
            .search_library("cafe", None, Some(100_000))
            .unwrap()
            .items
            .is_empty());
        assert!(search(&db, "zzz-no-such-term").items.is_empty());
    }

    #[test]
    fn search_index_stays_in_sync_on_edits_deletes_restores_collections_and_ops() {
        let db = Db::open_in_memory().unwrap();
        seed_search_library(&db);

        // Edit a PDF chapter: old text disappears, new text appears, no duplicates.
        db.put_document_details(
            &search_doc("pdf-2", "Other Book", "pdf", &["history"], None, None),
            &[search_chapter(
                "pdf-2",
                "c2",
                "Unrelated",
                0,
                vec![search_paragraph(
                    "pdf-2",
                    "c2",
                    "p9",
                    0,
                    "A fresh café chapter text.",
                )],
            )],
            &[],
        )
        .unwrap();
        let updated = search(&db, "fresh cafe");
        assert_eq!(updated.groups.passages.len(), 1);
        assert_eq!(updated.groups.passages[0].document_id, "pdf-2");
        let old = search(&db, "nothing matches");
        assert!(old.items.is_empty());

        // Note content edit replaces indexed content.
        db.put_document(&search_doc(
            "note-1",
            "Research notes",
            "markdown",
            &["ideas"],
            Some("Reading Room"),
            Some("# Research notes\n\nOnly brand new words here."),
        ))
        .unwrap();
        assert!(search(&db, "cafeteria")
            .items
            .iter()
            .all(|item| item.document_id != "note-1"));
        assert!(search(&db, "brand new words")
            .items
            .iter()
            .any(|item| item.document_id == "note-1"));

        // Metadata title/tag edit reindexes.
        db.put_document(&search_doc(
            "pdf-1",
            "Renamed Café Atlas",
            "pdf",
            &["renamed"],
            None,
            None,
        ))
        .unwrap();
        assert!(search(&db, "atlas")
            .groups
            .documents
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "tag:renamed")
            .items
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "tag:research")
            .items
            .iter()
            .all(|item| item.document_id != "pdf-1"));

        // Collection membership changes affect collection filters.
        db.put_collection(&json!({"id": "col-2", "name": "Research Shelf", "createdAt": 1}))
            .unwrap();
        db.add_document_to_collection("col-2", "pdf-2").unwrap();
        assert!(search(&db, "collection:\"Research Shelf\"")
            .items
            .iter()
            .any(|item| item.document_id == "pdf-2"));
        db.remove_document_from_collection("col-2", "pdf-2")
            .unwrap();
        assert!(search(&db, "collection:\"Research Shelf\"")
            .items
            .iter()
            .all(|item| item.document_id != "pdf-2"));
        db.replace_document_collections("pdf-1", &["col-2".to_string()])
            .unwrap();
        assert!(search(&db, "collection:\"Reading Room\"")
            .items
            .iter()
            .all(|item| item.document_id != "pdf-1"));
        db.put_collection(&json!({"id": "col-2", "name": "Renamed Shelf", "createdAt": 1}))
            .unwrap();
        assert!(search(&db, "collection:\"Renamed Shelf\"")
            .items
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "collection:\"Research Shelf\"")
            .items
            .iter()
            .all(|item| item.document_id != "pdf-1"));

        // Delete cascade removes searchable rows; restore re-indexes.
        let snapshot = db.delete_document_cascade("pdf-1").unwrap().unwrap();
        assert!(search(&db, "quiet reading room")
            .items
            .iter()
            .all(|item| item.document_id != "pdf-1"));
        assert!(search(&db, "atlas").items.is_empty());
        db.restore_document_snapshot(&snapshot).unwrap();
        assert!(search(&db, "atlas")
            .groups
            .documents
            .iter()
            .any(|item| item.document_id == "pdf-1"));
        assert!(search(&db, "quiet reading room")
            .groups
            .passages
            .iter()
            .any(|item| item.document_id == "pdf-1"));

        // apply_ops (backup/migration path) updates affected documents.
        let backup_note = search_doc(
            "note-3",
            "Backup Note",
            "markdown",
            &["backup"],
            None,
            Some("# Backup Note\n\nRestored synchronised phrase: quokka."),
        );
        db.apply_ops(&[
            StorageOp::Put {
                store: "documents".into(),
                value: backup_note,
            },
            StorageOp::Put {
                store: "documents".into(),
                value: search_doc(
                    "note-1",
                    "Research notes",
                    "markdown",
                    &["ideas"],
                    Some("Reading Room"),
                    Some("# Research notes\n\nReplaced by backup words: wombat."),
                ),
            },
        ])
        .unwrap();
        assert!(search(&db, "quokka")
            .groups
            .notes
            .iter()
            .any(|item| item.document_id == "note-3"));
        assert!(search(&db, "wombat")
            .groups
            .notes
            .iter()
            .any(|item| item.document_id == "note-1"));
        db.apply_ops(&[StorageOp::Delete {
            store: "documents".into(),
            key: "note-3".into(),
        }])
        .unwrap();
        assert!(search(&db, "quokka").items.is_empty());

        // Explicit command paths remain idempotent.
        db.search_index_document("pdf-2").unwrap();
        let count_before = search(&db, "fresh cafe").total;
        db.search_index_document("pdf-2").unwrap();
        assert_eq!(search(&db, "fresh cafe").total, count_before);
        db.search_remove_document("pdf-2").unwrap();
        assert!(search(&db, "fresh cafe").items.is_empty());
        db.search_rebuild_index().unwrap();
        assert_eq!(search(&db, "fresh cafe").total, count_before);
    }

    #[test]
    fn search_version_mismatch_rebuilds_index() {
        let db = Db::open_in_memory().unwrap();
        seed_search_library(&db);
        db.conn
            .execute(
                "UPDATE search_index_meta SET value = '999' WHERE key = 'version'",
                [],
            )
            .unwrap();
        db.conn.execute("DELETE FROM search_documents", []).unwrap();
        db.conn.execute("DELETE FROM search_index", []).unwrap();
        let indexed_count: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM search_index", [], |row| row.get(0))
            .unwrap();
        assert_eq!(indexed_count, 0);
        // The status/search path detects the stale version and rebuilds.
        let status = db.search_index_status().unwrap();
        assert_eq!(status.version, crate::library_search::SEARCH_INDEX_VERSION);
        assert_eq!(status.indexed_documents, 3);
        assert!(!search(&db, "cafe").items.is_empty());
    }

    #[test]
    fn search_migration_populates_existing_v4_rows() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
        )
        .unwrap();
        for (version, sql) in SCHEMA_MIGRATIONS.iter().take(4) {
            conn.execute_batch(sql).unwrap();
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, 1)",
                params![version],
            )
            .unwrap();
        }
        let document = search_doc(
            "legacy-1",
            "Legacy Volume",
            "pdf",
            &["old"],
            Some("Shelf"),
            None,
        );
        conn.execute(
            "INSERT INTO documents (id, created_at, updated_at, deleted_at, content_hash, dirty, data)
             VALUES ('legacy-1', 10, 20, NULL, 'hash', 1, ?1)",
            params![encode(&document).unwrap()],
        )
        .unwrap();
        let chapter = search_chapter(
            "legacy-1",
            "legacy-c1",
            "Legacy Chapter",
            0,
            vec![search_paragraph(
                "legacy-1",
                "legacy-c1",
                "legacy-p1",
                0,
                "Legacy café text migrated into FTS.",
            )],
        );
        conn.execute(
            "INSERT INTO chapters (id, document_id, order_index, data) VALUES ('legacy-c1', 'legacy-1', 0, ?1)",
            params![encode(&chapter).unwrap()],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        let db = Db { conn };
        assert_eq!(db.schema_version().unwrap(), 7);
        let result = search(&db, "cafe migrated");
        assert_eq!(result.groups.passages.len(), 1);
        assert_eq!(result.groups.passages[0].document_id, "legacy-1");
        assert_eq!(search(&db, "collection:Shelf").total, 1);
    }

    #[test]
    fn search_benchmark_1000_documents_warm_queries_under_100ms() {
        let db = Db::open_in_memory().unwrap();
        let filler = "The reading room stays quiet while research notes accumulate across chapters and pages.";
        for index in 0..1000 {
            let doc_id = format!("doc-{index}");
            let title = format!("Knowledge Volume {index}");
            let chapters: Vec<Value> = (0..2)
                .map(|chapter_index| {
                    let chapter_id = format!("{doc_id}-c{chapter_index}");
                    let paragraphs: Vec<Value> = (0..4)
                        .map(|paragraph_index| {
                            let text = if index % 50 == 0 && paragraph_index == 0 {
                                format!(
                                    "Unique benchmark term {index} café résumé reading room note {filler}"
                                )
                            } else {
                                format!(
                                    "Paragraph {paragraph_index} of volume {index}: {filler} extra token{index}p{paragraph_index}"
                                )
                            };
                            search_paragraph(
                                &doc_id,
                                &chapter_id,
                                &format!("{doc_id}-p{chapter_index}-{paragraph_index}"),
                                paragraph_index as i64,
                                &text,
                            )
                        })
                        .collect();
                    search_chapter(
                        &doc_id,
                        &chapter_id,
                        &format!("Chapter {chapter_index}"),
                        chapter_index as i64,
                        paragraphs,
                    )
                })
                .collect();
            db.put_document_details(
                &search_doc(&doc_id, &title, "pdf", &["benchmark"], None, None),
                &chapters,
                &[],
            )
            .unwrap();
        }
        // Warm the connection/cache.
        let warm = search(&db, "reading room");
        assert!(!warm.items.is_empty());
        let queries = [
            "reading room",
            "\"reading room\"",
            "cafe resume",
            "unique benchmark term 500",
            "knowledge volume 42",
            "reading AND room",
            "caf*",
        ];
        let started = std::time::Instant::now();
        let runs = 20usize;
        for index in 0..runs {
            let query = queries[index % queries.len()];
            let result = db.search_library(query, None, Some(50)).unwrap();
            assert!(!result.items.is_empty(), "no results for {query}");
        }
        let average_ms = started.elapsed().as_secs_f64() * 1000.0 / runs as f64;
        eprintln!("desktop FTS5 warm search average: {average_ms:.2} ms");
        assert!(
            average_ms < 100.0,
            "warm search exceeded 100 ms target: {average_ms:.2} ms"
        );
    }

    fn sample_retrieval_meta(model: &str, dim: i64) -> Value {
        json!({
            "version": 1,
            "chunkerVersion": 1,
            "modelId": model,
            "modelDim": dim,
            "modelVersion": "v1",
            "builtAt": 10,
            "updatedAt": 20,
            "counts": { "documents": 2, "chunks": 2, "embeddedChunks": 1 },
            "docSignatures": { "doc-a": "sig-a", "doc-b": "sig-b" }
        })
    }

    fn sample_retrieval_chunk(document_id: &str, id: &str, order_index: i64, hash: &str) -> Value {
        json!({
            "id": id,
            "documentId": document_id,
            "chapterId": "c1",
            "chapterTitle": "Chapter 1",
            "paragraphId": "p1",
            "paragraphIds": ["p1"],
            "orderIndex": order_index,
            "pageStart": 1,
            "pageEnd": 1,
            "startOffset": 0,
            "endOffset": 12,
            "text": "Sample text.",
            "contentHash": hash,
            "tokenCount": 3,
            "charCount": 12,
            "chunkerVersion": 1
        })
    }

    fn sample_retrieval_vector(
        chunk_id: &str,
        document_id: &str,
        hash: &str,
        values: &[u8],
    ) -> Value {
        json!({
            "chunkId": chunk_id,
            "documentId": document_id,
            "contentHash": hash,
            "modelId": "Xenova/all-MiniLM-L6-v2",
            "modelVersion": "minilm-l6-v2-q8-384",
            "dim": values.len(),
            "scale": 0.0078,
            "vector": base64::engine::general_purpose::STANDARD.encode(values)
        })
    }

    #[test]
    fn retrieval_index_migrates_apply_load_replace_and_clear() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), 7);
        assert!(db.load_retrieval_index().unwrap().is_none());
        let meta = sample_retrieval_meta("Xenova/all-MiniLM-L6-v2", 4);
        let chunk_a = sample_retrieval_chunk("doc-a", "chunk-a1", 0, "ha1");
        db.apply_retrieval_document("doc-a", &json!({ "chunks": [chunk_a], "meta": meta }))
            .unwrap();
        // Metadata-only update keeps chunks and vectors untouched.
        db.apply_retrieval_document("doc-a", &json!({ "meta": meta }))
            .unwrap();
        let loaded = db.load_retrieval_index().unwrap().unwrap();
        assert_eq!(loaded["chunks"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["vectors"].as_array().unwrap().len(), 0);

        let vector_a = sample_retrieval_vector("chunk-a1", "doc-a", "ha1", &[1, 2, 3, 4]);
        db.apply_retrieval_document(
            "doc-a",
            &json!({ "upsertVectors": [vector_a], "meta": meta }),
        )
        .unwrap();
        let loaded = db.load_retrieval_index().unwrap().unwrap();
        assert_eq!(loaded["vectors"][0]["chunkId"], "chunk-a1");
        assert_eq!(
            loaded["vectors"][0]["vector"],
            base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3, 4])
        );

        // Edit: replace chunk with a new hash and drop the stale vector.
        let chunk_a2 = sample_retrieval_chunk("doc-a", "chunk-a1", 0, "ha2");
        db.apply_retrieval_document(
            "doc-a",
            &json!({ "chunks": [chunk_a2], "deleteVectorIds": ["chunk-a1"], "meta": meta }),
        )
        .unwrap();
        let loaded = db.load_retrieval_index().unwrap().unwrap();
        assert_eq!(loaded["chunks"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["vectors"].as_array().unwrap().len(), 0);
        assert_eq!(loaded["chunks"][0]["contentHash"], "ha2");

        // Invalid payload fails before touching existing rows.
        let mut invalid = sample_retrieval_vector("bad", "doc-a", "ha2", &[1, 2, 3, 4]);
        invalid["dim"] = json!(3);
        assert!(db
            .replace_retrieval_index(&json!({
                "meta": meta,
                "chunks": [chunk_a2],
                "vectors": [invalid]
            }))
            .is_err());
        assert_eq!(
            db.load_retrieval_index().unwrap().unwrap()["chunks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(db
            .apply_retrieval_document(
                "doc-a",
                &json!({ "chunks": [sample_retrieval_chunk("doc-b", "wrong", 0, "hx")], "meta": meta })
            )
            .is_err());

        let chunk_b = sample_retrieval_chunk("doc-b", "chunk-b1", 0, "hb1");
        let vector_b = sample_retrieval_vector("chunk-b1", "doc-b", "hb1", &[5, 6, 7, 8]);
        db.replace_retrieval_index(&json!({
            "meta": meta,
            "chunks": [chunk_a2, chunk_b],
            "vectors": [vector_b]
        }))
        .unwrap();
        let loaded = db.load_retrieval_index().unwrap().unwrap();
        assert_eq!(loaded["chunks"].as_array().unwrap().len(), 2);
        assert_eq!(loaded["vectors"].as_array().unwrap().len(), 1);

        db.remove_retrieval_document("doc-b", &meta).unwrap();
        let loaded = db.load_retrieval_index().unwrap().unwrap();
        assert_eq!(loaded["chunks"].as_array().unwrap().len(), 1);
        assert_eq!(loaded["vectors"].as_array().unwrap().len(), 0);

        db.clear_retrieval_index().unwrap();
        assert!(db.load_retrieval_index().unwrap().is_none());
    }

    #[test]
    fn v6_database_migrates_to_v7_preserving_rows_and_remove_all_clears_retrieval() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
        )
        .unwrap();
        for (version, sql) in SCHEMA_MIGRATIONS.iter().take(6) {
            conn.execute_batch(sql).unwrap();
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, 1)",
                params![version],
            )
            .unwrap();
        }
        let document = search_doc("legacy-doc", "Legacy Doc", "pdf", &[], None, None);
        conn.execute(
            "INSERT INTO documents (id, created_at, updated_at, deleted_at, content_hash, dirty, data)
             VALUES ('legacy-doc', 1, 2, NULL, 'h', 0, ?1)",
            params![encode(&document).unwrap()],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        let db = Db { conn };
        assert_eq!(db.schema_version().unwrap(), 7);
        assert_eq!(
            db.get_document("legacy-doc").unwrap().unwrap()["title"],
            "Legacy Doc"
        );
        let meta = sample_retrieval_meta("m", 4);
        db.apply_retrieval_document(
            "legacy-doc",
            &json!({
                "chunks": [sample_retrieval_chunk("legacy-doc", "legacy-chunk", 0, "hc")],
                "meta": meta
            }),
        )
        .unwrap();
        assert!(db.load_retrieval_index().unwrap().is_some());
        db.remove_all().unwrap();
        assert!(db.load_retrieval_index().unwrap().is_none());
    }

    /// Manual scale benchmark for the desktop SQLite FTS5 index. Ignored by
    /// default so `cargo test --workspace` stays fast. Run with:
    /// `cargo test -p goosh-desktop --release benchmark_fts5_10k -- --ignored --nocapture`
    #[test]
    #[ignore = "manual 10k-document desktop FTS benchmark"]
    fn benchmark_fts5_10k() {
        use std::time::Instant;

        const DOCS: usize = 10_000;
        const NOTES: usize = 7_500;
        const TEXT_DOCS: usize = 1_900;
        const QUERY_COUNT: usize = 40;

        let topics = [
            "aurora",
            "nebula",
            "harbor",
            "almanac",
            "lantern",
            "meadow",
            "quartz",
            "rivulet",
            "tundra",
            "willow",
            "zephyr",
            "cipher",
            "fjord",
            "glyph",
            "atlas",
            "ember",
            "ochre",
            "saffron",
            "meridian",
            "trilobite",
        ];
        let words = [
            "reading",
            "room",
            "knowledge",
            "graph",
            "passage",
            "evidence",
            "retrieval",
            "library",
            "chapter",
            "protocol",
            "notebook",
            "margin",
        ];
        let tags_pool = [
            "research",
            "reading",
            "project",
            "archive",
            "idea",
            "reference",
            "draft",
        ];
        let sentence = |i: usize, salt: usize| -> String {
            format!(
                "The {} {} studies {} in the quiet {} with deterministic evidence {}-{}.",
                topics[(i + salt) % topics.len()],
                words[(i * 3 + salt) % words.len()],
                topics[(i * 5 + salt * 2) % topics.len()],
                words[(i + salt) % words.len()],
                i,
                salt
            )
        };

        let db = Db::open_in_memory().unwrap();
        let seed_start = Instant::now();
        {
            let tx = db.conn.unchecked_transaction().unwrap();
            for i in 0..DOCS {
                let (id, format, title, content) = if i < NOTES {
                    let id = format!("note-{i:05}");
                    let title = format!("Field note {i}: {} protocols", topics[i % topics.len()]);
                    let content = format!(
                        "# {title}\n\n{}\n\n#{}\n\n## Connections\n\n{} See [[note-{:05}]] for the related {} thread.\n\n## Context\n\n{}\n",
                        sentence(i, 1),
                        tags_pool[i % tags_pool.len()],
                        sentence(i, 2),
                        (i + 37) % NOTES.max(1),
                        topics[(i + 3) % topics.len()],
                        sentence(i, 3)
                    );
                    (id, "markdown", title, Some(content))
                } else if i < NOTES + TEXT_DOCS {
                    let id = format!("text-{i:05}");
                    let title = format!("Imported {i}: {} chronicle", topics[i % topics.len()]);
                    let format = if i % 3 == 0 { "html" } else { "text" };
                    (id, format, title, None)
                } else {
                    let id = format!("pdf-{:05}", i - NOTES - TEXT_DOCS);
                    let title = format!(
                        "Archived volume {}: {}",
                        i - NOTES - TEXT_DOCS,
                        topics[i % topics.len()]
                    );
                    (id, "pdf", title, None)
                };
                let document = json!({
                    "id": id,
                    "format": format,
                    "title": title,
                    "author": if i % 4 == 0 { "Ada Reader" } else { "Grace Writer" },
                    "fileName": format!("{id}.bin"),
                    "contentHash": format!("hash-{id}"),
                    "pageCount": if format == "pdf" { 6 } else { 0 },
                    "coverDataUrl": null,
                    "description": format!("Synthetic {format} document about {}.", topics[i % topics.len()]),
                    "tags": [tags_pool[i % tags_pool.len()], tags_pool[(i + 3) % tags_pool.len()]],
                    "collection": null,
                    "createdAt": 1_700_000_000_000i64 + (i as i64) * 1000,
                    "updatedAt": 1_700_000_000_500i64 + (i as i64) * 1000,
                    "lastOpenedAt": null,
                    "listenedAt": null,
                    "sizeBytes": content.as_ref().map(|c| c.len()).unwrap_or(1024),
                    "toc": [],
                    "progressPercent": 0,
                    "progressChapterTitle": null,
                    "sample": false,
                    "hasLocalPdf": format == "pdf",
                    "content": content,
                });
                put_document_conn(&tx, &document).unwrap();
                if format != "markdown" {
                    for chapter_index in 0..2 {
                        let chapter_id = format!("{id}-c-{chapter_index}");
                        let mut paragraphs = Vec::new();
                        for paragraph_index in 0..if format == "pdf" { 3 } else { 2 } {
                            paragraphs.push(json!({
                                "id": format!("{id}-p-{chapter_index}-{paragraph_index}"),
                                "documentId": id,
                                "chapterId": chapter_id,
                                "orderIndex": chapter_index * 3 + paragraph_index,
                                "kind": if paragraph_index == 0 && chapter_index == 0 { "heading" } else { "body" },
                                "text": if paragraph_index == 0 && chapter_index == 0 {
                                    format!("{title} overview")
                                } else {
                                    format!("{} {}", sentence(i + chapter_index * 7, paragraph_index + 4), sentence(i + paragraph_index, chapter_index + 2))
                                },
                                "sourcePage": chapter_index + 1,
                            }));
                        }
                        let chapter = json!({
                            "id": chapter_id,
                            "documentId": id,
                            "title": format!("Chapter {}: {}", chapter_index + 1, topics[(i + chapter_index) % topics.len()]),
                            "orderIndex": chapter_index,
                            "startPage": chapter_index + 1,
                            "paragraphs": paragraphs,
                        });
                        put_chapter_conn(&tx, &chapter).unwrap();
                    }
                }
            }
            tx.commit().unwrap();
        }
        let seed_ms = seed_start.elapsed().as_secs_f64() * 1000.0;

        let rebuild_start = Instant::now();
        db.search_rebuild_index().unwrap();
        let rebuild_ms = rebuild_start.elapsed().as_secs_f64() * 1000.0;

        let mut query_samples = Vec::with_capacity(QUERY_COUNT);
        let mut total_hits = 0usize;
        for i in 0..QUERY_COUNT {
            let a = topics[i % topics.len()];
            let b = topics[(i * 3 + 5) % topics.len()];
            let query = if i % 5 == 0 {
                format!("tag:{} {a}", tags_pool[i % tags_pool.len()])
            } else if i % 7 == 0 {
                format!("format:markdown {a}")
            } else if i % 6 == 0 {
                format!("{a} {b}")
            } else {
                format!("{a} {b} {}", words[i % words.len()])
            };
            let start = Instant::now();
            let response = db.search_library(&query, None, Some(50)).unwrap();
            query_samples.push(start.elapsed().as_secs_f64() * 1000.0);
            total_hits += response.items.len();
        }
        query_samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let percentile = |q: f64| -> f64 {
            let index = ((query_samples.len() - 1) as f64 * q).floor() as usize;
            query_samples[index]
        };

        let updated_doc = {
            let raw: String = db
                .conn
                .query_row(
                    "SELECT data FROM documents WHERE id = 'note-00042'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let mut document: Value = serde_json::from_str(&raw).unwrap();
            let existing = document["content"].as_str().unwrap_or_default().to_string();
            document["content"] = Value::String(format!(
                "{existing}\n\n## Revision 0\n\n{}\n",
                sentence(142, 9)
            ));
            document["updatedAt"] = json!(1_800_000_000_000i64);
            document
        };
        let incremental_start = Instant::now();
        put_document_conn(&db.conn, &updated_doc).unwrap();
        db.search_index_document("note-00042").unwrap();
        let incremental_ms = incremental_start.elapsed().as_secs_f64() * 1000.0;

        let report = json!({
            "documents": DOCS,
            "notes": NOTES,
            "textOrHtml": TEXT_DOCS,
            "pdfLike": DOCS - NOTES - TEXT_DOCS,
            "seedMs": (seed_ms * 100.0).round() / 100.0,
            "ftsRebuildMs": (rebuild_ms * 100.0).round() / 100.0,
            "queryCount": QUERY_COUNT,
            "queryP50Ms": (percentile(0.5) * 100.0).round() / 100.0,
            "queryP95Ms": (percentile(0.95) * 100.0).round() / 100.0,
            "queryTotalHits": total_hits,
            "incrementalIndexMs": (incremental_ms * 100.0).round() / 100.0,
        });
        println!("GOOSH_DESKTOP_FTS_BENCHMARK {}", report);
    }
}
