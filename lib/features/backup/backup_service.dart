import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../../data/book_repository.dart';
import '../../data/database.dart';
import '../reader/reader_settings.dart';
import '../tts/tts_settings.dart';

const String kBackupFormat = 'goosh.backup';
const int kBackupVersion = 1;

/// Parsed, validated backup payload. Secrets (API keys/tokens) and device-local
/// paths are never read from or written to this model.
@immutable
class BackupData {
  const BackupData({
    required this.exportedAt,
    required this.books,
    required this.readingPositions,
    required this.listeningPositions,
    required this.highlights,
    required this.bookmarks,
    required this.notes,
    required this.imageHighlights,
    required this.collections,
    required this.collectionBooks,
    required this.readingQueue,
    required this.readerJson,
    required this.ttsJson,
    required this.textFilterJson,
    required this.libraryJson,
  });

  final DateTime? exportedAt;
  final List<BackupBook> books;
  final List<BackupReadingPosition> readingPositions;
  final List<BackupListeningPosition> listeningPositions;
  final List<BackupHighlight> highlights;
  final List<BackupBookmark> bookmarks;
  final List<BackupNote> notes;
  final List<BackupImageHighlight> imageHighlights;
  final List<BackupCollection> collections;
  final List<BackupCollectionBook> collectionBooks;
  final List<BackupQueueItem> readingQueue;
  final String? readerJson;
  final String? ttsJson;
  final String? textFilterJson;
  final String? libraryJson;

  int get totalRecords =>
      books.length +
      readingPositions.length +
      listeningPositions.length +
      highlights.length +
      bookmarks.length +
      notes.length +
      imageHighlights.length +
      collections.length +
      collectionBooks.length +
      readingQueue.length;
}

@immutable
class BackupBook {
  const BackupBook({
    required this.id,
    required this.title,
    required this.author,
    required this.pageCount,
    required this.sourceFileName,
    required this.addedAt,
    this.lastOpenedAt,
  });
  final String id;
  final String title;
  final String author;
  final int pageCount;
  final String sourceFileName;
  final DateTime addedAt;
  final DateTime? lastOpenedAt;
}

@immutable
class BackupReadingPosition {
  const BackupReadingPosition({
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.charOffset,
    required this.percent,
    required this.finished,
    required this.updatedAt,
  });
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int charOffset;
  final double percent;
  final bool finished;
  final DateTime updatedAt;
}

@immutable
class BackupListeningPosition {
  const BackupListeningPosition({
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.charOffset,
    required this.percent,
    required this.updatedAt,
  });
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int charOffset;
  final double percent;
  final DateTime updatedAt;
}

@immutable
class BackupHighlight {
  const BackupHighlight({
    required this.id,
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.color,
    required this.createdAt,
    required this.updatedAt,
  });
  final String id;
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final String color;
  final DateTime createdAt;
  final DateTime updatedAt;
}

@immutable
class BackupBookmark {
  const BackupBookmark({
    required this.id,
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.charOffset,
    required this.createdAt,
  });
  final String id;
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int charOffset;
  final DateTime createdAt;
}

@immutable
class BackupNote {
  const BackupNote({
    required this.id,
    required this.bookId,
    required this.chapterId,
    required this.paragraphId,
    required this.startOffset,
    required this.endOffset,
    required this.content,
    required this.createdAt,
    required this.updatedAt,
  });
  final String id;
  final String bookId;
  final String chapterId;
  final String paragraphId;
  final int startOffset;
  final int endOffset;
  final String content;
  final DateTime createdAt;
  final DateTime updatedAt;
}

@immutable
class BackupImageHighlight {
  const BackupImageHighlight({
    required this.id,
    required this.bookId,
    required this.targetKind,
    this.figureId,
    required this.pageNumber,
    required this.left,
    required this.top,
    required this.width,
    required this.height,
    this.note,
    required this.createdAt,
    required this.updatedAt,
  });
  final String id;
  final String bookId;
  final String targetKind;
  final String? figureId;
  final int pageNumber;
  final double left;
  final double top;
  final double width;
  final double height;
  final String? note;
  final DateTime createdAt;
  final DateTime updatedAt;
}

@immutable
class BackupCollection {
  const BackupCollection({
    required this.id,
    required this.name,
    required this.createdAt,
    required this.updatedAt,
  });
  final String id;
  final String name;
  final DateTime createdAt;
  final DateTime updatedAt;
}

@immutable
class BackupCollectionBook {
  const BackupCollectionBook({
    required this.collectionId,
    required this.bookId,
    required this.addedAt,
  });
  final String collectionId;
  final String bookId;
  final DateTime addedAt;
}

