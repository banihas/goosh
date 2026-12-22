import 'package:drift/drift.dart';
import 'package:drift_flutter/drift_flutter.dart';

import 'database_location_io.dart'
    if (dart.library.js_interop) 'database_location_web.dart'
    as db_location;

part 'database.g.dart';

/// Syncable book metadata. Device-local columns: [localPdfPath], [coverPath],
/// [extractionVersion] and [dirty] are never uploaded to Supabase.
@DataClassName('Book')
class Books extends Table {
  TextColumn get id => text()();
  TextColumn get title => text()();
  TextColumn get author => text()();
  IntColumn get pageCount => integer()();
  TextColumn get sourceFileName => text()();
  TextColumn get localPdfPath => text().nullable()();
  TextColumn get coverPath => text().nullable()();
  IntColumn get extractionVersion => integer().withDefault(const Constant(1))();
  DateTimeColumn get addedAt => dateTime()();
  DateTimeColumn get lastOpenedAt => dateTime().nullable()();
  DateTimeColumn get deletedAt => dateTime().nullable()();
  BoolColumn get dirty => boolean().withDefault(const Constant(false))();

  @override
  Set<Column> get primaryKey => {id};
}

@DataClassName('Chapter')
class Chapters extends Table {
  TextColumn get bookId => text()();
  TextColumn get id => text()();
  TextColumn get title => text()();
  IntColumn get orderIndex => integer()();
  IntColumn get startPage => integer()();

  @override
  Set<Column> get primaryKey => {bookId, id};
}

@DataClassName('TocEntry')
class TocEntries extends Table {
  TextColumn get bookId => text()();
  TextColumn get id => text()();
  TextColumn get parentId => text().nullable()();
  TextColumn get title => text()();
  IntColumn get depth => integer()();
  IntColumn get orderIndex => integer()();
  TextColumn get targetChapterId => text()();
  TextColumn get targetParagraphId => text()();

  @override
  Set<Column> get primaryKey => {bookId, id};
}

@DataClassName('Paragraph')
class Paragraphs extends Table {
  TextColumn get bookId => text()();
  TextColumn get id => text()();
  TextColumn get chapterId => text()();
  IntColumn get orderIndex => integer()();
  TextColumn get kind => text()();
  // SQL column is named `text`; the Dart getter avoids Table.text().
  TextColumn get content => text().named('text')();
  IntColumn get sourcePage => integer()();

  @override
  Set<Column> get primaryKey => {bookId, id};
}

@DataClassName('ReadingPosition')
class ReadingPositions extends Table {
  TextColumn get bookId => text()();
  TextColumn get chapterId => text()();
  TextColumn get paragraphId => text()();
  IntColumn get charOffset => integer().withDefault(const Constant(0))();
  RealColumn get percent => real().withDefault(const Constant(0))();
  BoolColumn get finished => boolean().withDefault(const Constant(false))();
  DateTimeColumn get updatedAt => dateTime()();
  BoolColumn get dirty => boolean().withDefault(const Constant(false))();

  @override
  Set<Column> get primaryKey => {bookId};
}

/// Device-local listening position/anchor, kept separate from the reading
/// position so reading ahead and listening ahead never overwrite each other.
/// Existing persisted reading positions seed it once on first open (migration).
/// Never uploaded to Supabase; sync compatibility is preserved by leaving the
/// table outside the sync gateway/engine.
@DataClassName('ListeningPosition')
class ListeningPositions extends Table {
  TextColumn get bookId => text()();
  TextColumn get chapterId => text()();
  TextColumn get paragraphId => text()();
  IntColumn get charOffset => integer().withDefault(const Constant(0))();
  RealColumn get percent => real().withDefault(const Constant(0))();
  DateTimeColumn get updatedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {bookId};
}

@DataClassName('Highlight')
class Highlights extends Table {
  TextColumn get id => text()();
  TextColumn get bookId => text()();
  TextColumn get chapterId => text()();
  TextColumn get paragraphId => text()();
  IntColumn get startOffset => integer()();
  IntColumn get endOffset => integer()();
  TextColumn get color => text().withDefault(const Constant('yellow'))();
  DateTimeColumn get createdAt => dateTime()();
  DateTimeColumn get updatedAt => dateTime()();
  DateTimeColumn get deletedAt => dateTime().nullable()();
  BoolColumn get dirty => boolean().withDefault(const Constant(false))();

