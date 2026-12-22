import 'dart:async';
import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:uuid/uuid.dart';

import '../features/extraction/extraction_types.dart';
import '../features/library/library_prefs.dart';
import '../features/reader/reader_settings.dart';
import 'book_store.dart';
import 'database.dart';
import 'storage_summary.dart';
import 'tts_cache_usage.dart';

/// Snapshot captured before a book is removed from the device or deleted so
/// the destructive action can be undone in the same session (restoring local
/// content, progress, highlights, and sync dirty state).
class BookDeleteUndo {
  const BookDeleteUndo({
    required this.book,
    required this.removedLocallyOnly,
    required this.chapters,
    required this.tocEntries,
    required this.paragraphs,
    required this.paragraphLayouts,
    required this.figures,
    required this.figureImages,
    this.highlights = const [],
    this.readingPosition,
    this.listeningPosition,
    this.bookmarks = const [],
    this.notes = const [],
    this.imageHighlights = const [],
    this.collectionIds = const [],
    this.queuePosition,
    this.pdfBytes,
    this.coverBytes,
  });

  final Book book;
  final bool removedLocallyOnly;
  final List<Chapter> chapters;
  final List<TocEntry> tocEntries;
  final List<Paragraph> paragraphs;
  final List<ParagraphLayoutRow> paragraphLayouts;
  final List<Figure> figures;
  final Map<String, Uint8List> figureImages;
  final List<Highlight> highlights;
  final ReadingPosition? readingPosition;
  final ListeningPosition? listeningPosition;
  final List<BookBookmark> bookmarks;
  final List<Note> notes;
  final List<ImageHighlight> imageHighlights;
  final List<String> collectionIds;
  final int? queuePosition;
  final Uint8List? pdfBytes;
  final Uint8List? coverBytes;

  String get bookId => book.id;
}

class LibraryBook {
  const LibraryBook({required this.book, this.position, this.listening});

  final Book book;
  final ReadingPosition? position;

  /// Device-local listening anchor, kept separate from [position].
  final ListeningPosition? listening;

  double get percent => position?.percent ?? 0;
  bool get finished => position?.finished ?? false;
  bool get hasLocalPdf => book.localPdfPath != null;
}

class ApplyBookResult {
  const ApplyBookResult._(this.kind);
  static const applied = ApplyBookResult._(ApplyBookKind.applied);
  static const skippedDirty = ApplyBookResult._(ApplyBookKind.skippedDirty);
  static const tombstoned = ApplyBookResult._(ApplyBookKind.tombstoned);

  final ApplyBookKind kind;
}

enum ApplyBookKind { applied, skippedDirty, tombstoned }

/// Local SQLite source of truth for books, reading progress, highlights and
/// settings. Every mutation of a syncable record sets its `dirty` flag,
/// regardless of sign-in. Device-local columns and files are never uploaded.
class BookRepository {
  BookRepository({
    required this.db,
    required this.store,
    Uuid? uuid,
    DateTime Function()? clock,
  }) : _uuid = uuid ?? const Uuid(),
       _clock = clock ?? (() => DateTime.now().toUtc());

  final AppDatabase db;
  final BookStore store;
  final Uuid _uuid;
  final DateTime Function() _clock;
  final StreamController<void> _mutations = StreamController<void>.broadcast(
    sync: true,
  );

  /// Emits after every local mutation of a syncable record (book metadata,
  /// reading progress, highlights, or settings). Remote-applied rows and
  /// device-local cache changes do not emit. SyncEngine/Controller listen here
  /// to schedule debounced pushes and pause flushes.
  Stream<void> get mutations => _mutations.stream;

  void _notifyMutation() {
    if (!_mutations.isClosed) _mutations.add(null);
  }

  /// Lets non-repository writers (backup restore, data controls) signal that
  /// syncable rows changed so signed-in sync schedules a debounced push.
  void notifyLocalMutation() => _notifyMutation();

