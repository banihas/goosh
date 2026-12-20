import 'dart:async';
import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:uuid/uuid.dart';

import '../features/extraction/extraction_types.dart';
import '../features/reader/reader_settings.dart';
import 'book_store.dart';
import 'database.dart';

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

  // ---------------------------------------------------------------------------
  // Device-local removal / deletion
  // ---------------------------------------------------------------------------

  /// Removes local PDF, extracted chapters/paragraphs, cover cache, audio cache
  /// and keeps synced metadata + reading progress so the tile becomes
  /// metadata-only. Does not touch cloud records.
  Future<void> removeLocalBookData(String bookId) async {
    final book = await getBook(bookId);
    if (book == null) return;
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
    await _deleteCacheFiles(cacheEntries);
  }

  /// Marks the book deleted (dirty tombstone), clears local content, progress,
  /// highlights and caches. `SyncEngine` later pushes the tombstone and purges
  /// the book's cloud rows and Storage cover.
  Future<void> deleteEverywhere(String bookId) async {
    final book = await getBook(bookId);
    if (book == null) return;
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
    await _deleteCacheFiles(cacheEntries);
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
        db.ttsCacheEntries,
      )..where((t) => t.bookId.equals(bookId))).go();
      await (db.delete(db.books)..where((t) => t.id.equals(bookId))).go();
    });
    await store.deletePdf(bookId);
    await store.deleteCover(bookId);
    await store.deleteFigureImagesForBook(bookId);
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
    await (db.delete(
      db.ttsCacheEntries,
    )..where((t) => t.cacheKey.equals(cacheKey))).go();
  }

  Future<void> clearAllTtsCache() async {
    await db.delete(db.ttsCacheEntries).go();
    await store.clearAllTtsFiles();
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