  @override
  Set<Column> get primaryKey => {id};
}

/// Device-local reader bookmarks anchored to paragraph + character offset.
/// Kept separate from the reading position, listening position, and
/// highlights; never uploaded to Supabase.
@DataClassName('BookBookmark')
class Bookmarks extends Table {
  TextColumn get id => text()();
  TextColumn get bookId => text()();
  TextColumn get chapterId => text()();
  TextColumn get paragraphId => text()();
  IntColumn get charOffset => integer().withDefault(const Constant(0))();
  DateTimeColumn get createdAt => dateTime()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Device-local reader notes anchored to a sentence/selection or paragraph
/// (`startOffset == endOffset == 0` means the whole paragraph). Never uploaded
/// to Supabase; documented as a device-local limit.
@DataClassName('Note')
class Notes extends Table {
  TextColumn get id => text()();
  TextColumn get bookId => text()();
  TextColumn get chapterId => text()();
  TextColumn get paragraphId => text()();
  IntColumn get startOffset => integer().withDefault(const Constant(0))();
  IntColumn get endOffset => integer().withDefault(const Constant(0))();
  TextColumn get content => text().named('body')();
  DateTimeColumn get createdAt => dateTime()();
  DateTimeColumn get updatedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {id};
}

@DataClassName('ParagraphLayoutRow')
class ParagraphLayouts extends Table {
  TextColumn get bookId => text()();
  TextColumn get paragraphId => text()();
  TextColumn get layoutJson => text().withDefault(const Constant('{}'))();

  @override
  Set<Column> get primaryKey => {bookId, paragraphId};
}

/// Device-local inline figure elements and captions associations. Image bytes
/// live in the BookStore, never in Supabase.
@DataClassName('Figure')
class Figures extends Table {
  TextColumn get bookId => text()();
  TextColumn get id => text()();
  TextColumn get chapterId => text()();
  IntColumn get orderIndex => integer()();
  TextColumn get beforeParagraphId => text().nullable()();
  IntColumn get sourcePage => integer()();
  RealColumn get left => real()();
  RealColumn get top => real()();
  RealColumn get width => real()();
  RealColumn get height => real()();
  IntColumn get intrinsicWidth => integer()();
  IntColumn get intrinsicHeight => integer()();
  TextColumn get kind => text()();
  TextColumn get imagePath => text().nullable()();
  TextColumn get label => text()();
  TextColumn get captionParagraphId => text().nullable()();
  TextColumn get structuralJson => text().withDefault(const Constant('{}'))();

  @override
  Set<Column> get primaryKey => {bookId, id};
}

@DataClassName('AppSettingsRow')
class AppSettings extends Table {
  IntColumn get id => integer()();
  TextColumn get readerJson => text().withDefault(const Constant('{}'))();
  TextColumn get ttsJson => text().withDefault(const Constant('{}'))();
  TextColumn get textFilterJson => text().nullable()();

  /// Device-local library sort/filter preferences; never synced.
  TextColumn get libraryJson => text().withDefault(const Constant('{}'))();

  /// Device-local update-check preferences (last check time, skipped version).
  TextColumn get updateJson => text().withDefault(const Constant('{}'))();
  DateTimeColumn get updatedAt => dateTime()();
  BoolColumn get dirty => boolean().withDefault(const Constant(false))();

  @override
  Set<Column> get primaryKey => {id};
}

@DataClassName('TtsCacheEntry')
class TtsCacheEntries extends Table {
  TextColumn get cacheKey => text()();
  TextColumn get bookId => text()();
  TextColumn get providerId => text()();
  TextColumn get modelId => text()();
  TextColumn get voiceId => text()();
  TextColumn get relativeAudioPath => text()();
  TextColumn get relativeAlignmentPath => text().nullable()();
  IntColumn get bytes => integer()();
  DateTimeColumn get createdAt => dateTime()();

  @override
  Set<Column> get primaryKey => {cacheKey};
}

/// Device-local sync bookkeeping (first bound account, last sync time, and
/// one-time onboarding markers). Never uploaded to Supabase.
@DataClassName('SyncStateRow')
class SyncState extends Table {
  IntColumn get id => integer()();
  TextColumn get userId => text().nullable()();
  TextColumn get boundEmail => text().nullable()();
  DateTimeColumn get lastSyncedAt => dateTime().nullable()();
  BoolColumn get samplePdfSeeded =>
      boolean().withDefault(const Constant(false))();