@immutable
class BackupQueueItem {
  const BackupQueueItem({
    required this.bookId,
    required this.position,
    required this.addedAt,
  });
  final String bookId;
  final int position;
  final DateTime addedAt;
}

@immutable
class BackupParseResult {
  const BackupParseResult.valid(this.data) : errors = const [];
  const BackupParseResult.invalid(this.errors) : data = null;

  final BackupData? data;
  final List<String> errors;

  bool get isValid => data != null;
}

@immutable
class BackupRestoreSummary {
  const BackupRestoreSummary({
    required this.booksAdded,
    required this.booksUpdated,
    required this.readingPositions,
    required this.listeningPositions,
    required this.highlights,
    required this.bookmarks,
    required this.notes,
    required this.imageHighlights,
    required this.collections,
    required this.collectionBooks,
    required this.readingQueue,
    required this.settingsRestored,
  });

  final int booksAdded;
  final int booksUpdated;
  final int readingPositions;
  final int listeningPositions;
  final int highlights;
  final int bookmarks;
  final int notes;
  final int imageHighlights;
  final int collections;
  final int collectionBooks;
  final int readingQueue;
  final bool settingsRestored;
}

/// Builds a versioned JSON backup from local library metadata, annotations,
/// collections, reading queue, and settings. PDFs, covers, figures, narration
/// caches, thumbnails, sync/account binding, device paths, and credentials are
/// intentionally excluded.
Future<String> exportBackupJson(
  BookRepository repository, {
  DateTime? now,
}) async {
  final db = repository.db;
  final books = await db.select(db.books).get();
  final activeBooks = books.where((book) => book.deletedAt == null).toList();
  final activeBookIds = {for (final book in activeBooks) book.id};

  final reading = await db.select(db.readingPositions).get();
  final listening = await db.select(db.listeningPositions).get();
  final highlights = await db.select(db.highlights).get();
  final bookmarkRows = await db.select(db.bookmarks).get();
  final noteRows = await db.select(db.notes).get();
  final imageRows = await db.select(db.imageHighlights).get();
  final collectionRows = await db.select(db.collections).get();
  final membershipRows = await db.select(db.collectionBooks).get();
  final queueRows = await db.select(db.readingQueueItems).get();
  final settings = await repository.getSettings();

  final collectionIds = {for (final collection in collectionRows) collection.id};

  String date(DateTime value) => value.toUtc().toIso8601String();
  String? dateOrNull(DateTime? value) => value?.toUtc().toIso8601String();

  final payload = <String, dynamic>{
    'format': kBackupFormat,
    'version': kBackupVersion,
    'exportedAt': (now ?? DateTime.now()).toUtc().toIso8601String(),
    'app': 'Goosh',
    'note':
        'Local library metadata, annotations, collections, reading queue, and '
        'settings. PDF files, caches, and API keys are never included.',
    'data': {
      'books': [
        for (final book in activeBooks)
          {
            'id': book.id,
            'title': book.title,
            'author': book.author,
            'pageCount': book.pageCount,
            'sourceFileName': book.sourceFileName,
            'addedAt': date(book.addedAt),
            'lastOpenedAt': dateOrNull(book.lastOpenedAt),
          },
      ],
      'readingPositions': [
        for (final row in reading)
          if (activeBookIds.contains(row.bookId))
            {
              'bookId': row.bookId,
              'chapterId': row.chapterId,
              'paragraphId': row.paragraphId,
              'charOffset': row.charOffset,
              'percent': row.percent,
              'finished': row.finished,
              'updatedAt': date(row.updatedAt),
            },
      ],
      'listeningPositions': [
        for (final row in listening)
          if (activeBookIds.contains(row.bookId))
            {
              'bookId': row.bookId,
              'chapterId': row.chapterId,
              'paragraphId': row.paragraphId,
              'charOffset': row.charOffset,
              'percent': row.percent,
              'updatedAt': date(row.updatedAt),
            },
      ],
      'highlights': [
        for (final row in highlights)
          if (activeBookIds.contains(row.bookId) && row.deletedAt == null)
            {
              'id': row.id,
              'bookId': row.bookId,
              'chapterId': row.chapterId,
              'paragraphId': row.paragraphId,
              'startOffset': row.startOffset,
              'endOffset': row.endOffset,
              'color': row.color,
              'createdAt': date(row.createdAt),
              'updatedAt': date(row.updatedAt),
            },
      ],
      'bookmarks': [
        for (final row in bookmarkRows)
          if (activeBookIds.contains(row.bookId))
            {
              'id': row.id,
              'bookId': row.bookId,
              'chapterId': row.chapterId,
              'paragraphId': row.paragraphId,
              'charOffset': row.charOffset,
              'createdAt': date(row.createdAt),
            },
      ],
      'notes': [
        for (final row in noteRows)
          if (activeBookIds.contains(row.bookId))
            {
              'id': row.id,
              'bookId': row.bookId,
              'chapterId': row.chapterId,
              'paragraphId': row.paragraphId,
              'startOffset': row.startOffset,
              'endOffset': row.endOffset,
              'content': row.content,
              'createdAt': date(row.createdAt),
              'updatedAt': date(row.updatedAt),
            },
      ],
      'imageHighlights': [
        for (final row in imageRows)
          if (activeBookIds.contains(row.bookId))
            {
              'id': row.id,
              'bookId': row.bookId,
              'targetKind': row.targetKind,
              'figureId': row.figureId,
              'pageNumber': row.pageNumber,
              'left': row.left,
              'top': row.top,
              'width': row.width,
              'height': row.height,
              'note': row.note,
              'createdAt': date(row.createdAt),
              'updatedAt': date(row.updatedAt),
            },
      ],
      'collections': [
        for (final row in collectionRows)
          {
            'id': row.id,
            'name': row.name,
            'createdAt': date(row.createdAt),
            'updatedAt': date(row.updatedAt),
          },
      ],
      'collectionBooks': [
        for (final row in membershipRows)
          if (activeBookIds.contains(row.bookId) &&
              collectionIds.contains(row.collectionId))
            {
              'collectionId': row.collectionId,
              'bookId': row.bookId,
              'addedAt': date(row.addedAt),
            },
      ],
      'readingQueue': [
        for (final row in queueRows)
          if (activeBookIds.contains(row.bookId))
            {
              'bookId': row.bookId,
              'position': row.position,
              'addedAt': date(row.addedAt),
            },
      ],
      'settings': {
        'readerJson': _sanitizeJson(settings.readerJson, reader: true),
        'ttsJson': _sanitizeJson(settings.ttsJson, tts: true),
        'textFilterJson': _sanitizeJson(settings.textFilterJson ?? '{}'),
        'libraryJson': _sanitizeJson(settings.libraryJson),
      },
    },
  };
  return const JsonEncoder.withIndent('  ').convert(payload);
}