  Future<void> dispose() async {
    await _mutations.close();
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  Stream<List<LibraryBook>> watchLibrary({bool includeDeleted = false}) {
    final query = db.select(db.books).join([
      leftOuterJoin(
        db.readingPositions,
        db.readingPositions.bookId.equalsExp(db.books.id),
      ),
      leftOuterJoin(
        db.listeningPositions,
        db.listeningPositions.bookId.equalsExp(db.books.id),
      ),
    ]);
    if (!includeDeleted) {
      query.where(db.books.deletedAt.isNull());
    }
    query.orderBy([
      OrderingTerm.desc(db.books.lastOpenedAt),
      OrderingTerm.desc(db.books.addedAt),
    ]);
    return query.watch().map(
      (rows) => [
        for (final row in rows)
          LibraryBook(
            book: row.readTable(db.books),
            position: row.readTableOrNull(db.readingPositions),
            listening: row.readTableOrNull(db.listeningPositions),
          ),
      ],
    );
  }

  Stream<Book?> watchBook(String id) {
    final query = db.select(db.books)..where((t) => t.id.equals(id));
    return query.watchSingleOrNull();
  }

  Stream<List<Highlight>> watchActiveHighlights(String bookId) {
    final query = db.select(db.highlights)
      ..where((t) => t.bookId.equals(bookId) & t.deletedAt.isNull())
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.watch();
  }

  Future<Book?> getBook(String id) {
    final query = db.select(db.books)..where((t) => t.id.equals(id));
    return query.getSingleOrNull();
  }

  Future<List<Book>> getAllBooks({bool includeDeleted = true}) {
    final query = db.select(db.books);
    if (!includeDeleted) {
      query.where((t) => t.deletedAt.isNull());
    }
    query.orderBy([(t) => OrderingTerm.asc(t.addedAt)]);
    return query.get();
  }

  Future<List<Book>> getDirtyBooks() {
    final query = db.select(db.books)..where((t) => t.dirty.equals(true));
    return query.get();
  }

  /// Count of local syncable rows waiting to be pushed (dirty books, reading
  /// positions, highlights, and settings). Device-local rows are excluded.
  Future<int> getPendingSyncChangeCount() async {
    var count = 0;
    final dirtyBooks = await (db.select(
      db.books,
    )..where((t) => t.dirty.equals(true))).get();
    count += dirtyBooks.length;
    final dirtyPositions = await (db.select(
      db.readingPositions,
    )..where((t) => t.dirty.equals(true))).get();
    count += dirtyPositions.length;
    final dirtyHighlights = await (db.select(
      db.highlights,
    )..where((t) => t.dirty.equals(true))).get();
    count += dirtyHighlights.length;
    final row = await getSettings();
    if (row.dirty) count++;
    return count;
  }

  Future<List<Chapter>> getChapters(String bookId) {
    final query = db.select(db.chapters)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.orderIndex)]);
    return query.get();
  }

  Future<List<TocEntry>> getTocEntries(String bookId) {
    final query = db.select(db.tocEntries)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.orderIndex)]);
    return query.get();
  }

  Future<LibraryPrefs> getLibraryPrefs() async {
    final row = await getSettings();
    return LibraryPrefs.decode(row.libraryJson);
  }

  Stream<List<BookBookmark>> watchBookmarks(String bookId) {
    final query = db.select(db.bookmarks)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.watch();
  }

  Future<List<BookBookmark>> getBookmarks(String bookId) {
    final query = db.select(db.bookmarks)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.get();
  }

  Stream<List<Note>> watchNotes(String bookId) {
    final query = db.select(db.notes)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.watch();
  }

  Future<List<Note>> getNotes(String bookId) {
    final query = db.select(db.notes)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.get();
  }

  // ---------------------------------------------------------------------------
  // Device-local collections, reading queue, and image highlights
  // ---------------------------------------------------------------------------

  Stream<List<Collection>> watchCollections() {
    final query = db.select(db.collections)
      ..orderBy([
        (t) => OrderingTerm.asc(t.name),
        (t) => OrderingTerm.asc(t.createdAt),
      ]);
    return query.watch();
  }

  Future<List<Collection>> getCollections() {
    final query = db.select(db.collections)
      ..orderBy([
        (t) => OrderingTerm.asc(t.name),
        (t) => OrderingTerm.asc(t.createdAt),
      ]);
    return query.get();
  }

  Future<Collection?> getCollection(String id) {
    final query = db.select(db.collections)..where((t) => t.id.equals(id));
    return query.getSingleOrNull();
  }

  Future<Collection> createCollection(String rawName) async {
    final name = rawName.trim();
    if (name.isEmpty) {
      throw ArgumentError.value(rawName, 'name', 'Name cannot be empty');
    }
    final existing = await getCollections();
    final lower = name.toLowerCase();
    if (existing.any((c) => c.name.trim().toLowerCase() == lower)) {
      throw ArgumentError.value(
        rawName,
        'name',
        'A collection with this name already exists',
      );
    }
    final now = _clock();
    final id = _uuid.v4();
    await db
        .into(db.collections)
        .insert(
          CollectionsCompanion.insert(
            id: id,
            name: name,
            createdAt: now,
            updatedAt: now,
          ),
        );
    return (await getCollection(id))!;
  }

  Future<void> renameCollection(String id, String rawName) async {
    final name = rawName.trim();
    if (name.isEmpty) {
      throw ArgumentError.value(rawName, 'name', 'Name cannot be empty');
    }
    final existing = await getCollections();
    final lower = name.toLowerCase();
    if (existing.any(
      (c) => c.id != id && c.name.trim().toLowerCase() == lower,
    )) {
      throw ArgumentError.value(
        rawName,
        'name',
        'A collection with this name already exists',
      );
    }
    await (db.update(db.collections)..where((t) => t.id.equals(id))).write(
      CollectionsCompanion(name: Value(name), updatedAt: Value(_clock())),
    );
  }

  Future<void> deleteCollection(String id) async {
    await db.transaction(() async {
      await (db.delete(
        db.collectionBooks,
      )..where((t) => t.collectionId.equals(id))).go();
      await (db.delete(db.collections)..where((t) => t.id.equals(id))).go();
    });
  }

  Future<void> addBookToCollection(String collectionId, String bookId) async {
    final collection = await getCollection(collectionId);
    final book = await getBook(bookId);
    if (collection == null || book == null || book.deletedAt != null) return;
    await db
        .into(db.collectionBooks)
        .insert(
          CollectionBooksCompanion.insert(
            collectionId: collectionId,
            bookId: bookId,
            addedAt: _clock(),
          ),
          mode: InsertMode.insertOrIgnore,
        );
  }

  Future<void> removeBookFromCollection(
    String collectionId,
    String bookId,
  ) async {
    await (db.delete(db.collectionBooks)..where(
          (t) => t.collectionId.equals(collectionId) & t.bookId.equals(bookId),
        ))
        .go();
  }

  Stream<List<CollectionBook>> watchCollectionBooks() {
    final query = db.select(db.collectionBooks)
      ..orderBy([(t) => OrderingTerm.asc(t.addedAt)]);
    return query.watch();
  }

  Future<List<CollectionBook>> getCollectionBooks() {
    return db.select(db.collectionBooks).get();
  }

  Future<Set<String>> getCollectionBookIds(String collectionId) async {
    final rows = await (db.select(
      db.collectionBooks,
    )..where((t) => t.collectionId.equals(collectionId))).get();
    return rows.map((row) => row.bookId).toSet();
  }

  Stream<List<ReadingQueueItem>> watchReadingQueue() {
    final query = db.select(db.readingQueueItems)
      ..orderBy([(t) => OrderingTerm.asc(t.position)]);
    return query.watch();
  }

  Future<List<ReadingQueueItem>> getReadingQueue() {
    final query = db.select(db.readingQueueItems)
      ..orderBy([(t) => OrderingTerm.asc(t.position)]);
    return query.get();
  }

  Future<List<String>> getReadingQueueBookIds() async {
    final rows = await getReadingQueue();
    return [for (final row in rows) row.bookId];
  }

  Future<void> addToReadingQueue(String bookId) async {
    final book = await getBook(bookId);
    if (book == null || book.deletedAt != null) return;
    final existing = await getReadingQueue();
    if (existing.any((row) => row.bookId == bookId)) return;
    await db
        .into(db.readingQueueItems)
        .insert(
          ReadingQueueItemsCompanion.insert(
            bookId: bookId,
            position: existing.length,
            addedAt: _clock(),
          ),
          mode: InsertMode.insertOrIgnore,
        );
  }

  Future<void> removeFromReadingQueue(String bookId) async {
    await db.transaction(() async {
      await (db.delete(
        db.readingQueueItems,
      )..where((t) => t.bookId.equals(bookId))).go();
      await _normalizeReadingQueueInTransaction();
    });
  }

  Future<void> moveReadingQueueItem(String bookId, int delta) async {
    final rows = await getReadingQueue();
    final index = rows.indexWhere((row) => row.bookId == bookId);
    if (index < 0 || delta == 0) return;
    final target = (index + delta).clamp(0, rows.length - 1);
    if (target == index) return;
    final ids = [for (final row in rows) row.bookId];
    final moved = ids.removeAt(index);
    ids.insert(target, moved);
    await reorderReadingQueue(ids);
  }

  Future<void> reorderReadingQueue(List<String> orderedBookIds) async {
    final existing = await getReadingQueue();
    final known = {for (final row in existing) row.bookId: row};
    final ordered = <ReadingQueueItem>[];
    final seen = <String>{};
    for (final id in orderedBookIds) {
      final row = known[id];
      if (row != null && seen.add(id)) ordered.add(row);
    }
    for (final row in existing) {
      if (seen.add(row.bookId)) ordered.add(row);
    }
    await db.transaction(() async {
      for (var i = 0; i < ordered.length; i++) {
        await (db.update(db.readingQueueItems)..where(
              (t) => t.bookId.equals(ordered[i].bookId),
            ))
            .write(ReadingQueueItemsCompanion(position: Value(i)));
      }
    });
  }

  Future<void> _normalizeReadingQueueInTransaction() async {
    final rows = await getReadingQueue();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].position == i) continue;
      await (db.update(db.readingQueueItems)..where(
            (t) => t.bookId.equals(rows[i].bookId),
          ))
          .write(ReadingQueueItemsCompanion(position: Value(i)));
    }
  }

  Stream<List<ImageHighlight>> watchImageHighlights(String bookId) {
    final query = db.select(db.imageHighlights)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.watch();
  }

  Future<List<ImageHighlight>> getImageHighlights(String bookId) {
    final query = db.select(db.imageHighlights)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.get();
  }

  Future<List<ImageHighlight>> getAllImageHighlights({String? bookId}) {
    final query = db.select(db.imageHighlights);
    if (bookId != null) {
      query.where((t) => t.bookId.equals(bookId));
    }
    query.orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.get();
  }

  Future<ImageHighlight> addImageHighlight({
    required String bookId,
    required String targetKind,
    int pageNumber = 1,
    String? figureId,
    double left = 0,
    double top = 0,
    double width = 1,
    double height = 1,
    String? note,
  }) async {
    final kind = targetKind == 'page' ? 'page' : 'figure';
    var l = left.clamp(0.0, 1.0).toDouble();
    var t = top.clamp(0.0, 1.0).toDouble();
    var w = width.clamp(0.0, 1.0).toDouble();
    var h = height.clamp(0.0, 1.0).toDouble();
    if (w <= 0 || h <= 0) {
      throw ArgumentError('Image highlight rectangle must have positive size.');
    }
    if (l + w > 1) l = (1 - w).clamp(0.0, 1.0).toDouble();
    if (t + h > 1) t = (1 - h).clamp(0.0, 1.0).toDouble();
    final cleanNote = note?.trim();
    final now = _clock();
    final id = _uuid.v4();
    await db
        .into(db.imageHighlights)
        .insert(
          ImageHighlightsCompanion.insert(
            id: id,
            bookId: bookId,
            targetKind: kind,
            figureId: Value(figureId),
            pageNumber: Value(pageNumber.clamp(1, 1 << 20)),
            left: l,
            top: t,
            width: w,
            height: h,
            note: Value(
              cleanNote == null || cleanNote.isEmpty ? null : cleanNote,
            ),
            createdAt: now,
            updatedAt: now,
          ),
        );
    final query = db.select(db.imageHighlights)
      ..where((t) => t.id.equals(id));
    return query.getSingle();
  }

  Future<ImageHighlight?> updateImageHighlightNote(
    String id,
    String? note,
  ) async {
    final clean = note?.trim();
    await (db.update(
      db.imageHighlights,
    )..where((t) => t.id.equals(id))).write(
      ImageHighlightsCompanion(
        note: Value(clean == null || clean.isEmpty ? null : clean),
        updatedAt: Value(_clock()),
      ),
    );
    final query = db.select(db.imageHighlights)
      ..where((t) => t.id.equals(id));
    return query.getSingleOrNull();
  }

  Future<void> deleteImageHighlight(String id) async {
    await (db.delete(db.imageHighlights)..where((t) => t.id.equals(id))).go();
  }

  /// Restores a deleted image highlight (Undo) with its original id/timestamps.
  Future<void> restoreImageHighlight(ImageHighlight row) async {
    await db
        .into(db.imageHighlights)
        .insertOnConflictUpdate(
          ImageHighlightsCompanion.insert(
            id: row.id,
            bookId: row.bookId,
            targetKind: row.targetKind,
            figureId: Value(row.figureId),
            pageNumber: Value(row.pageNumber),
            left: row.left,
            top: row.top,
            width: row.width,
            height: row.height,
            note: Value(row.note),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          ),
        );
  }

  // ---------------------------------------------------------------------------
  // Local storage summary and data controls
  // ---------------------------------------------------------------------------

  Future<int> _databaseBytes() async {
    try {
      final pageCount = await db
          .customSelect('PRAGMA page_count')
          .map((row) => row.read<int>('page_count'))
          .getSingle();
      final pageSize = await db
          .customSelect('PRAGMA page_size')
          .map((row) => row.read<int>('page_size'))
          .getSingle();
      return pageCount * pageSize;
    } catch (_) {
      return 0;
    }
  }

  Future<StorageSummary> getStorageSummary() async {
    final books = await db.select(db.books).get();
    final active = books.where((book) => book.deletedAt == null).toList();
    final usage = await store.usageBytes();
    final ttsEntries = await db.select(db.ttsCacheEntries).get();
    return StorageSummary(
      booksCount: active.length,
      localBooksCount: active
          .where((book) => book.localPdfPath != null)
          .length,
      dbBytes: await _databaseBytes(),
      booksBytes: usage['books'] ?? 0,
      coversBytes: usage['covers'] ?? 0,
      figuresBytes: usage['figures'] ?? 0,
      ttsBytes: usage['tts'] ?? 0,
      ttsEntries: ttsEntries.length,
      thumbnailsBytes: usage['thumbnails'] ?? 0,
    );
  }

  Future<void> clearNarrationCache() => clearAllTtsCache();

  Future<void> clearPageThumbnails() => store.clearAllThumbnails();

  Future<Uint8List?> readPageThumbnail(String bookId, int pageNumber) =>
      store.readThumbnailBytes(bookId, pageNumber);

  Future<String> storePageThumbnail(
    Uint8List bytes,
    String bookId,
    int pageNumber,
  ) => store.storeThumbnailBytes(bytes, bookId, pageNumber);

  /// Removes every local database row, blob, and device-local preference. Used
  /// by the Settings "Remove all local data" action. Remote synced account
  /// data is not touched; sync binding is cleared so a different account can be
  /// used afterwards.
  Future<void> removeAllLocalData() async {
    await db.transaction(() async {
      await db.delete(db.paragraphs).go();
      await db.delete(db.paragraphLayouts).go();
      await db.delete(db.figures).go();
      await db.delete(db.tocEntries).go();
      await db.delete(db.chapters).go();
      await db.delete(db.highlights).go();
      await db.delete(db.readingPositions).go();
      await db.delete(db.listeningPositions).go();
      await db.delete(db.bookmarks).go();
      await db.delete(db.notes).go();
      await db.delete(db.imageHighlights).go();
      await db.delete(db.collectionBooks).go();
      await db.delete(db.collections).go();
      await db.delete(db.readingQueueItems).go();
      await db.delete(db.ttsCacheEntries).go();
      await db.delete(db.books).go();
      await db.delete(db.appSettings).go();
      await db.delete(db.syncState).go();
    });
    await store.clearAllBlobs();
  }

  Future<List<Paragraph>> getParagraphs(String bookId) {
    final query = db.select(db.paragraphs)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([(t) => OrderingTerm.asc(t.orderIndex)]);
    return query.get();
  }

  Future<List<Paragraph>> getParagraphsForChapter(
    String bookId,
    String chapterId,
  ) {
    final query = db.select(db.paragraphs)
      ..where((t) => t.bookId.equals(bookId) & t.chapterId.equals(chapterId))
      ..orderBy([(t) => OrderingTerm.asc(t.orderIndex)]);
    return query.get();
  }

  Future<List<ParagraphLayoutRow>> getParagraphLayouts(String bookId) {
    final query = db.select(db.paragraphLayouts)
      ..where((t) => t.bookId.equals(bookId));
    return query.get();
  }

  Future<List<Figure>> getFigures(String bookId) {
    final query = db.select(db.figures)
      ..where((t) => t.bookId.equals(bookId))
      ..orderBy([
        (t) => OrderingTerm.asc(t.orderIndex),
        (t) => OrderingTerm.asc(t.id),
      ]);
    return query.get();
  }

  Future<ReadingPosition?> getReadingPosition(String bookId) {
    final query = db.select(db.readingPositions)
      ..where((t) => t.bookId.equals(bookId));
    return query.getSingleOrNull();
  }

  Future<ListeningPosition?> getListeningPosition(String bookId) {
    final query = db.select(db.listeningPositions)
      ..where((t) => t.bookId.equals(bookId));
    return query.getSingleOrNull();
  }

  Future<List<ReadingPosition>> getDirtyReadingPositions() {
    final query = db.select(db.readingPositions)
      ..where((t) => t.dirty.equals(true));
    return query.get();
  }

  Future<List<ReadingPosition>> getAllReadingPositions() {
    return db.select(db.readingPositions).get();
  }

  Future<List<Highlight>> getAllHighlights({String? bookId}) {
    final query = db.select(db.highlights);
    if (bookId != null) {
      query.where((t) => t.bookId.equals(bookId));
    }
    query.orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return query.get();
  }

  Future<Highlight?> getHighlight(String id) {
    final query = db.select(db.highlights)..where((t) => t.id.equals(id));
    return query.getSingleOrNull();
  }

  Future<List<Highlight>> getDirtyHighlights() {
    final query = db.select(db.highlights)..where((t) => t.dirty.equals(true));
    return query.get();
  }

  Future<AppSettingsRow> getSettings() async {
    final query = db.select(db.appSettings)..where((t) => t.id.equals(1));
    var row = await query.getSingleOrNull();
    if (row == null) {
      await db
          .into(db.appSettings)
          .insert(
            AppSettingsCompanion.insert(
              id: const Value(1),
              readerJson: const Value('{}'),
              ttsJson: const Value('{}'),
              updatedAt: _clock(),
              dirty: const Value(false),
            ),
            mode: InsertMode.insertOrIgnore,
          );
      row = await query.getSingle();
    }
    return row;
  }

  /// True once the bundled sample PDF has been seeded (or deliberately skipped
  /// for an install that already had books). Device-local; never synced.
  Future<bool> hasSamplePdfSeeded() async {
    final row = await getSyncState();
    return row.samplePdfSeeded;
  }

  Future<void> markSamplePdfSeeded() async {
    await getSyncState();
    await (db.update(db.syncState)..where((t) => t.id.equals(1))).write(
      const SyncStateCompanion(samplePdfSeeded: Value(true)),
    );
  }

  Future<SyncStateRow> getSyncState() async {
    final query = db.select(db.syncState)..where((t) => t.id.equals(1));
    var row = await query.getSingleOrNull();
    if (row == null) {
      await db
          .into(db.syncState)
          .insert(
            SyncStateCompanion.insert(id: const Value(1)),
            mode: InsertMode.insertOrIgnore,
          );
      row = await query.getSingle();
    }
    return row;
  }

  Future<TtsCacheEntry?> getTtsCacheEntry(String cacheKey) {
    final query = db.select(db.ttsCacheEntries)
      ..where((t) => t.cacheKey.equals(cacheKey));
    return query.getSingleOrNull();
  }

  Future<int> totalTtsCacheBytes() async {
    final rows = await db.select(db.ttsCacheEntries).get();
    return rows.fold<int>(0, (sum, row) => sum + row.bytes);
  }

  Future<List<TtsCacheEntry>> getTtsCacheEntries() {
    return db.select(db.ttsCacheEntries).get();
  }

  // ---------------------------------------------------------------------------
  // Syncable local mutations (always mark dirty)
  // ---------------------------------------------------------------------------

  Future<void> persistExtraction({
    required String hash,
    required ExtractionResult result,
    required String sourceFileName,
    required String localPdfPath,
    String? coverPath,
    int extractionVersion = kExtractionVersion,
  }) async {
    final now = _clock();
    await db.transaction(() async {
      final existing = await getBook(hash);
      if (existing == null) {
        await db
            .into(db.books)
            .insert(
              BooksCompanion.insert(
                id: hash,
                title: result.title,
                author: result.author,
                pageCount: result.pageCount,
                sourceFileName: sourceFileName,
                localPdfPath: Value(localPdfPath),
                coverPath: Value(coverPath),
                extractionVersion: Value(extractionVersion),
                addedAt: now,
                lastOpenedAt: Value(now),
                dirty: const Value(true),
              ),
            );
      } else {
        await (db.update(db.books)..where((t) => t.id.equals(hash))).write(
          BooksCompanion(
            title: Value(result.title),
            author: Value(result.author),
            pageCount: Value(result.pageCount),
            sourceFileName: Value(sourceFileName),
            localPdfPath: Value(localPdfPath),
            coverPath: Value(coverPath),
            extractionVersion: Value(extractionVersion),
            lastOpenedAt: Value(now),
            deletedAt: const Value(null),
            dirty: const Value(true),
          ),
        );
      }

      await (db.delete(
        db.paragraphs,
      )..where((t) => t.bookId.equals(hash))).go();
      await (db.delete(
        db.paragraphLayouts,
      )..where((t) => t.bookId.equals(hash))).go();
      await (db.delete(db.figures)..where((t) => t.bookId.equals(hash))).go();
      await (db.delete(
        db.tocEntries,
      )..where((t) => t.bookId.equals(hash))).go();
      await (db.delete(db.chapters)..where((t) => t.bookId.equals(hash))).go();

      await db.batch((batch) {
        batch.insertAll(db.chapters, [
          for (final chapter in result.chapters)
            ChaptersCompanion.insert(
              bookId: hash,
              id: chapter.id,
              title: chapter.title,
              orderIndex: chapter.orderIndex,
              startPage: chapter.startPage,
            ),
        ]);
        batch.insertAll(db.paragraphs, [
          for (final paragraph in result.paragraphs)
            ParagraphsCompanion.insert(
              bookId: hash,
              id: paragraph.id,
              chapterId: paragraph.chapterId,
              orderIndex: paragraph.orderIndex,
              kind: paragraph.kind.wireName,
              content: paragraph.text,
              sourcePage: paragraph.sourcePage,
            ),
        ]);
        batch.insertAll(db.tocEntries, [
          for (final entry in result.tocEntries)
            TocEntriesCompanion.insert(
              bookId: hash,
              id: entry.id,
              parentId: Value(entry.parentId),
              title: entry.title,
              depth: entry.depth,
              orderIndex: entry.orderIndex,
              targetChapterId: entry.targetChapterId,
              targetParagraphId: entry.targetParagraphId,
            ),
        ]);
        if (result.paragraphLayouts.isNotEmpty) {
          batch.insertAll(db.paragraphLayouts, [
            for (final layout in result.paragraphLayouts)
              ParagraphLayoutsCompanion.insert(
                bookId: hash,
                paragraphId: layout.paragraphId,
                layoutJson: Value(layout.layout.encode()),
              ),
          ]);
        }
        if (result.figures.isNotEmpty) {
          batch.insertAll(db.figures, [
            for (final figure in result.figures)
              FiguresCompanion.insert(
                bookId: hash,
                id: figure.id,
                chapterId: figure.chapterId,
                orderIndex: figure.orderIndex,
                beforeParagraphId: Value(figure.beforeParagraphId),
                sourcePage: figure.sourcePage,
                left: figure.left,
                top: figure.top,
                width: figure.width,
                height: figure.height,
                intrinsicWidth: figure.intrinsicWidth,
                intrinsicHeight: figure.intrinsicHeight,
                kind: figure.kind,
                imagePath: Value(figure.relativeImagePath),
                label: figure.label,
                captionParagraphId: Value(figure.captionParagraphId),
                structuralJson: Value(
                  figure.structural.isEmpty
                      ? '{}'
                      : jsonEncode({
                          'structural': [
                            for (final category in figure.structural)
                              category.wireName,
                          ],
                        }),
                ),
              ),
          ]);
        }
      });
    });
    _notifyMutation();
  }

  Future<void> updateLastOpened(String bookId) async {
    await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
      BooksCompanion(lastOpenedAt: Value(_clock()), dirty: const Value(true)),
    );
    _notifyMutation();
  }

  Future<void> setBookCoverPath(String bookId, String? coverPath) async {
    await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
      BooksCompanion(coverPath: Value(coverPath)),
    );
  }

  /// Persists device-local library sort/filter preferences (never synced).
  Future<void> saveLibraryPrefs(LibraryPrefs prefs) async {
    await getSettings();
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        libraryJson: Value(prefs.encode()),
        updatedAt: Value(_clock()),
      ),
    );
  }

  /// Edits synced book metadata (title/author), marks the row dirty for sync,
  /// and notifies sync listeners.
  Future<void> updateBookMetadata({
    required String bookId,
    required String title,
    required String author,
  }) async {
    final cleanTitle = title.trim();
    final cleanAuthor = author.trim();
    if (cleanTitle.isEmpty) {
      throw ArgumentError.value(title, 'title', 'Title cannot be empty');
    }
    await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
      BooksCompanion(
        title: Value(cleanTitle),
        author: Value(cleanAuthor),
        dirty: const Value(true),
      ),
    );
    _notifyMutation();
  }

  /// Replaces the device-local cover image bytes. Covers are local-device data
  /// and do not alter syncable metadata; existing rendered covers keep working.
  Future<String> replaceBookCover(String bookId, Uint8List bytes) async {
    if (bytes.isEmpty) {
      throw ArgumentError.value(bytes, 'bytes', 'Cover image is empty');
    }
    final path = await store.storeCoverBytes(bytes, bookId);
    await setBookCoverPath(bookId, path);
    return path;
  }

  /// Clears a custom/rendered cover and falls back to the typographic
  /// bookplate.
  Future<void> clearBookCover(String bookId) async {
    await store.deleteCover(bookId);
    await setBookCoverPath(bookId, null);
  }

  /// Restores a soft-deleted highlight after an Undo action and marks it dirty
  /// so the restoration syncs like any other highlight mutation.
  Future<Highlight?> restoreHighlight(String highlightId) async {
    final now = _clock();
    await (db.update(
      db.highlights,
    )..where((t) => t.id.equals(highlightId))).write(
      HighlightsCompanion(
        deletedAt: const Value(null),
        updatedAt: Value(now),
        dirty: const Value(true),
      ),
    );
    final row = await getHighlight(highlightId);
    _notifyMutation();
    return row;
  }

  // ---------------------------------------------------------------------------
  // Device-local reader bookmarks and notes
  // ---------------------------------------------------------------------------

  Future<BookBookmark> addBookmark({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int charOffset,
  }) async {
    final now = _clock();
    final id = _uuid.v4();
    await db
        .into(db.bookmarks)
        .insert(
          BookmarksCompanion.insert(
            id: id,
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            charOffset: Value(charOffset.clamp(0, 1 << 31)),
            createdAt: now,
          ),
        );
    final query = db.select(db.bookmarks)..where((t) => t.id.equals(id));
    return query.getSingle();
  }

  Future<void> removeBookmark(String bookmarkId) async {
    await (db.delete(db.bookmarks)..where((t) => t.id.equals(bookmarkId))).go();
  }

  Future<Note> addNote({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int startOffset,
    required int endOffset,
    required String content,
  }) async {
    final clean = content.trim();
    if (clean.isEmpty) {
      throw ArgumentError.value(content, 'content', 'Note cannot be empty');
    }
    final now = _clock();
    final id = _uuid.v4();
    await db
        .into(db.notes)
        .insert(
          NotesCompanion.insert(
            id: id,
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            startOffset: Value(startOffset.clamp(0, 1 << 31)),
            endOffset: Value(endOffset.clamp(0, 1 << 31)),
            content: clean,
            createdAt: now,
            updatedAt: now,
          ),
        );
    final query = db.select(db.notes)..where((t) => t.id.equals(id));
    return query.getSingle();
  }

  Future<Note?> updateNote({
    required String id,
    required String content,
  }) async {
    final clean = content.trim();
    if (clean.isEmpty) {
      throw ArgumentError.value(content, 'content', 'Note cannot be empty');
    }
    await (db.update(db.notes)..where((t) => t.id.equals(id))).write(
      NotesCompanion(content: Value(clean), updatedAt: Value(_clock())),
    );
    final query = db.select(db.notes)..where((t) => t.id.equals(id));
    return query.getSingleOrNull();
  }

  Future<void> deleteNote(String noteId) async {
    await (db.delete(db.notes)..where((t) => t.id.equals(noteId))).go();
  }

  Future<void> saveReadingPosition({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int charOffset,
    required double percent,
    required bool finished,
  }) async {
    final now = _clock();
    await db.transaction(() async {
      await db
          .into(db.readingPositions)
          .insertOnConflictUpdate(
            ReadingPositionsCompanion.insert(
              bookId: bookId,
              chapterId: chapterId,
              paragraphId: paragraphId,
              charOffset: Value(charOffset),
              percent: Value(percent.clamp(0, 1).toDouble()),
              finished: Value(finished),
              updatedAt: now,
              dirty: const Value(true),
            ),
          );
      await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
        BooksCompanion(lastOpenedAt: Value(now), dirty: const Value(true)),
      );
    });
    _notifyMutation();
  }

  /// Persists the device-local listening position without touching the reading
  /// position or sync bookkeeping (the column is never uploaded).
  Future<void> saveListeningPosition({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int charOffset,
    required double percent,
  }) async {
    await db
        .into(db.listeningPositions)
        .insertOnConflictUpdate(
          ListeningPositionsCompanion.insert(
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            charOffset: Value(charOffset),
            percent: Value(percent.clamp(0, 1).toDouble()),
            updatedAt: _clock(),
          ),
        );
  }

  Future<Highlight> addHighlight({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int startOffset,
    required int endOffset,
    String color = 'yellow',
  }) async {
    final now = _clock();
    final id = _uuid.v4();
    await db
        .into(db.highlights)
        .insert(
          HighlightsCompanion.insert(
            id: id,
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            startOffset: startOffset,
            endOffset: endOffset,
            color: Value(color),
            createdAt: now,
            updatedAt: now,
            dirty: const Value(true),
          ),
        );
    final row = await getHighlight(id);
    _notifyMutation();
    return row!;
  }

  /// Soft-deletes a highlight (tombstone) and marks it dirty for sync.
  Future<void> removeHighlight(String highlightId) async {
    final now = _clock();
    await (db.update(
      db.highlights,
    )..where((t) => t.id.equals(highlightId))).write(
      HighlightsCompanion(
        deletedAt: Value(now),
        updatedAt: Value(now),
        dirty: const Value(true),
      ),
    );
    _notifyMutation();
  }

  Future<void> saveReaderSettingsJson(String json) async {
    await getSettings();
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        readerJson: Value(json),
        updatedAt: Value(_clock()),
        dirty: const Value(true),
      ),
    );
    _notifyMutation();
  }

  Future<void> saveTtsSettingsJson(String json) async {
    await getSettings();
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        ttsJson: Value(json),
        updatedAt: Value(_clock()),
        dirty: const Value(true),
      ),
    );
    _notifyMutation();
  }

  /// Persists app-wide Text Filter preferences (stored locally on the settings
  /// row; reader/tts JSON remain untouched).
  Future<void> saveTextFilterJson(String json) async {
    await getSettings();
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        textFilterJson: Value(json),
        updatedAt: Value(_clock()),
      ),
    );
  }

  /// Persists device-local update-check preferences (last check time and
  /// skipped version) on the settings row; never synced.
  Future<void> saveUpdateJson(String json) async {
    await getSettings();
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        updateJson: Value(json),
        updatedAt: Value(_clock()),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Device-local removal / deletion
  // ---------------------------------------------------------------------------

  /// Removes local PDF, extracted chapters/paragraphs, cover cache, audio cache
  /// and keeps synced metadata + reading progress so the tile becomes
  /// metadata-only. Does not touch cloud records. Returns an undo snapshot.
  Future<BookDeleteUndo?> removeLocalBookData(String bookId) async {
    final book = await getBook(bookId);
    if (book == null) return null;
    final undo = await _captureBookUndo(book, removedLocallyOnly: true);
    final cacheEntries = await _cacheEntriesForBook(bookId);
    await db.transaction(() async {
      await (db.delete(
        db.paragraphs,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.paragraphLayouts,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.figures)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.tocEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.chapters,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.ttsCacheEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
        const BooksCompanion(localPdfPath: Value(null), coverPath: Value(null)),
      );
    });
    await store.deletePdf(bookId);
    await store.deleteCover(bookId);
    await store.deleteFigureImagesForBook(bookId);
    await store.deleteThumbnailsForBook(bookId);
    await _deleteCacheFiles(cacheEntries);
    return undo;
  }

  /// Marks the book deleted (dirty tombstone), clears local content, progress,
  /// highlights and caches. `SyncEngine` later pushes the tombstone and purges
  /// the book's cloud rows and Storage cover. Returns an undo snapshot.
  Future<BookDeleteUndo?> deleteEverywhere(String bookId) async {
    final book = await getBook(bookId);
    if (book == null) return null;
    final undo = await _captureBookUndo(book, removedLocallyOnly: false);
    final cacheEntries = await _cacheEntriesForBook(bookId);
    final now = _clock();
    await db.transaction(() async {
      await (db.delete(
        db.paragraphs,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.paragraphLayouts,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.figures)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.tocEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.chapters,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.highlights,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.readingPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.listeningPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.bookmarks,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.notes)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.imageHighlights,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.collectionBooks,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.readingQueueItems,
      )..where((t) => t.bookId.equals(bookId))).go();
      await _normalizeReadingQueueInTransaction();
      await (db.delete(
        db.ttsCacheEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
        BooksCompanion(
          deletedAt: Value(now),
          localPdfPath: const Value(null),
          coverPath: const Value(null),
          dirty: const Value(true),
        ),
      );
    });
    await store.deletePdf(bookId);
    await store.deleteCover(bookId);
    await store.deleteFigureImagesForBook(bookId);
    await store.deleteThumbnailsForBook(bookId);
    await _deleteCacheFiles(cacheEntries);
    _notifyMutation();
    return undo;
  }

  Future<BookDeleteUndo> _captureBookUndo(
    Book book, {
    required bool removedLocallyOnly,
  }) async {
    final bookId = book.id;
    final figures = await getFigures(bookId);
    final figureImages = <String, Uint8List>{};
    for (final figure in figures) {
      final path = figure.imagePath;
      if (path == null || path.isEmpty) continue;
      final bytes = await store.readFigureBytes(path);
      if (bytes != null) figureImages[figure.id] = bytes;
    }
    final pdfBytes = book.localPdfPath == null
        ? null
        : await store.readPdfBytes(bookId);
    final coverBytes = await store.readCoverBytes(bookId);
    return BookDeleteUndo(
      book: book,
      removedLocallyOnly: removedLocallyOnly,
      chapters: await getChapters(bookId),
      tocEntries: await getTocEntries(bookId),
      paragraphs: await getParagraphs(bookId),
      paragraphLayouts: await getParagraphLayouts(bookId),
      figures: figures,
      figureImages: figureImages,
      highlights: removedLocallyOnly
          ? const []
          : await getAllHighlights(bookId: bookId),
      readingPosition: removedLocallyOnly
          ? null
          : await getReadingPosition(bookId),
      listeningPosition: removedLocallyOnly
          ? null
          : await getListeningPosition(bookId),
      bookmarks: removedLocallyOnly ? const [] : await getBookmarks(bookId),
      notes: removedLocallyOnly ? const [] : await getNotes(bookId),
      imageHighlights: removedLocallyOnly
          ? const []
          : await getImageHighlights(bookId),
      collectionIds: removedLocallyOnly
          ? const []
          : [
              for (final row in await getCollectionBooks())
                if (row.bookId == bookId) row.collectionId,
            ],
      queuePosition: removedLocallyOnly
          ? null
          : (await getReadingQueue())
                .where((row) => row.bookId == bookId)
                .map((row) => row.position)
                .firstOrNull,
      pdfBytes: pdfBytes,
      coverBytes: coverBytes,
    );
  }

  /// Restores a book (or its local content) captured by [removeLocalBookData]
  /// or [deleteEverywhere]. Restored syncable records are marked dirty so the
  /// undo pushes back to sync like any other local edit.
  Future<void> undoBookDeletion(BookDeleteUndo undo) async {
    final bookId = undo.bookId;
    if (undo.pdfBytes != null) {
      await store.storePdfBytes(undo.pdfBytes!, bookId);
    }
    if (undo.coverBytes != null) {
      await store.storeCoverBytes(undo.coverBytes!, bookId);
    }
    for (final entry in undo.figureImages.entries) {
      await store.storeFigureBytes(entry.value, bookId, entry.key);
    }
    await db.transaction(() async {
      final existing = await getBook(bookId);
      if (existing == null) {
        await db
            .into(db.books)
            .insert(
              BooksCompanion.insert(
                id: undo.book.id,
                title: undo.book.title,
                author: undo.book.author,
                pageCount: undo.book.pageCount,
                sourceFileName: undo.book.sourceFileName,
                localPdfPath: Value(undo.book.localPdfPath),
                coverPath: Value(undo.book.coverPath),
                extractionVersion: Value(undo.book.extractionVersion),
                addedAt: undo.book.addedAt,
                lastOpenedAt: Value(undo.book.lastOpenedAt),
                deletedAt: const Value(null),
                dirty: const Value(true),
              ),
            );
      } else if (undo.removedLocallyOnly) {
        await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
          BooksCompanion(
            localPdfPath: Value(undo.book.localPdfPath),
            coverPath: Value(undo.book.coverPath),
            dirty: Value(undo.book.dirty),
          ),
        );
      } else {
        await (db.update(db.books)..where((t) => t.id.equals(bookId))).write(
          BooksCompanion(
            title: Value(undo.book.title),
            author: Value(undo.book.author),
            pageCount: Value(undo.book.pageCount),
            sourceFileName: Value(undo.book.sourceFileName),
            localPdfPath: Value(undo.book.localPdfPath),
            coverPath: Value(undo.book.coverPath),
            extractionVersion: Value(undo.book.extractionVersion),
            addedAt: Value(undo.book.addedAt),
            lastOpenedAt: Value(undo.book.lastOpenedAt),
            deletedAt: const Value(null),
            dirty: const Value(true),
          ),
        );
      }

      Future<void> clearContent() async {
        await (db.delete(
          db.paragraphs,
        )..where((t) => t.bookId.equals(bookId))).go();
        await (db.delete(
          db.paragraphLayouts,
        )..where((t) => t.bookId.equals(bookId))).go();
        await (db.delete(
          db.figures,
        )..where((t) => t.bookId.equals(bookId))).go();
        await (db.delete(
          db.tocEntries,
        )..where((t) => t.bookId.equals(bookId))).go();
        await (db.delete(
          db.chapters,
        )..where((t) => t.bookId.equals(bookId))).go();
      }

      await clearContent();
      await db.batch((batch) {
        if (undo.chapters.isNotEmpty) {
          batch.insertAll(db.chapters, [
            for (final chapter in undo.chapters)
              ChaptersCompanion.insert(
                bookId: chapter.bookId,
                id: chapter.id,
                title: chapter.title,
                orderIndex: chapter.orderIndex,
                startPage: chapter.startPage,
              ),
          ]);
        }
        if (undo.paragraphs.isNotEmpty) {
          batch.insertAll(db.paragraphs, [
            for (final paragraph in undo.paragraphs)
              ParagraphsCompanion.insert(
                bookId: paragraph.bookId,
                id: paragraph.id,
                chapterId: paragraph.chapterId,
                orderIndex: paragraph.orderIndex,
                kind: paragraph.kind,
                content: paragraph.content,
                sourcePage: paragraph.sourcePage,
              ),
          ]);
        }
        if (undo.tocEntries.isNotEmpty) {
          batch.insertAll(db.tocEntries, [
            for (final entry in undo.tocEntries)
              TocEntriesCompanion.insert(
                bookId: entry.bookId,
                id: entry.id,
                parentId: Value(entry.parentId),
                title: entry.title,
                depth: entry.depth,
                orderIndex: entry.orderIndex,
                targetChapterId: entry.targetChapterId,
                targetParagraphId: entry.targetParagraphId,
              ),
          ]);
        }
        if (undo.paragraphLayouts.isNotEmpty) {
          batch.insertAll(db.paragraphLayouts, [
            for (final layout in undo.paragraphLayouts)
              ParagraphLayoutsCompanion.insert(
                bookId: layout.bookId,
                paragraphId: layout.paragraphId,
                layoutJson: Value(layout.layoutJson),
              ),
          ]);
        }
        if (undo.figures.isNotEmpty) {
          batch.insertAll(db.figures, [
            for (final figure in undo.figures)
              FiguresCompanion.insert(
                bookId: figure.bookId,
                id: figure.id,
                chapterId: figure.chapterId,
                orderIndex: figure.orderIndex,
                beforeParagraphId: Value(figure.beforeParagraphId),
                sourcePage: figure.sourcePage,
                left: figure.left,
                top: figure.top,
                width: figure.width,
                height: figure.height,
                intrinsicWidth: figure.intrinsicWidth,
                intrinsicHeight: figure.intrinsicHeight,
                kind: figure.kind,
                imagePath: Value(figure.imagePath),
                label: figure.label,
                captionParagraphId: Value(figure.captionParagraphId),
                structuralJson: Value(figure.structuralJson),
              ),
          ]);
        }
      });

      if (undo.removedLocallyOnly) return;

      await (db.delete(
        db.highlights,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.readingPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.listeningPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.bookmarks,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.notes)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.imageHighlights,
      )..where((t) => t.bookId.equals(bookId))).go();

      await db.batch((batch) {
        if (undo.highlights.isNotEmpty) {
          batch.insertAll(db.highlights, [
            for (final highlight in undo.highlights)
              HighlightsCompanion.insert(
                id: highlight.id,
                bookId: highlight.bookId,
                chapterId: highlight.chapterId,
                paragraphId: highlight.paragraphId,
                startOffset: highlight.startOffset,
                endOffset: highlight.endOffset,
                color: Value(highlight.color),
                createdAt: highlight.createdAt,
                updatedAt: highlight.updatedAt,
                deletedAt: Value(highlight.deletedAt),
                dirty: const Value(true),
              ),
          ]);
        }
        final position = undo.readingPosition;
        if (position != null) {
          batch.insert(
            db.readingPositions,
            ReadingPositionsCompanion.insert(
              bookId: position.bookId,
              chapterId: position.chapterId,
              paragraphId: position.paragraphId,
              charOffset: Value(position.charOffset),
              percent: Value(position.percent),
              finished: Value(position.finished),
              updatedAt: position.updatedAt,
              dirty: const Value(true),
            ),
          );
        }
        final listening = undo.listeningPosition;
        if (listening != null) {
          batch.insert(
            db.listeningPositions,
            ListeningPositionsCompanion.insert(
              bookId: listening.bookId,
              chapterId: listening.chapterId,
              paragraphId: listening.paragraphId,
              charOffset: Value(listening.charOffset),
              percent: Value(listening.percent),
              updatedAt: listening.updatedAt,
            ),
          );
        }
        if (undo.bookmarks.isNotEmpty) {
          batch.insertAll(db.bookmarks, [
            for (final bookmark in undo.bookmarks)
              BookmarksCompanion.insert(
                id: bookmark.id,
                bookId: bookmark.bookId,
                chapterId: bookmark.chapterId,
                paragraphId: bookmark.paragraphId,
                charOffset: Value(bookmark.charOffset),
                createdAt: bookmark.createdAt,
              ),
          ]);
        }
        if (undo.notes.isNotEmpty) {
          batch.insertAll(db.notes, [
            for (final note in undo.notes)
              NotesCompanion.insert(
                id: note.id,
                bookId: note.bookId,
                chapterId: note.chapterId,
                paragraphId: note.paragraphId,
                startOffset: Value(note.startOffset),
                endOffset: Value(note.endOffset),
                content: note.content,
                createdAt: note.createdAt,
                updatedAt: note.updatedAt,
              ),
          ]);
        }
        if (undo.imageHighlights.isNotEmpty) {
          batch.insertAll(db.imageHighlights, [
            for (final highlight in undo.imageHighlights)
              ImageHighlightsCompanion.insert(
                id: highlight.id,
                bookId: highlight.bookId,
                targetKind: highlight.targetKind,
                figureId: Value(highlight.figureId),
                pageNumber: Value(highlight.pageNumber),
                left: highlight.left,
                top: highlight.top,
                width: highlight.width,
                height: highlight.height,
                note: Value(highlight.note),
                createdAt: highlight.createdAt,
                updatedAt: highlight.updatedAt,
              ),
          ]);
        }
        if (undo.collectionIds.isNotEmpty) {
          batch.insertAll(db.collectionBooks, [
            for (final collectionId in undo.collectionIds)
              CollectionBooksCompanion.insert(
                collectionId: collectionId,
                bookId: bookId,
                addedAt: _clock(),
              ),
          ], mode: InsertMode.insertOrIgnore);
        }
      });
      final queuePosition = undo.queuePosition;
      if (queuePosition != null) {
        final existingQueue = await getReadingQueue();
        final orderedIds = [
          for (final row in existingQueue)
            if (row.bookId != bookId) row.bookId,
        ];
        final insertAt = queuePosition.clamp(0, orderedIds.length);
        orderedIds.insert(insertAt, bookId);
        await db
            .into(db.readingQueueItems)
            .insert(
              ReadingQueueItemsCompanion.insert(
                bookId: bookId,
                position: insertAt,
                addedAt: _clock(),
              ),
              mode: InsertMode.insertOrIgnore,
            );
        for (var i = 0; i < orderedIds.length; i++) {
          await (db.update(db.readingQueueItems)..where(
                (t) => t.bookId.equals(orderedIds[i]),
              ))
              .write(ReadingQueueItemsCompanion(position: Value(i)));
        }
      }
    });
    _notifyMutation();
  }

  /// Hard-deletes a local book row and all local artifacts (used after a remote
  /// tombstone is pulled).
  Future<void> purgeLocalBook(String bookId) async {
    final cacheEntries = await _cacheEntriesForBook(bookId);
    await db.transaction(() async {
      await (db.delete(
        db.paragraphs,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.paragraphLayouts,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.figures)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.tocEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.chapters,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.highlights,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.readingPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.listeningPositions,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.bookmarks,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.notes)..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.imageHighlights,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.collectionBooks,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(
        db.readingQueueItems,
      )..where((t) => t.bookId.equals(bookId))).go();
      await _normalizeReadingQueueInTransaction();
      await (db.delete(
        db.ttsCacheEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.books)..where((t) => t.id.equals(bookId))).go();
    });
    await store.deletePdf(bookId);
    await store.deleteCover(bookId);
    await store.deleteFigureImagesForBook(bookId);
    await store.deleteThumbnailsForBook(bookId);
    await _deleteCacheFiles(cacheEntries);
  }

  // ---------------------------------------------------------------------------
  // TTS cache table
  // ---------------------------------------------------------------------------

  Future<void> putTtsCacheEntry({
    required String cacheKey,
    required String bookId,
    required String providerId,
    required String modelId,
    required String voiceId,
    required String relativeAudioPath,
    String? relativeAlignmentPath,
    required int bytes,
  }) async {
    await db
        .into(db.ttsCacheEntries)
        .insertOnConflictUpdate(
          TtsCacheEntriesCompanion.insert(
            cacheKey: cacheKey,
            bookId: bookId,
            providerId: providerId,
            modelId: modelId,
            voiceId: voiceId,
            relativeAudioPath: relativeAudioPath,
            relativeAlignmentPath: Value(relativeAlignmentPath),
            bytes: bytes,
            createdAt: _clock(),
          ),
        );
  }

  Future<void> deleteTtsCacheEntry(String cacheKey) async {
    final entry = await getTtsCacheEntry(cacheKey);
    if (entry != null) {
      await _deleteCacheFiles([entry]);
    }
    await (db.delete(
      db.ttsCacheEntries,
    )..where((t) => t.cacheKey.equals(cacheKey))).go();
  }

  Future<void> clearAllTtsCache() async {
    await db.delete(db.ttsCacheEntries).go();
    await store.clearAllTtsFiles();
  }

  /// Removes cached narration audio/alignment rows and files for one book.
  Future<void> deleteTtsCacheForBook(String bookId) async {
    final entries = await _cacheEntriesForBook(bookId);
    await _deleteCacheFiles(entries);
    await (db.delete(
      db.ttsCacheEntries,
    )..where((t) => t.bookId.equals(bookId))).go();
  }

  /// Per-book narration cache footprint for Settings → Speech cache controls.
  Future<List<TtsCacheBookUsage>> ttsCacheUsageByBook() async {
    final entries = await db.select(db.ttsCacheEntries).get();
    if (entries.isEmpty) return const [];
    final books = await getAllBooks();
    final titles = <String, String>{
      for (final book in books)
        if (book.deletedAt == null) book.id: book.title,
    };
    final bytesByBook = <String, int>{};
    final countByBook = <String, int>{};
    for (final entry in entries) {
      bytesByBook[entry.bookId] = (bytesByBook[entry.bookId] ?? 0) + entry.bytes;
      countByBook[entry.bookId] = (countByBook[entry.bookId] ?? 0) + 1;
    }
    final usage = [
      for (final entry in bytesByBook.entries)
        TtsCacheBookUsage(
          bookId: entry.key,
          bookTitle: titles[entry.key] ?? 'Removed book',
          bytes: entry.value,
          clipCount: countByBook[entry.key] ?? 0,
        ),
    ]..sort((a, b) {
      final byBytes = b.bytes.compareTo(a.bytes);
      if (byBytes != 0) return byBytes;
      return a.bookTitle.toLowerCase().compareTo(b.bookTitle.toLowerCase());
    });
    return usage;
  }

  /// Deletes cached narration rows whose audio file is missing and removes
  /// orphaned narration blobs with no cache row. Returns the number of rows and
  /// files removed.
  Future<int> pruneTtsCache() async {
    final entries = await db.select(db.ttsCacheEntries).get();
    final referenced = <String>{};
    var removed = 0;
    for (final entry in entries) {
      final exists = await store.hasTtsFile(entry.relativeAudioPath);
      if (!exists) {
        await deleteTtsCacheEntry(entry.cacheKey);
        removed++;
        continue;
      }
      referenced.add(entry.relativeAudioPath);
      final alignment = entry.relativeAlignmentPath;
      if (alignment != null) referenced.add(alignment);
    }
    removed += await store.deleteUnreferencedTtsFiles(referenced);
    return removed;
  }

  Future<List<TtsCacheEntry>> _cacheEntriesForBook(String bookId) {
    final query = db.select(db.ttsCacheEntries)
      ..where((t) => t.bookId.equals(bookId));
    return query.get();
  }

  Future<void> _deleteCacheFiles(List<TtsCacheEntry> entries) async {
    for (final entry in entries) {
      await store.deleteTtsFile(entry.relativeAudioPath);
      final alignment = entry.relativeAlignmentPath;
      if (alignment != null) {
        await store.deleteTtsFile(alignment);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Sync support (mutations applied from remote rows)
  // ---------------------------------------------------------------------------

  Future<void> clearBooksDirty(Iterable<String> ids) async {
    final list = ids.toList();
    if (list.isEmpty) return;
    await (db.update(db.books)..where((t) => t.id.isIn(list))).write(
      const BooksCompanion(dirty: Value(false)),
    );
  }

  Future<void> clearReadingPositionsDirty(Iterable<String> ids) async {
    final list = ids.toList();
    if (list.isEmpty) return;
    await (db.update(db.readingPositions)..where((t) => t.bookId.isIn(list)))
        .write(const ReadingPositionsCompanion(dirty: Value(false)));
  }

  Future<void> clearHighlightsDirty(Iterable<String> ids) async {
    final list = ids.toList();
    if (list.isEmpty) return;
    await (db.update(db.highlights)..where((t) => t.id.isIn(list))).write(
      const HighlightsCompanion(dirty: Value(false)),
    );
  }

  Future<void> clearSettingsDirty() async {
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      const AppSettingsCompanion(dirty: Value(false)),
    );
  }

  Future<void> bindSyncUser(String userId, {String? email}) async {
    await getSyncState();
    await (db.update(db.syncState)..where((t) => t.id.equals(1))).write(
      SyncStateCompanion(
        userId: Value(userId),
        boundEmail: email == null ? const Value.absent() : Value(email),
      ),
    );
  }

  Future<void> setLastSyncedAt(DateTime at) async {
    await getSyncState();
    await (db.update(db.syncState)..where((t) => t.id.equals(1))).write(
      SyncStateCompanion(lastSyncedAt: Value(at)),
    );
  }

  /// Applies a remote book row unless the local row has unsynced edits.
  Future<ApplyBookResult> applyRemoteBook({
    required String id,
    required String title,
    required String author,
    required int pageCount,
    required String sourceFileName,
    required DateTime addedAt,
    DateTime? lastOpenedAt,
    DateTime? deletedAt,
  }) async {
    final local = await getBook(id);
    if (local != null && local.dirty) return ApplyBookResult.skippedDirty;
    if (deletedAt != null) {
      if (local != null) {
        await purgeLocalBook(id);
      }
      return ApplyBookResult.tombstoned;
    }
    if (local == null) {
      await db
          .into(db.books)
          .insert(
            BooksCompanion.insert(
              id: id,
              title: title,
              author: author,
              pageCount: pageCount,
              sourceFileName: sourceFileName,
              extractionVersion: const Value(0),
              addedAt: addedAt,
              lastOpenedAt: Value(lastOpenedAt),
              dirty: const Value(false),
            ),
          );
    } else {
      await (db.update(db.books)..where((t) => t.id.equals(id))).write(
        BooksCompanion(
          title: Value(title),
          author: Value(author),
          pageCount: Value(pageCount),
          sourceFileName: Value(sourceFileName),
          addedAt: Value(addedAt),
          lastOpenedAt: Value(lastOpenedAt),
          deletedAt: const Value(null),
          dirty: const Value(false),
        ),
      );
    }
    return ApplyBookResult.applied;
  }

  Future<bool> applyRemoteReadingPosition({
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int charOffset,
    required double percent,
    required bool finished,
  }) async {
    final book = await getBook(bookId);
    if (book == null || book.deletedAt != null) return false;
    final local = await getReadingPosition(bookId);
    if (local != null && local.dirty) return false;
    await db
        .into(db.readingPositions)
        .insertOnConflictUpdate(
          ReadingPositionsCompanion.insert(
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            charOffset: Value(charOffset),
            percent: Value(percent.clamp(0, 1).toDouble()),
            finished: Value(finished),
            updatedAt: _clock(),
            dirty: const Value(false),
          ),
        );
    return true;
  }

  Future<bool> applyRemoteHighlight({
    required String id,
    required String bookId,
    required String chapterId,
    required String paragraphId,
    required int startOffset,
    required int endOffset,
    required String color,
    required DateTime createdAt,
    required DateTime updatedAt,
    DateTime? deletedAt,
  }) async {
    final book = await getBook(bookId);
    if (book == null || book.deletedAt != null) return false;
    final local = await getHighlight(id);
    if (local != null && local.dirty) return false;
    await db
        .into(db.highlights)
        .insertOnConflictUpdate(
          HighlightsCompanion.insert(
            id: id,
            bookId: bookId,
            chapterId: chapterId,
            paragraphId: paragraphId,
            startOffset: startOffset,
            endOffset: endOffset,
            color: Value(color),
            createdAt: createdAt,
            updatedAt: updatedAt,
            deletedAt: Value(deletedAt),
            dirty: const Value(false),
          ),
        );
    return true;
  }

  Future<bool> applyRemoteSettings({
    required String readerJson,
    required String ttsJson,
  }) async {
    final local = await getSettings();
    if (local.dirty) return false;
    final mergedReaderJson = mergeLocalReaderSettings(
      remoteJson: readerJson,
      localJson: local.readerJson,
    );
    await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
      AppSettingsCompanion(
        readerJson: Value(mergedReaderJson),
        ttsJson: Value(ttsJson),
        updatedAt: Value(_clock()),
        dirty: const Value(false),
      ),
    );
    return true;
  }
}