  @override
  Set<Column> get primaryKey => {id};
}

/// Device-local image/figure/page-region highlights. Rectangles are normalized
/// 0..1 within the figure or page. Never uploaded to Supabase; documented as a
/// device-local limit.
@DataClassName('ImageHighlight')
class ImageHighlights extends Table {
  TextColumn get id => text()();
  TextColumn get bookId => text()();
  TextColumn get targetKind => text()();
  TextColumn get figureId => text().nullable()();
  IntColumn get pageNumber => integer().withDefault(const Constant(1))();
  RealColumn get left => real()();
  RealColumn get top => real()();
  RealColumn get width => real()();
  RealColumn get height => real()();
  TextColumn get note => text().nullable()();
  DateTimeColumn get createdAt => dateTime()();
  DateTimeColumn get updatedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Device-local library collections/tags. Device-local only; never uploaded to
/// Supabase.
@DataClassName('Collection')
class Collections extends Table {
  TextColumn get id => text()();
  TextColumn get name => text()();
  DateTimeColumn get createdAt => dateTime()();
  DateTimeColumn get updatedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {id};
}

/// Device-local book membership in a collection. Rows are removed when either
/// the collection or the book is deleted/purged.
@DataClassName('CollectionBook')
class CollectionBooks extends Table {
  TextColumn get collectionId => text()();
  TextColumn get bookId => text()();
  DateTimeColumn get addedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {collectionId, bookId};
}

/// Device-local ordered reading queue (want-to-read / up-next). Position is a
/// zero-based contiguous order maintained by the repository.
@DataClassName('ReadingQueueItem')
class ReadingQueueItems extends Table {
  TextColumn get bookId => text()();
  IntColumn get position => integer()();
  DateTimeColumn get addedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {bookId};
}

@DriftDatabase(
  tables: [
    Books,
    Chapters,
    TocEntries,
    Paragraphs,
    ReadingPositions,
    ListeningPositions,
    Highlights,
    AppSettings,
    ParagraphLayouts,
    Figures,
    TtsCacheEntries,
    SyncState,
    Bookmarks,
    Notes,
    ImageHighlights,
    Collections,
    CollectionBooks,
    ReadingQueueItems,
  ],
)
class AppDatabase extends _$AppDatabase {
  AppDatabase(super.executor);

  /// Opens the local database: SQLite in the Android application support
  /// directory, or WasmDatabase backed by IndexedDB/OPFS on the web.
  AppDatabase.open()
    : super(
        driftDatabase(
          name: 'pagevoice',
          web: DriftWebOptions(
            sqlite3Wasm: Uri.parse('sqlite3.wasm'),
            driftWorker: Uri.parse('drift_worker.js'),
          ),
          native: DriftNativeOptions(
            databaseDirectory: db_location.databaseDirectoryPath,
          ),
        ),
      );

  @override
  DriftDatabaseOptions get options =>
      const DriftDatabaseOptions(storeDateTimeAsText: true);

  @override
  int get schemaVersion => 8;

  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (migrator) async {
      await migrator.createAll();
    },
    onUpgrade: (migrator, from, to) async {
      if (from < 2) {
        await migrator.addColumn(syncState, syncState.boundEmail);
      }
      if (from < 3) {
        await migrator.addColumn(appSettings, appSettings.textFilterJson);
        await migrator.createTable(paragraphLayouts);
        await migrator.createTable(figures);
      }
      if (from < 4) {
        await migrator.addColumn(syncState, syncState.samplePdfSeeded);
      }
      if (from < 5) {
        await migrator.createTable(listeningPositions);
      }
      if (from < 6) {
        await migrator.addColumn(appSettings, appSettings.libraryJson);
        await migrator.createTable(bookmarks);
        await migrator.createTable(notes);
      }
      if (from < 7) {
        await migrator.createTable(imageHighlights);
        await migrator.createTable(collections);
        await migrator.createTable(collectionBooks);
        await migrator.createTable(readingQueueItems);
      }
      if (from < 8) {
        await migrator.addColumn(appSettings, appSettings.updateJson);
      }
    },
  );
}