const Set<String> _sensitiveKeys = {
  'apikey',
  'api_key',
  'key',
  'token',
  'secret',
  'password',
  'authorization',
  'credential',
  'credentials',
};

Object? _stripSensitive(Object? value) {
  if (value is Map) {
    final result = <String, dynamic>{};
    value.forEach((key, item) {
      final name = key.toString();
      if (_sensitiveKeys.contains(name.toLowerCase())) return;
      result[name] = _stripSensitive(item);
    });
    return result;
  }
  if (value is List) return value.map(_stripSensitive).toList();
  return value;
}

String _sanitizeJson(String source, {bool reader = false, bool tts = false}) {
  try {
    final decoded = jsonDecode(source);
    final stripped = _stripSensitive(decoded);
    if (tts && stripped is Map<String, dynamic>) {
      return TtsSettings.fromJson(stripped).encode();
    }
    if (reader && stripped is Map<String, dynamic>) {
      return ReaderSettings.fromJson(stripped).encode();
    }
    if (stripped is Map) {
      return jsonEncode(stripped);
    }
  } catch (_) {
    // Fall through to empty defaults for malformed settings rows.
  }
  if (reader) return ReaderSettings.defaults.encode();
  if (tts) return const TtsSettings().encode();
  return '{}';
}

/// Parses and fully validates a backup file before any local row is changed.
BackupParseResult parseBackupJson(String raw) {
  final errors = <String>[];
  Object? decoded;
  try {
    decoded = jsonDecode(raw);
  } catch (_) {
    return const BackupParseResult.invalid([
      'This file is not valid JSON. Choose a Goosh backup file.',
    ]);
  }
  if (decoded is! Map<String, dynamic>) {
    return const BackupParseResult.invalid([
      'This file is not a Goosh backup.',
    ]);
  }
  if (decoded['format'] != kBackupFormat) {
    return const BackupParseResult.invalid([
      'This file is not a Goosh backup file.',
    ]);
  }
  final version = decoded['version'];
  if (version is! int) {
    return const BackupParseResult.invalid([
      'The backup version is missing or invalid.',
    ]);
  }
  if (version > kBackupVersion || version < 1) {
    return BackupParseResult.invalid([
      'This backup uses version $version. This version of Goosh supports '
          'backup version $kBackupVersion.',
    ]);
  }
  final data = decoded['data'];
  if (data is! Map<String, dynamic>) {
    return const BackupParseResult.invalid([
      'The backup is missing its data section.',
    ]);
  }

  DateTime? parseDate(Object? value, String field, {bool required = true}) {
    if (value == null) {
      if (required) errors.add('$field is missing.');
      return null;
    }
    if (value is! String) {
      errors.add('$field is invalid.');
      return null;
    }
    final parsed = DateTime.tryParse(value);
    if (parsed == null) {
      errors.add('$field is not a valid date.');
      return null;
    }
    return parsed.toUtc();
  }

  String? requireString(
    Map<String, dynamic> map,
    String key,
    String context, {
    bool allowEmpty = false,
    bool nullable = false,
  }) {
    final value = map[key];
    if (value == null) {
      if (nullable) return null;
      errors.add('$context.$key is missing.');
      return null;
    }
    if (value is! String || (!allowEmpty && value.trim().isEmpty)) {
      errors.add('$context.$key is invalid.');
      return null;
    }
    return value;
  }

  int requireInt(
    Map<String, dynamic> map,
    String key,
    String context, {
    int? min,
    int? max,
  }) {
    final value = map[key];
    if (value is! int) {
      errors.add('$context.$key must be a whole number.');
      return 0;
    }
    if ((min != null && value < min) || (max != null && value > max)) {
      errors.add('$context.$key is out of range.');
      return 0;
    }
    return value;
  }

  double requireDouble(
    Map<String, dynamic> map,
    String key,
    String context, {
    double? min,
    double? max,
  }) {
    final value = map[key];
    if (value is! num || value.isNaN || value.isInfinite) {
      errors.add('$context.$key must be a number.');
      return 0;
    }
    final asDouble = value.toDouble();
    if ((min != null && asDouble < min) || (max != null && asDouble > max)) {
      errors.add('$context.$key is out of range.');
      return 0;
    }
    return asDouble;
  }

  List<Map<String, dynamic>> requireList(String key) {
    final value = data[key];
    if (value == null) return const [];
    if (value is! List) {
      errors.add('data.$key must be a list.');
      return const [];
    }
    final result = <Map<String, dynamic>>[];
    for (var i = 0; i < value.length; i++) {
      final item = value[i];
      if (item is! Map<String, dynamic>) {
        errors.add('data.$key[$i] is invalid.');
        continue;
      }
      result.add(item);
    }
    return result;
  }

  final books = <BackupBook>[];
  final bookMaps = requireList('books');
  for (var i = 0; i < bookMaps.length; i++) {
    final map = bookMaps[i];
    final id = requireString(map, 'id', 'books[$i]');
    final title = requireString(map, 'title', 'books[$i]', allowEmpty: true);
    final author = requireString(map, 'author', 'books[$i]', allowEmpty: true);
    final pageCount = requireInt(map, 'pageCount', 'books[$i]', min: 0);
    final source = requireString(
      map,
      'sourceFileName',
      'books[$i]',
      allowEmpty: true,
    );
    final addedAt = parseDate(map['addedAt'], 'books[$i].addedAt');
    final lastOpened = parseDate(
      map['lastOpenedAt'],
      'books[$i].lastOpenedAt',
      required: false,
    );
    if (id != null &&
        title != null &&
        author != null &&
        source != null &&
        addedAt != null) {
      books.add(
        BackupBook(
          id: id,
          title: title.trim().isEmpty ? 'Untitled' : title,
          author: author,
          pageCount: pageCount,
          sourceFileName: source,
          addedAt: addedAt,
          lastOpenedAt: lastOpened,
        ),
      );
    }
  }

  final readingPositions = <BackupReadingPosition>[];
  for (final map in requireList('readingPositions')) {
    final bookId = requireString(map, 'bookId', 'readingPositions');
    final chapterId = requireString(
      map,
      'chapterId',
      'readingPositions',
      allowEmpty: true,
    );
    final paragraphId = requireString(
      map,
      'paragraphId',
      'readingPositions',
      allowEmpty: true,
    );
    final charOffset = requireInt(
      map,
      'charOffset',
      'readingPositions',
      min: 0,
    );
    final percent = requireDouble(
      map,
      'percent',
      'readingPositions',
      min: 0,
      max: 1,
    );
    final finished = map['finished'];
    if (finished is! bool) errors.add('readingPositions.finished is invalid.');
    final updatedAt = parseDate(
      map['updatedAt'],
      'readingPositions.updatedAt',
    );
    if (bookId != null &&
        chapterId != null &&
        paragraphId != null &&
        finished is bool &&
        updatedAt != null) {
      readingPositions.add(
        BackupReadingPosition(
          bookId: bookId,
          chapterId: chapterId,
          paragraphId: paragraphId,
          charOffset: charOffset,
          percent: percent,
          finished: finished,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final listeningPositions = <BackupListeningPosition>[];
  for (final map in requireList('listeningPositions')) {
    final bookId = requireString(map, 'bookId', 'listeningPositions');
    final chapterId = requireString(
      map,
      'chapterId',
      'listeningPositions',
      allowEmpty: true,
    );
    final paragraphId = requireString(
      map,
      'paragraphId',
      'listeningPositions',
      allowEmpty: true,
    );
    final charOffset = requireInt(
      map,
      'charOffset',
      'listeningPositions',
      min: 0,
    );
    final percent = requireDouble(
      map,
      'percent',
      'listeningPositions',
      min: 0,
      max: 1,
    );
    final updatedAt = parseDate(
      map['updatedAt'],
      'listeningPositions.updatedAt',
    );
    if (bookId != null &&
        chapterId != null &&
        paragraphId != null &&
        updatedAt != null) {
      listeningPositions.add(
        BackupListeningPosition(
          bookId: bookId,
          chapterId: chapterId,
          paragraphId: paragraphId,
          charOffset: charOffset,
          percent: percent,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final highlights = <BackupHighlight>[];
  for (final map in requireList('highlights')) {
    final id = requireString(map, 'id', 'highlights');
    final bookId = requireString(map, 'bookId', 'highlights');
    final chapterId = requireString(
      map,
      'chapterId',
      'highlights',
      allowEmpty: true,
    );
    final paragraphId = requireString(
      map,
      'paragraphId',
      'highlights',
      allowEmpty: true,
    );
    final startOffset = requireInt(map, 'startOffset', 'highlights', min: 0);
    final endOffset = requireInt(map, 'endOffset', 'highlights', min: 0);
    if (endOffset < startOffset) {
      errors.add('highlights range is invalid.');
    }
    final color = requireString(map, 'color', 'highlights', allowEmpty: true);
    final createdAt = parseDate(map['createdAt'], 'highlights.createdAt');
    final updatedAt = parseDate(map['updatedAt'], 'highlights.updatedAt');
    if (id != null &&
        bookId != null &&
        chapterId != null &&
        paragraphId != null &&
        color != null &&
        createdAt != null &&
        updatedAt != null &&
        endOffset >= startOffset) {
      highlights.add(
        BackupHighlight(
          id: id,
          bookId: bookId,
          chapterId: chapterId,
          paragraphId: paragraphId,
          startOffset: startOffset,
          endOffset: endOffset,
          color: color.isEmpty ? 'yellow' : color,
          createdAt: createdAt,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final bookmarks = <BackupBookmark>[];
  for (final map in requireList('bookmarks')) {
    final id = requireString(map, 'id', 'bookmarks');
    final bookId = requireString(map, 'bookId', 'bookmarks');
    final chapterId = requireString(
      map,
      'chapterId',
      'bookmarks',
      allowEmpty: true,
    );
    final paragraphId = requireString(
      map,
      'paragraphId',
      'bookmarks',
      allowEmpty: true,
    );
    final charOffset = requireInt(map, 'charOffset', 'bookmarks', min: 0);
    final createdAt = parseDate(map['createdAt'], 'bookmarks.createdAt');
    if (id != null &&
        bookId != null &&
        chapterId != null &&
        paragraphId != null &&
        createdAt != null) {
      bookmarks.add(
        BackupBookmark(
          id: id,
          bookId: bookId,
          chapterId: chapterId,
          paragraphId: paragraphId,
          charOffset: charOffset,
          createdAt: createdAt,
        ),
      );
    }
  }

  final notes = <BackupNote>[];
  for (final map in requireList('notes')) {
    final id = requireString(map, 'id', 'notes');
    final bookId = requireString(map, 'bookId', 'notes');
    final chapterId = requireString(
      map,
      'chapterId',
      'notes',
      allowEmpty: true,
    );
    final paragraphId = requireString(
      map,
      'paragraphId',
      'notes',
      allowEmpty: true,
    );
    final startOffset = requireInt(map, 'startOffset', 'notes', min: 0);
    final endOffset = requireInt(map, 'endOffset', 'notes', min: 0);
    final content = requireString(map, 'content', 'notes');
    final createdAt = parseDate(map['createdAt'], 'notes.createdAt');
    final updatedAt = parseDate(map['updatedAt'], 'notes.updatedAt');
    if (id != null &&
        bookId != null &&
        chapterId != null &&
        paragraphId != null &&
        content != null &&
        createdAt != null &&
        updatedAt != null) {
      notes.add(
        BackupNote(
          id: id,
          bookId: bookId,
          chapterId: chapterId,
          paragraphId: paragraphId,
          startOffset: startOffset,
          endOffset: endOffset,
          content: content,
          createdAt: createdAt,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final imageHighlights = <BackupImageHighlight>[];
  for (final map in requireList('imageHighlights')) {
    final id = requireString(map, 'id', 'imageHighlights');
    final bookId = requireString(map, 'bookId', 'imageHighlights');
    final targetKind = map['targetKind'];
    if (targetKind != 'figure' && targetKind != 'page') {
      errors.add('imageHighlights.targetKind is invalid.');
    }
    final figureId = requireString(
      map,
      'figureId',
      'imageHighlights',
      allowEmpty: true,
      nullable: true,
    );
    final pageNumber = requireInt(
      map,
      'pageNumber',
      'imageHighlights',
      min: 1,
    );
    final left = requireDouble(map, 'left', 'imageHighlights', min: 0, max: 1);
    final top = requireDouble(map, 'top', 'imageHighlights', min: 0, max: 1);
    final width = requireDouble(
      map,
      'width',
      'imageHighlights',
      min: 0,
      max: 1,
    );
    final height = requireDouble(
      map,
      'height',
      'imageHighlights',
      min: 0,
      max: 1,
    );
    if (width <= 0 || height <= 0) {
      errors.add('imageHighlights rectangle is invalid.');
    }
    final note = map['note'];
    if (note != null && note is! String) {
      errors.add('imageHighlights.note is invalid.');
    }
    final createdAt = parseDate(
      map['createdAt'],
      'imageHighlights.createdAt',
    );
    final updatedAt = parseDate(
      map['updatedAt'],
      'imageHighlights.updatedAt',
    );
    if (id != null &&
        bookId != null &&
        (targetKind == 'figure' || targetKind == 'page') &&
        createdAt != null &&
        updatedAt != null &&
        width > 0 &&
        height > 0) {
      imageHighlights.add(
        BackupImageHighlight(
          id: id,
          bookId: bookId,
          targetKind: targetKind as String,
          figureId: figureId,
          pageNumber: pageNumber,
          left: left,
          top: top,
          width: width,
          height: height,
          note: note is String ? note : null,
          createdAt: createdAt,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final collections = <BackupCollection>[];
  for (final map in requireList('collections')) {
    final id = requireString(map, 'id', 'collections');
    final name = requireString(map, 'name', 'collections');
    final createdAt = parseDate(map['createdAt'], 'collections.createdAt');
    final updatedAt = parseDate(map['updatedAt'], 'collections.updatedAt');
    if (id != null && name != null && createdAt != null && updatedAt != null) {
      collections.add(
        BackupCollection(
          id: id,
          name: name,
          createdAt: createdAt,
          updatedAt: updatedAt,
        ),
      );
    }
  }

  final collectionBooks = <BackupCollectionBook>[];
  for (final map in requireList('collectionBooks')) {
    final collectionId = requireString(
      map,
      'collectionId',
      'collectionBooks',
    );
    final bookId = requireString(map, 'bookId', 'collectionBooks');
    final addedAt = parseDate(map['addedAt'], 'collectionBooks.addedAt');
    if (collectionId != null && bookId != null && addedAt != null) {
      collectionBooks.add(
        BackupCollectionBook(
          collectionId: collectionId,
          bookId: bookId,
          addedAt: addedAt,
        ),
      );
    }
  }

  final readingQueue = <BackupQueueItem>[];
  for (final map in requireList('readingQueue')) {
    final bookId = requireString(map, 'bookId', 'readingQueue');
    final position = requireInt(map, 'position', 'readingQueue', min: 0);
    final addedAt = parseDate(map['addedAt'], 'readingQueue.addedAt');
    if (bookId != null && addedAt != null) {
      readingQueue.add(
        BackupQueueItem(
          bookId: bookId,
          position: position,
          addedAt: addedAt,
        ),
      );
    }
  }

  String? parseSettingsJson(String key, {bool reader = false, bool tts = false}) {
    final settings = data['settings'];
    if (settings is! Map<String, dynamic>) return null;
    final value = settings[key];
    if (value == null) return null;
    if (value is! String) {
      errors.add('settings.$key is invalid.');
      return null;
    }
    try {
      final decoded = jsonDecode(value);
      if (decoded is! Map) {
        errors.add('settings.$key must be a JSON object.');
        return null;
      }
      final stripped = _stripSensitive(decoded);
      if (tts && stripped is Map<String, dynamic>) {
        return TtsSettings.fromJson(stripped).encode();
      }
      if (reader && stripped is Map<String, dynamic>) {
        return ReaderSettings.fromJson(stripped).encode();
      }
      return jsonEncode(stripped);
    } catch (_) {
      errors.add('settings.$key is not valid JSON.');
      return null;
    }
  }

  final readerJson = parseSettingsJson('readerJson', reader: true);
  final ttsJson = parseSettingsJson('ttsJson', tts: true);
  final textFilterJson = parseSettingsJson('textFilterJson');
  final libraryJson = parseSettingsJson('libraryJson');
  final exportedAt = parseDate(
    decoded['exportedAt'],
    'exportedAt',
    required: false,
  );

  if (errors.isNotEmpty) {
    return BackupParseResult.invalid([...errors]);
  }
  return BackupParseResult.valid(
    BackupData(
      exportedAt: exportedAt,
      books: books,
      readingPositions: readingPositions,
      listeningPositions: listeningPositions,
      highlights: highlights,
      bookmarks: bookmarks,
      notes: notes,
      imageHighlights: imageHighlights,
      collections: collections,
      collectionBooks: collectionBooks,
      readingQueue: readingQueue,
      readerJson: readerJson,
      ttsJson: ttsJson,
      textFilterJson: textFilterJson,
      libraryJson: libraryJson,
    ),
  );
}

/// Applies a validated backup atomically. Existing books keep their local PDF
/// and cover paths; missing books are added as metadata-only rows. Any database
/// error rolls the whole restore back so existing data stays intact.
Future<BackupRestoreSummary> restoreBackup(
  BookRepository repository,
  BackupData data, {
  DateTime? now,
}) async {
  final db = repository.db;
  final timestamp = (now ?? DateTime.now()).toUtc();
  var booksAdded = 0;
  var booksUpdated = 0;

  await db.transaction(() async {
    for (final book in data.books) {
      final existing = await repository.getBook(book.id);
      if (existing == null) {
        await db
            .into(db.books)
            .insert(
              BooksCompanion.insert(
                id: book.id,
                title: book.title,
                author: book.author,
                pageCount: book.pageCount,
                sourceFileName: book.sourceFileName,
                extractionVersion: const Value(0),
                addedAt: book.addedAt,
                lastOpenedAt: Value(book.lastOpenedAt),
                dirty: const Value(true),
              ),
            );
        booksAdded++;
      } else {
        await (db.update(db.books)..where((t) => t.id.equals(book.id))).write(
          BooksCompanion(
            title: Value(book.title),
            author: Value(book.author),
            pageCount: Value(book.pageCount),
            sourceFileName: Value(book.sourceFileName),
            addedAt: Value(book.addedAt),
            lastOpenedAt: Value(book.lastOpenedAt),
            deletedAt: const Value(null),
            dirty: const Value(true),
          ),
        );
        booksUpdated++;
      }
    }

    final activeBookIds = <String>{
      for (final row in await db.select(db.books).get())
        if (row.deletedAt == null) row.id,
    };

    for (final row in data.readingPositions) {
      if (!activeBookIds.contains(row.bookId)) continue;
      await db
          .into(db.readingPositions)
          .insertOnConflictUpdate(
            ReadingPositionsCompanion.insert(
              bookId: row.bookId,
              chapterId: row.chapterId,
              paragraphId: row.paragraphId,
              charOffset: Value(row.charOffset),
              percent: Value(row.percent.clamp(0.0, 1.0).toDouble()),
              finished: Value(row.finished),
              updatedAt: row.updatedAt,
              dirty: const Value(true),
            ),
          );
    }

    for (final row in data.listeningPositions) {
      if (!activeBookIds.contains(row.bookId)) continue;
      await db
          .into(db.listeningPositions)
          .insertOnConflictUpdate(
            ListeningPositionsCompanion.insert(
              bookId: row.bookId,
              chapterId: row.chapterId,
              paragraphId: row.paragraphId,
              charOffset: Value(row.charOffset),
              percent: Value(row.percent.clamp(0.0, 1.0).toDouble()),
              updatedAt: row.updatedAt,
            ),
          );
    }

    for (final row in data.highlights) {
      if (!activeBookIds.contains(row.bookId)) continue;
      await db
          .into(db.highlights)
          .insertOnConflictUpdate(
            HighlightsCompanion.insert(
              id: row.id,
              bookId: row.bookId,
              chapterId: row.chapterId,
              paragraphId: row.paragraphId,
              startOffset: row.startOffset,
              endOffset: row.endOffset,
              color: Value(row.color),
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
              deletedAt: const Value(null),
              dirty: const Value(true),
            ),
          );
    }

    for (final row in data.bookmarks) {
      if (!activeBookIds.contains(row.bookId)) continue;
      await db
          .into(db.bookmarks)
          .insertOnConflictUpdate(
            BookmarksCompanion.insert(
              id: row.id,
              bookId: row.bookId,
              chapterId: row.chapterId,
              paragraphId: row.paragraphId,
              charOffset: Value(row.charOffset),
              createdAt: row.createdAt,
            ),
          );
    }

    for (final row in data.notes) {
      if (!activeBookIds.contains(row.bookId)) continue;
      await db
          .into(db.notes)
          .insertOnConflictUpdate(
            NotesCompanion.insert(
              id: row.id,
              bookId: row.bookId,
              chapterId: row.chapterId,
              paragraphId: row.paragraphId,
              startOffset: Value(row.startOffset),
              endOffset: Value(row.endOffset),
              content: row.content,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
            ),
          );
    }

    for (final row in data.imageHighlights) {
      if (!activeBookIds.contains(row.bookId)) continue;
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

    for (final row in data.collections) {
      await db
          .into(db.collections)
          .insertOnConflictUpdate(
            CollectionsCompanion.insert(
              id: row.id,
              name: row.name,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
            ),
          );
    }

    final collectionIds = <String>{
      for (final row in await db.select(db.collections).get()) row.id,
    };
    for (final row in data.collectionBooks) {
      if (!collectionIds.contains(row.collectionId) ||
          !activeBookIds.contains(row.bookId)) {
        continue;
      }
      await db
          .into(db.collectionBooks)
          .insert(
            CollectionBooksCompanion.insert(
              collectionId: row.collectionId,
              bookId: row.bookId,
              addedAt: row.addedAt,
            ),
            mode: InsertMode.insertOrIgnore,
          );
    }

    // Replace queue order with the backup order for existing books, then keep
    // any local-only queued books at the end so nothing is silently lost.
    final localQueue = await repository.getReadingQueue();
    final backupSorted = [...data.readingQueue]
      ..sort((a, b) => a.position.compareTo(b.position));
    final merged = <String>[];
    final seen = <String>{};
    for (final row in backupSorted) {
      if (activeBookIds.contains(row.bookId) && seen.add(row.bookId)) {
        merged.add(row.bookId);
      }
    }
    for (final row in localQueue) {
      if (activeBookIds.contains(row.bookId) && seen.add(row.bookId)) {
        merged.add(row.bookId);
      }
    }
    await db.delete(db.readingQueueItems).go();
    for (var i = 0; i < merged.length; i++) {
      final backupRow = backupSorted
          .where((row) => row.bookId == merged[i])
          .firstOrNull;
      final localRow = localQueue
          .where((row) => row.bookId == merged[i])
          .firstOrNull;
      await db
          .into(db.readingQueueItems)
          .insert(
            ReadingQueueItemsCompanion.insert(
              bookId: merged[i],
              position: i,
              addedAt:
                  backupRow?.addedAt ??
                  localRow?.addedAt ??
                  timestamp,
            ),
          );
    }

    final hasSettings =
        data.readerJson != null ||
        data.ttsJson != null ||
        data.textFilterJson != null ||
        data.libraryJson != null;
    if (hasSettings) {
      final current = await repository.getSettings();
      await (db.update(db.appSettings)..where((t) => t.id.equals(1))).write(
        AppSettingsCompanion(
          readerJson: Value(data.readerJson ?? current.readerJson),
          ttsJson: Value(data.ttsJson ?? current.ttsJson),
          textFilterJson: Value(
            data.textFilterJson ?? current.textFilterJson,
          ),
          libraryJson: Value(data.libraryJson ?? current.libraryJson),
          updatedAt: Value(timestamp),
          dirty: const Value(true),
        ),
      );
    }
  });

  repository.notifyLocalMutation();
  return BackupRestoreSummary(
    booksAdded: booksAdded,
    booksUpdated: booksUpdated,
    readingPositions: data.readingPositions.length,
    listeningPositions: data.listeningPositions.length,
    highlights: data.highlights.length,
    bookmarks: data.bookmarks.length,
    notes: data.notes.length,
    imageHighlights: data.imageHighlights.length,
    collections: data.collections.length,
    collectionBooks: data.collectionBooks.length,
    readingQueue: data.readingQueue.length,
    settingsRestored: data.readerJson != null ||
        data.ttsJson != null ||
        data.textFilterJson != null ||
        data.libraryJson != null,
  );
}

/// Generates a stable file name for a backup download/share.
String backupFileName(DateTime at) {
  final local = at.toLocal();
  String two(int v) => v.toString().padLeft(2, '0');
  return 'goosh-backup-${local.year}${two(local.month)}${two(local.day)}-'
      '${two(local.hour)}${two(local.minute)}${two(local.second)}.json';
}

/// Small helper so UI callers can turn backup JSON into UTF-8 bytes.
Uint8List backupJsonBytes(String json) => Uint8List.fromList(utf8.encode(json));
