//! Sync diff/merge rules matching Flutter's `SyncEngine` and
//! `BookRepository.applyRemote*` semantics:
//!
//! * push dirty rows first (including tombstones), then pull;
//! * local wins while a row is dirty: remote rows are skipped and counted as
//!   conflicts;
//! * remote tombstones purge clean local books and their dependent rows, while
//!   dirty local rows survive;
//! * remote reading positions clamp percent to 0..1;
//! * remote settings merge while preserving device-local reader keys.
//!
//! Dates are ISO-8601 strings (as exchanged with Supabase/JS).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const LOCAL_ONLY_READER_SETTING_KEYS: [&str; 10] = [
    "pageLayout",
    "orientation",
    "fixedToc",
    "pageNavButtons",
    "paragraphSpacing",
    "letterSpacing",
    "wordSpacing",
    "measureChars",
    "readingMode",
    "readingRuler",
];

// ---- Entities ------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalBook {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub page_count: i64,
    #[serde(default)]
    pub source_file_name: String,
    #[serde(default)]
    pub added_at: String,
    #[serde(default)]
    pub last_opened_at: Option<String>,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub dirty: bool,
    #[serde(default)]
    pub extraction_version: i64,
    #[serde(default)]
    pub local_pdf_path: Option<String>,
    #[serde(default)]
    pub cover_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBook {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub page_count: i64,
    #[serde(default)]
    pub source_file_name: String,
    #[serde(default)]
    pub added_at: String,
    #[serde(default)]
    pub last_opened_at: Option<String>,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalReadingPosition {
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub char_offset: i64,
    pub percent: f64,
    pub finished: bool,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub dirty: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteReadingPosition {
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub char_offset: i64,
    pub percent: f64,
    pub finished: bool,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalHighlight {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub start_offset: i64,
    pub end_offset: i64,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub dirty: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHighlight {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    pub start_offset: i64,
    pub end_offset: i64,
    #[serde(default)]
    pub color: String,
    pub created_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBookmark {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    #[serde(default)]
    pub char_offset: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub dirty: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBookmark {
    pub id: String,
    pub book_id: String,
    pub chapter_id: String,
    pub paragraph_id: String,
    #[serde(default)]
    pub char_offset: i64,
    pub created_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalSettings {
    #[serde(default)]
    pub reader_json: String,
    #[serde(default)]
    pub tts_json: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub dirty: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSettings {
    #[serde(default)]
    pub reader_json: String,
    #[serde(default)]
    pub tts_json: String,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncState {
    #[serde(default)]
    pub books: BTreeMap<String, LocalBook>,
    #[serde(default)]
    pub reading_positions: BTreeMap<String, LocalReadingPosition>,
    #[serde(default)]
    pub highlights: BTreeMap<String, LocalHighlight>,
    #[serde(default)]
    pub bookmarks: BTreeMap<String, LocalBookmark>,
    #[serde(default)]
    pub settings: LocalSettings,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncPull {
    #[serde(default)]
    pub books: Vec<RemoteBook>,
    #[serde(default)]
    pub reading_positions: Vec<RemoteReadingPosition>,
    #[serde(default)]
    pub highlights: Vec<RemoteHighlight>,
    #[serde(default)]
    pub bookmarks: Vec<RemoteBookmark>,
    #[serde(default)]
    pub settings: Option<RemoteSettings>,
}

// ---- Reader settings sync helpers ----------------------------------------

fn decode_reader_map(json_string: &str) -> Option<serde_json::Map<String, Value>> {
    if crate::util::js_trim(json_string).is_empty() {
        return None;
    }
    match serde_json::from_str::<Value>(json_string) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    }
}

/// Removes device-local reader keys before pushing. Returns the original
/// string untouched when it cannot be decoded or has no local-only keys.
pub fn strip_local_only_reader_settings(json_string: &str) -> String {
    let Some(mut decoded) = decode_reader_map(json_string) else {
        return json_string.to_string();
    };
    if !decoded
        .keys()
        .any(|key| LOCAL_ONLY_READER_SETTING_KEYS.contains(&key.as_str()))
    {
        return json_string.to_string();
    }
    decoded.retain(|key, _| !LOCAL_ONLY_READER_SETTING_KEYS.contains(&key.as_str()));
    serde_json::to_string(&Value::Object(decoded)).unwrap_or_else(|_| json_string.to_string())
}

/// Applies synced reader settings while keeping this device's local-only keys.
pub fn merge_local_reader_settings(remote_json: &str, local_json: &str) -> String {
    let Some(local) = decode_reader_map(local_json) else {
        return remote_json.to_string();
    };
    let mut local_only = serde_json::Map::new();
    for key in LOCAL_ONLY_READER_SETTING_KEYS {
        if let Some(value) = local.get(key) {
            local_only.insert(key.to_string(), value.clone());
        }
    }
    if local_only.is_empty() {
        return remote_json.to_string();
    }
    let Some(mut remote) = decode_reader_map(remote_json) else {
        return remote_json.to_string();
    };
    for (key, value) in local_only {
        remote.insert(key, value);
    }
    serde_json::to_string(&Value::Object(remote)).unwrap_or_else(|_| remote_json.to_string())
}

// ---- Apply remote rows ---------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "outcome")]
pub enum BookApplyOutcome {
    Applied {
        book: Box<LocalBook>,
    },
    SkippedDirty,
    Tombstoned {
        purged_local: bool,
        delete_cover: bool,
    },
}

/// Mirrors `BookRepository.applyRemoteBook`.
pub fn apply_remote_book(local: Option<&LocalBook>, remote: &RemoteBook) -> BookApplyOutcome {
    if let Some(local) = local {
        if local.dirty {
            return BookApplyOutcome::SkippedDirty;
        }
    }
    if remote.deleted_at.is_some() {
        return BookApplyOutcome::Tombstoned {
            purged_local: local.is_some(),
            delete_cover: true,
        };
    }
    match local {
        None => BookApplyOutcome::Applied {
            book: Box::new(LocalBook {
                id: remote.id.clone(),
                title: remote.title.clone(),
                author: remote.author.clone(),
                page_count: remote.page_count,
                source_file_name: remote.source_file_name.clone(),
                added_at: remote.added_at.clone(),
                last_opened_at: remote.last_opened_at.clone(),
                deleted_at: None,
                dirty: false,
                extraction_version: 0,
                local_pdf_path: None,
                cover_path: None,
            }),
        },
        Some(local) => BookApplyOutcome::Applied {
            book: Box::new(LocalBook {
                id: local.id.clone(),
                title: remote.title.clone(),
                author: remote.author.clone(),
                page_count: remote.page_count,
                source_file_name: remote.source_file_name.clone(),
                added_at: remote.added_at.clone(),
                last_opened_at: remote.last_opened_at.clone(),
                deleted_at: None,
                dirty: false,
                extraction_version: local.extraction_version,
                local_pdf_path: local.local_pdf_path.clone(),
                cover_path: local.cover_path.clone(),
            }),
        },
    }
}

fn apply_remote_reading_position(
    book: Option<&LocalBook>,
    local: Option<&LocalReadingPosition>,
    remote: &RemoteReadingPosition,
    now: &str,
) -> Option<LocalReadingPosition> {
    let book = book?;
    if book.deleted_at.is_some() {
        return None;
    }
    if local.is_some_and(|l| l.dirty) {
        return None;
    }
    Some(LocalReadingPosition {
        book_id: remote.book_id.clone(),
        chapter_id: remote.chapter_id.clone(),
        paragraph_id: remote.paragraph_id.clone(),
        char_offset: remote.char_offset,
        percent: remote.percent.clamp(0.0, 1.0),
        finished: remote.finished,
        updated_at: now.to_string(),
        dirty: false,
    })
}

fn apply_remote_highlight(
    book: Option<&LocalBook>,
    local: Option<&LocalHighlight>,
    remote: &RemoteHighlight,
) -> Option<LocalHighlight> {
    let book = book?;
    if book.deleted_at.is_some() {
        return None;
    }
    if local.is_some_and(|l| l.dirty) {
        return None;
    }
    Some(LocalHighlight {
        id: remote.id.clone(),
        book_id: remote.book_id.clone(),
        chapter_id: remote.chapter_id.clone(),
        paragraph_id: remote.paragraph_id.clone(),
        start_offset: remote.start_offset,
        end_offset: remote.end_offset,
        color: remote.color.clone(),
        created_at: remote.created_at.clone(),
        updated_at: remote
            .updated_at
            .clone()
            .unwrap_or_else(|| remote.created_at.clone()),
        deleted_at: remote.deleted_at.clone(),
        dirty: false,
    })
}

fn apply_remote_bookmark(
    book: Option<&LocalBook>,
    local: Option<&LocalBookmark>,
    remote: &RemoteBookmark,
) -> Option<LocalBookmark> {
    let book = book?;
    if book.deleted_at.is_some() {
        return None;
    }
    if local.is_some_and(|l| l.dirty) {
        return None;
    }
    Some(LocalBookmark {
        id: remote.id.clone(),
        book_id: remote.book_id.clone(),
        chapter_id: remote.chapter_id.clone(),
        paragraph_id: remote.paragraph_id.clone(),
        char_offset: remote.char_offset,
        created_at: remote.created_at.clone(),
        updated_at: remote
            .updated_at
            .clone()
            .unwrap_or_else(|| remote.created_at.clone()),
        deleted_at: remote.deleted_at.clone(),
        dirty: false,
    })
}

fn purge_local_book_contents(state: &mut LocalSyncState, book_id: &str) {
    state.books.remove(book_id);
    state.reading_positions.remove(book_id);
    state.highlights.retain(|_, h| h.book_id != book_id);
    state.bookmarks.retain(|_, b| b.book_id != book_id);
}

// ---- Push batch ----------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncPushBatch {
    #[serde(default)]
    pub cover_upload_book_ids: Vec<String>,
    #[serde(default)]
    pub books: Vec<RemoteBook>,
    #[serde(default)]
    pub tombstoned_book_ids: Vec<String>,
    #[serde(default)]
    pub reading_positions: Vec<RemoteReadingPosition>,
    #[serde(default)]
    pub highlights: Vec<RemoteHighlight>,
    #[serde(default)]
    pub bookmarks: Vec<RemoteBookmark>,
    #[serde(default)]
    pub settings: Option<RemoteSettings>,
}

/// Builds the deterministic push batch for all dirty rows.
pub fn build_push_batch(state: &LocalSyncState) -> SyncPushBatch {
    let mut batch = SyncPushBatch::default();
    for book in state.books.values() {
        if !book.dirty {
            continue;
        }
        if book.deleted_at.is_none()
            && book
                .cover_path
                .as_ref()
                .is_some_and(|path| !path.is_empty())
        {
            batch.cover_upload_book_ids.push(book.id.clone());
        }
        if book.deleted_at.is_some() {
            batch.tombstoned_book_ids.push(book.id.clone());
        }
        batch.books.push(RemoteBook {
            id: book.id.clone(),
            title: book.title.clone(),
            author: book.author.clone(),
            page_count: book.page_count,
            source_file_name: book.source_file_name.clone(),
            added_at: book.added_at.clone(),
            last_opened_at: book.last_opened_at.clone(),
            deleted_at: book.deleted_at.clone(),
            updated_at: None,
        });
    }
    for position in state.reading_positions.values() {
        if !position.dirty {
            continue;
        }
        batch.reading_positions.push(RemoteReadingPosition {
            book_id: position.book_id.clone(),
            chapter_id: position.chapter_id.clone(),
            paragraph_id: position.paragraph_id.clone(),
            char_offset: position.char_offset,
            percent: position.percent,
            finished: position.finished,
            updated_at: None,
        });
    }
    for highlight in state.highlights.values() {
        if !highlight.dirty {
            continue;
        }
        batch.highlights.push(RemoteHighlight {
            id: highlight.id.clone(),
            book_id: highlight.book_id.clone(),
            chapter_id: highlight.chapter_id.clone(),
            paragraph_id: highlight.paragraph_id.clone(),
            start_offset: highlight.start_offset,
            end_offset: highlight.end_offset,
            color: highlight.color.clone(),
            created_at: highlight.created_at.clone(),
            deleted_at: highlight.deleted_at.clone(),
            updated_at: None,
        });
    }
    for bookmark in state.bookmarks.values() {
        if !bookmark.dirty {
            continue;
        }
        batch.bookmarks.push(RemoteBookmark {
            id: bookmark.id.clone(),
            book_id: bookmark.book_id.clone(),
            chapter_id: bookmark.chapter_id.clone(),
            paragraph_id: bookmark.paragraph_id.clone(),
            char_offset: bookmark.char_offset,
            created_at: bookmark.created_at.clone(),
            deleted_at: bookmark.deleted_at.clone(),
            updated_at: None,
        });
    }
    if state.settings.dirty {
        batch.settings = Some(RemoteSettings {
            reader_json: strip_local_only_reader_settings(&state.settings.reader_json),
            tts_json: state.settings.tts_json.clone(),
            updated_at: None,
        });
    }
    batch
}

/// Clears dirty flags only for rows included in the successfully pushed batch.
pub fn clear_pushed_dirty(state: &mut LocalSyncState, batch: &SyncPushBatch) {
    for book in &batch.books {
        if let Some(local) = state.books.get_mut(&book.id) {
            local.dirty = false;
        }
    }
    for position in &batch.reading_positions {
        if let Some(local) = state.reading_positions.get_mut(&position.book_id) {
            local.dirty = false;
        }
    }
    for highlight in &batch.highlights {
        if let Some(local) = state.highlights.get_mut(&highlight.id) {
            local.dirty = false;
        }
    }
    for bookmark in &batch.bookmarks {
        if let Some(local) = state.bookmarks.get_mut(&bookmark.id) {
            local.dirty = false;
        }
    }
    if batch.settings.is_some() {
        state.settings.dirty = false;
    }
}

/// Push counts mirroring `SyncResult`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub outcome: SyncOutcome,
    pub pushed_books: usize,
    pub pushed_reading_positions: usize,
    pub pushed_highlights: usize,
    pub pushed_bookmarks: usize,
    pub pushed_settings: usize,
    pub pulled_books: usize,
    pub pulled_reading_positions: usize,
    pub pulled_highlights: usize,
    pub pulled_bookmarks: usize,
    pub pulled_settings: usize,
    pub downloaded_covers: usize,
    pub conflicts: usize,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum SyncOutcome {
    #[default]
    Synced,
    NotSignedIn,
}

/// Applies a remote pull to local state using the sync engine's order and
/// conflict rules.
pub fn apply_sync_pull(
    state: &mut LocalSyncState,
    remote: &RemoteSyncPull,
    now: &str,
) -> SyncResult {
    let mut result = SyncResult {
        outcome: SyncOutcome::Synced,
        ..Default::default()
    };
    let mut tombstoned_books: HashSet<String> = HashSet::new();

    for remote_book in &remote.books {
        if remote_book.deleted_at.is_some() {
            tombstoned_books.insert(remote_book.id.clone());
        }
        let local = state.books.get(&remote_book.id);
        match apply_remote_book(local, remote_book) {
            BookApplyOutcome::SkippedDirty => {
                result.conflicts += 1;
            }
            BookApplyOutcome::Tombstoned {
                purged_local,
                delete_cover: _,
            } => {
                if purged_local {
                    purge_local_book_contents(state, &remote_book.id);
                }
            }
            BookApplyOutcome::Applied { book } => {
                if remote_book.deleted_at.is_none() {
                    result.pulled_books += 1;
                }
                let book = *book;
                state.books.insert(book.id.clone(), book);
            }
        }
    }

    for row in &remote.reading_positions {
        if tombstoned_books.contains(&row.book_id) {
            continue;
        }
        let local = state.reading_positions.get(&row.book_id);
        if local.is_some_and(|l| l.dirty) {
            result.conflicts += 1;
        }
        let applied = apply_remote_reading_position(state.books.get(&row.book_id), local, row, now);
        if let Some(updated) = applied {
            state
                .reading_positions
                .insert(updated.book_id.clone(), updated);
            result.pulled_reading_positions += 1;
        }
    }

    for row in &remote.highlights {
        if tombstoned_books.contains(&row.book_id) {
            continue;
        }
        let local = state.highlights.get(&row.id);
        if local.is_some_and(|l| l.dirty) {
            result.conflicts += 1;
        }
        let applied = apply_remote_highlight(state.books.get(&row.book_id), local, row);
        if let Some(updated) = applied {
            state.highlights.insert(updated.id.clone(), updated);
            result.pulled_highlights += 1;
        }
    }

    for row in &remote.bookmarks {
        if tombstoned_books.contains(&row.book_id) {
            continue;
        }
        let local = state.bookmarks.get(&row.id);
        if local.is_some_and(|l| l.dirty) {
            result.conflicts += 1;
        }
        let applied = apply_remote_bookmark(state.books.get(&row.book_id), local, row);
        if let Some(updated) = applied {
            state.bookmarks.insert(updated.id.clone(), updated);
            result.pulled_bookmarks += 1;
        }
    }

    if let Some(remote_settings) = &remote.settings {
        if state.settings.dirty {
            result.conflicts += 1;
        } else {
            state.settings = LocalSettings {
                reader_json: merge_local_reader_settings(
                    &remote_settings.reader_json,
                    &state.settings.reader_json,
                ),
                tts_json: remote_settings.tts_json.clone(),
                updated_at: now.to_string(),
                dirty: false,
            };
            result.pulled_settings += 1;
        }
    }

    result
}

/// Executes the push stage in memory: builds a batch, then clears dirty flags
/// (callers persist the batch before calling this). Returns push counts.
pub fn apply_push_stage(state: &mut LocalSyncState) -> SyncPushBatch {
    let batch = build_push_batch(state);
    clear_pushed_dirty(state, &batch);
    batch
}

// ---- Change sets / diffs -------------------------------------------------

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ChangeAction {
    Push,
    Pull,
    Unchanged,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntityChange {
    pub id: String,
    pub action: ChangeAction,
    pub tombstone: bool,
    pub metadata_changed: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncChangeSet {
    pub books: Vec<EntityChange>,
    pub reading_positions: Vec<EntityChange>,
    pub highlights: Vec<EntityChange>,
    pub bookmarks: Vec<EntityChange>,
    pub settings: Option<ChangeAction>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookMetadataDiff {
    pub title: bool,
    pub author: bool,
    pub page_count: bool,
    pub source_file_name: bool,
    pub added_at: bool,
    pub last_opened_at: bool,
    pub deleted_at: bool,
}

impl BookMetadataDiff {
    pub fn any_changed(&self) -> bool {
        self.title
            || self.author
            || self.page_count
            || self.source_file_name
            || self.added_at
            || self.last_opened_at
            || self.deleted_at
    }
}

/// Field-level metadata difference between a local book and a remote book.
pub fn diff_book_metadata(local: &LocalBook, remote: &RemoteBook) -> BookMetadataDiff {
    BookMetadataDiff {
        title: local.title != remote.title,
        author: local.author != remote.author,
        page_count: local.page_count != remote.page_count,
        source_file_name: local.source_file_name != remote.source_file_name,
        added_at: local.added_at != remote.added_at,
        last_opened_at: local.last_opened_at != remote.last_opened_at,
        deleted_at: local.deleted_at != remote.deleted_at,
    }
}

/// Computes what a sync would push or pull for books (including metadata),
/// reading positions, highlights, bookmarks and settings. Local dirty rows
/// always win (action Push); clean local rows take remote differences as Pull.
pub fn compute_change_set(local: &LocalSyncState, remote: &RemoteSyncPull) -> SyncChangeSet {
    let remote_books: HashMap<&str, &RemoteBook> =
        remote.books.iter().map(|b| (b.id.as_str(), b)).collect();
    let remote_positions: HashMap<&str, &RemoteReadingPosition> = remote
        .reading_positions
        .iter()
        .map(|p| (p.book_id.as_str(), p))
        .collect();
    let remote_highlights: HashMap<&str, &RemoteHighlight> = remote
        .highlights
        .iter()
        .map(|h| (h.id.as_str(), h))
        .collect();
    let remote_bookmarks: HashMap<&str, &RemoteBookmark> = remote
        .bookmarks
        .iter()
        .map(|b| (b.id.as_str(), b))
        .collect();

    let mut changes = SyncChangeSet::default();

    let mut book_ids: Vec<String> = local.books.keys().cloned().collect();
    for book in &remote.books {
        if !book_ids.contains(&book.id) {
            book_ids.push(book.id.clone());
        }
    }
    book_ids.sort();
    book_ids.dedup();
    for id in book_ids {
        let local_book = local.books.get(&id);
        let remote_book = remote_books.get(id.as_str()).copied();
        let change = match (local_book, remote_book) {
            (Some(l), Some(r)) => {
                let metadata_changed = diff_book_metadata(l, r).any_changed();
                if l.dirty {
                    EntityChange {
                        id,
                        action: ChangeAction::Push,
                        tombstone: l.deleted_at.is_some(),
                        metadata_changed,
                    }
                } else if r.deleted_at.is_some() {
                    EntityChange {
                        id,
                        action: ChangeAction::Pull,
                        tombstone: true,
                        metadata_changed,
                    }
                } else if metadata_changed {
                    EntityChange {
                        id,
                        action: ChangeAction::Pull,
                        tombstone: false,
                        metadata_changed: true,
                    }
                } else {
                    EntityChange {
                        id,
                        action: ChangeAction::Unchanged,
                        tombstone: false,
                        metadata_changed: false,
                    }
                }
            }
            (Some(l), None) => {
                if l.dirty {
                    EntityChange {
                        id,
                        action: ChangeAction::Push,
                        tombstone: l.deleted_at.is_some(),
                        metadata_changed: true,
                    }
                } else {
                    EntityChange {
                        id,
                        action: ChangeAction::Unchanged,
                        tombstone: false,
                        metadata_changed: false,
                    }
                }
            }
            (None, Some(r)) => EntityChange {
                id,
                action: if r.deleted_at.is_some() {
                    ChangeAction::Unchanged
                } else {
                    ChangeAction::Pull
                },
                tombstone: r.deleted_at.is_some(),
                metadata_changed: false,
            },
            (None, None) => unreachable!(),
        };
        changes.books.push(change);
    }

    let mut position_ids: Vec<String> = local.reading_positions.keys().cloned().collect();
    for p in &remote.reading_positions {
        if !position_ids.contains(&p.book_id) {
            position_ids.push(p.book_id.clone());
        }
    }
    position_ids.sort();
    for id in position_ids {
        let l = local.reading_positions.get(&id);
        let r = remote_positions.get(id.as_str()).copied();
        let change = match (l, r) {
            (Some(l), Some(r)) => {
                if l.dirty {
                    EntityChange {
                        id,
                        action: ChangeAction::Push,
                        tombstone: false,
                        metadata_changed: false,
                    }
                } else if l.chapter_id != r.chapter_id
                    || l.paragraph_id != r.paragraph_id
                    || l.char_offset != r.char_offset
                    || (l.percent - r.percent).abs() > f64::EPSILON
                    || l.finished != r.finished
                {
                    EntityChange {
                        id,
                        action: ChangeAction::Pull,
                        tombstone: false,
                        metadata_changed: false,
                    }
                } else {
                    EntityChange {
                        id,
                        action: ChangeAction::Unchanged,
                        tombstone: false,
                        metadata_changed: false,
                    }
                }
            }
            (Some(l), None) => EntityChange {
                id,
                action: if l.dirty {
                    ChangeAction::Push
                } else {
                    ChangeAction::Unchanged
                },
                tombstone: false,
                metadata_changed: false,
            },
            (None, Some(_)) => EntityChange {
                id,
                action: ChangeAction::Pull,
                tombstone: false,
                metadata_changed: false,
            },
            (None, None) => unreachable!(),
        };
        changes.reading_positions.push(change);
    }

    let mut highlight_ids: Vec<String> = local.highlights.keys().cloned().collect();
    for h in &remote.highlights {
        if !highlight_ids.contains(&h.id) {
            highlight_ids.push(h.id.clone());
        }
    }
    highlight_ids.sort();
    for id in highlight_ids {
        let l = local.highlights.get(&id);
        let r = remote_highlights.get(id.as_str()).copied();
        let change = match (l, r) {
            (Some(l), Some(r)) => {
                if l.dirty {
                    EntityChange {
                        id,
                        action: ChangeAction::Push,
                        tombstone: l.deleted_at.is_some(),
                        metadata_changed: false,
                    }
                } else if r.deleted_at.is_some() && l.deleted_at.is_none()
                    || l.color != r.color
                    || l.start_offset != r.start_offset
                    || l.end_offset != r.end_offset
                    || l.chapter_id != r.chapter_id
                    || l.paragraph_id != r.paragraph_id
                {
                    EntityChange {
                        id,
                        action: ChangeAction::Pull,
                        tombstone: r.deleted_at.is_some(),
                        metadata_changed: false,
                    }
                } else {
                    EntityChange {
                        id,
                        action: ChangeAction::Unchanged,
                        tombstone: false,
                        metadata_changed: false,
                    }
                }
            }
            (Some(l), None) => EntityChange {
                id,
                action: if l.dirty {
                    ChangeAction::Push
                } else {
                    ChangeAction::Unchanged
                },
                tombstone: l.deleted_at.is_some(),
                metadata_changed: false,
            },
            (None, Some(r)) => EntityChange {
                id,
                action: ChangeAction::Pull,
                tombstone: r.deleted_at.is_some(),
                metadata_changed: false,
            },
            (None, None) => unreachable!(),
        };
        changes.highlights.push(change);
    }

    let mut bookmark_ids: Vec<String> = local.bookmarks.keys().cloned().collect();
    for b in &remote.bookmarks {
        if !bookmark_ids.contains(&b.id) {
            bookmark_ids.push(b.id.clone());
        }
    }
    bookmark_ids.sort();
    for id in bookmark_ids {
        let l = local.bookmarks.get(&id);
        let r = remote_bookmarks.get(id.as_str()).copied();
        let change = match (l, r) {
            (Some(l), Some(r)) => {
                if l.dirty {
                    EntityChange {
                        id,
                        action: ChangeAction::Push,
                        tombstone: l.deleted_at.is_some(),
                        metadata_changed: false,
                    }
                } else if r.deleted_at.is_some() && l.deleted_at.is_none()
                    || l.char_offset != r.char_offset
                    || l.chapter_id != r.chapter_id
                    || l.paragraph_id != r.paragraph_id
                {
                    EntityChange {
                        id,
                        action: ChangeAction::Pull,
                        tombstone: r.deleted_at.is_some(),
                        metadata_changed: false,
                    }
                } else {
                    EntityChange {
                        id,
                        action: ChangeAction::Unchanged,
                        tombstone: false,
                        metadata_changed: false,
                    }
                }
            }
            (Some(l), None) => EntityChange {
                id,
                action: if l.dirty {
                    ChangeAction::Push
                } else {
                    ChangeAction::Unchanged
                },
                tombstone: l.deleted_at.is_some(),
                metadata_changed: false,
            },
            (None, Some(r)) => EntityChange {
                id,
                action: ChangeAction::Pull,
                tombstone: r.deleted_at.is_some(),
                metadata_changed: false,
            },
            (None, None) => unreachable!(),
        };
        changes.bookmarks.push(change);
    }

    changes.settings = match &remote.settings {
        None => {
            if local.settings.dirty {
                Some(ChangeAction::Push)
            } else {
                None
            }
        }
        Some(remote_settings) => {
            if local.settings.dirty {
                Some(ChangeAction::Push)
            } else {
                let merged_reader = merge_local_reader_settings(
                    &remote_settings.reader_json,
                    &local.settings.reader_json,
                );
                if merged_reader != local.settings.reader_json
                    || remote_settings.tts_json != local.settings.tts_json
                {
                    Some(ChangeAction::Pull)
                } else {
                    Some(ChangeAction::Unchanged)
                }
            }
        }
    };

    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local_book(id: &str, dirty: bool) -> LocalBook {
        LocalBook {
            id: id.into(),
            title: "Title".into(),
            author: "Author".into(),
            page_count: 10,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            dirty,
            ..Default::default()
        }
    }

    fn remote_book(id: &str, deleted: bool) -> RemoteBook {
        RemoteBook {
            id: id.into(),
            title: "Title".into(),
            author: "Author".into(),
            page_count: 10,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            deleted_at: if deleted {
                Some("2024-02-01T00:00:00.000Z".into())
            } else {
                None
            },
            ..Default::default()
        }
    }

    #[test]
    fn dirty_local_book_wins_conflict() {
        let mut state = LocalSyncState::default();
        state.books.insert("b1".into(), local_book("b1", true));
        let remote = RemoteSyncPull {
            books: vec![remote_book("b1", true)],
            ..Default::default()
        };
        let result = apply_sync_pull(&mut state, &remote, "2024-03-01T00:00:00.000Z");
        assert_eq!(result.conflicts, 1);
        assert!(state.books.contains_key("b1"));
        assert!(state.books["b1"].dirty);
    }

    #[test]
    fn remote_tombstone_purges_clean_book_and_dependents() {
        let mut state = LocalSyncState::default();
        state.books.insert("b1".into(), local_book("b1", false));
        state.reading_positions.insert(
            "b1".into(),
            LocalReadingPosition {
                book_id: "b1".into(),
                chapter_id: "c1".into(),
                paragraph_id: "p1".into(),
                char_offset: 3,
                percent: 0.5,
                finished: false,
                updated_at: "2024-01-01T00:00:00.000Z".into(),
                dirty: false,
            },
        );
        state.highlights.insert(
            "h1".into(),
            LocalHighlight {
                id: "h1".into(),
                book_id: "b1".into(),
                chapter_id: "c1".into(),
                paragraph_id: "p1".into(),
                start_offset: 0,
                end_offset: 2,
                color: "amber".into(),
                created_at: "2024-01-01T00:00:00.000Z".into(),
                updated_at: "2024-01-01T00:00:00.000Z".into(),
                deleted_at: None,
                dirty: false,
            },
        );
        let result = apply_sync_pull(
            &mut state,
            &RemoteSyncPull {
                books: vec![remote_book("b1", true)],
                ..Default::default()
            },
            "2024-03-01T00:00:00.000Z",
        );
        assert_eq!(result.conflicts, 0);
        assert!(state.books.is_empty());
        assert!(state.reading_positions.is_empty());
        assert!(state.highlights.is_empty());
    }

    #[test]
    fn reading_position_clamps_and_respects_dirty() {
        let mut state = LocalSyncState::default();
        state.books.insert("b1".into(), local_book("b1", false));
        let remote = RemoteSyncPull {
            reading_positions: vec![RemoteReadingPosition {
                book_id: "b1".into(),
                chapter_id: "c1".into(),
                paragraph_id: "p1".into(),
                char_offset: 10,
                percent: 1.5,
                finished: true,
                updated_at: None,
            }],
            ..Default::default()
        };
        let result = apply_sync_pull(&mut state, &remote, "now");
        assert_eq!(result.pulled_reading_positions, 1);
        assert_eq!(state.reading_positions["b1"].percent, 1.0);

        state.reading_positions.get_mut("b1").unwrap().dirty = true;
        let result = apply_sync_pull(&mut state, &remote, "later");
        assert_eq!(result.conflicts, 1);
        assert_eq!(state.reading_positions["b1"].updated_at, "now");
    }

    #[test]
    fn reader_settings_strip_and_merge_local_keys() {
        let local = r#"{"fontSize":18,"pageLayout":"twoPage","readingRuler":true}"#;
        let stripped = strip_local_only_reader_settings(local);
        assert_eq!(stripped, r#"{"fontSize":18}"#);
        let remote = r#"{"fontSize":20,"theme":"night"}"#;
        let merged = merge_local_reader_settings(remote, local);
        let merged_value: Value = serde_json::from_str(&merged).unwrap();
        assert_eq!(merged_value["fontSize"], 20);
        assert_eq!(merged_value["theme"], "night");
        assert_eq!(merged_value["pageLayout"], "twoPage");
        assert_eq!(merged_value["readingRuler"], true);
        assert_eq!(
            strip_local_only_reader_settings(r#"{"fontSize":18}"#),
            r#"{"fontSize":18}"#
        );
        assert_eq!(strip_local_only_reader_settings("not-json"), "not-json");
    }

    #[test]
    fn push_batch_includes_dirty_and_tombstones() {
        let mut state = LocalSyncState::default();
        let mut b1 = local_book("b1", true);
        b1.cover_path = Some("/cover".into());
        state.books.insert("b1".into(), b1);
        let mut b2 = local_book("b2", true);
        b2.deleted_at = Some("2024-02-01T00:00:00.000Z".into());
        state.books.insert("b2".into(), b2);
        state.settings.dirty = true;
        state.settings.reader_json = r#"{"fontSize":18,"orientation":"vertical"}"#.into();
        let batch = build_push_batch(&state);
        assert_eq!(batch.books.len(), 2);
        assert_eq!(batch.cover_upload_book_ids, vec!["b1"]);
        assert_eq!(batch.tombstoned_book_ids, vec!["b2"]);
        assert_eq!(batch.settings.unwrap().reader_json, r#"{"fontSize":18}"#);
    }

    #[test]
    fn change_set_marks_dirty_push_and_remote_pull() {
        let mut local = LocalSyncState::default();
        local.books.insert("b1".into(), local_book("b1", true));
        local.books.insert("b2".into(), local_book("b2", false));
        let mut remote = RemoteSyncPull::default();
        remote.books.push(remote_book("b2", false));
        let mut b3 = remote_book("b3", false);
        b3.title = "Remote".into();
        remote.books.push(b3);
        let changes = compute_change_set(&local, &remote);
        let by_id: HashMap<_, _> = changes
            .books
            .iter()
            .map(|c| (c.id.as_str(), c.action))
            .collect();
        assert_eq!(by_id["b1"], ChangeAction::Push);
        assert_eq!(by_id["b2"], ChangeAction::Unchanged);
        assert_eq!(by_id["b3"], ChangeAction::Pull);
    }
}
