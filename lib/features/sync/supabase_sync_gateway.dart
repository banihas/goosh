import 'dart:typed_data';

import 'package:supabase_flutter/supabase_flutter.dart';

import 'sync_gateway.dart';

/// Supabase/PostgREST + Storage implementation of [SyncGateway].
///
/// Every row includes `user_id = auth.uid()` and RLS enforces ownership. The
/// server trigger owns `updated_at`, so clients never send it. API keys and
/// device-local paths are never part of any payload by construction.
class SupabaseSyncGateway implements SyncGateway {
  SupabaseSyncGateway(this._client);

  final SupabaseClient _client;

  static const _coverBucket = 'book-covers';

  String get _userId {
    final id = _client.auth.currentUser?.id;
    if (id == null || id.isEmpty) {
      throw const SyncException('Sign in to sync your library.');
    }
    return id;
  }

  String _coverPath(String bookHash) => '$_userId/$bookHash.jpg';

  @override
  Future<void> uploadCover({
    required String bookHash,
    required Uint8List bytes,
  }) async {
    await _client.storage
        .from(_coverBucket)
        .uploadBinary(
          _coverPath(bookHash),
          bytes,
          fileOptions: const FileOptions(
            upsert: true,
            contentType: 'image/jpeg',
          ),
        );
  }

  @override
  Future<Uint8List?> downloadCover(String bookHash) async {
    try {
      final bytes = await _client.storage
          .from(_coverBucket)
          .download(_coverPath(bookHash));
      return Uint8List.fromList(bytes);
    } on StorageException catch (error) {
      final status = error.statusCode;
      if (status == '404' || status == '400' || status == '403') {
        return null;
      }
      throw SyncException('Could not download a book cover from sync.');
    }
  }

  @override
  Future<void> deleteCover(String bookHash) async {
    try {
      await _client.storage.from(_coverBucket).remove([_coverPath(bookHash)]);
    } catch (_) {
      // Best-effort by contract: orphaned objects do not block sync.
    }
  }

  @override
  Future<void> pushBooks(List<RemoteBook> books) async {
    if (books.isEmpty) return;
    final userId = _userId;
    final rows = [
      for (final book in books)
        {
          'user_id': userId,
          'book_hash': book.id,
          'title': book.title,
          'author': book.author,
          'page_count': book.pageCount,
          'source_file_name': book.sourceFileName,
          'added_at': book.addedAt.toUtc().toIso8601String(),
          'last_opened_at': book.lastOpenedAt?.toUtc().toIso8601String(),
          'deleted_at': book.deletedAt?.toUtc().toIso8601String(),
        },
    ];
    await _client.from('books').upsert(rows, onConflict: 'user_id,book_hash');
  }

  @override
  Future<void> pushReadingPositions(List<RemoteReadingPosition> rows) async {
    if (rows.isEmpty) return;
    final userId = _userId;
    final payload = [
      for (final row in rows)
        {
          'user_id': userId,
          'book_hash': row.bookId,
          'chapter_id': row.chapterId,
          'paragraph_id': row.paragraphId,
          'char_offset': row.charOffset,
          'percent': row.percent.clamp(0.0, 1.0),
          'finished': row.finished,
        },
    ];
    await _client
        .from('reading_progress')
        .upsert(payload, onConflict: 'user_id,book_hash');
  }

  @override
  Future<void> pushHighlights(List<RemoteHighlight> rows) async {
    if (rows.isEmpty) return;
    final userId = _userId;
    final payload = [
      for (final row in rows)
        {
          'user_id': userId,
          'id': row.id,
          'book_hash': row.bookId,
          'chapter_id': row.chapterId,
          'paragraph_id': row.paragraphId,
          'start_offset': row.startOffset,
          'end_offset': row.endOffset,
          'color': row.color,
          'created_at': row.createdAt.toUtc().toIso8601String(),
          'deleted_at': row.deletedAt?.toUtc().toIso8601String(),
        },
    ];
    await _client.from('highlights').upsert(payload, onConflict: 'user_id,id');
  }

  @override
  Future<void> pushSettings(RemoteSettings settings) async {
    final userId = _userId;
    final payload = {
      'user_id': userId,
      'reader_json': settings.readerJson,
      'tts_json': settings.ttsJson,
    };
    await _client.from('user_settings').upsert(payload, onConflict: 'user_id');
  }

  @override
  Future<List<RemoteBook>> pullBooks() async {
    final rows = await _client.from('books').select().eq('user_id', _userId);
    return [
      for (final row in rows)
        RemoteBook(
          id: row['book_hash'] as String,
          title: row['title'] as String? ?? '',
          author: row['author'] as String? ?? '',
          pageCount: (row['page_count'] as num?)?.toInt() ?? 0,
          sourceFileName: row['source_file_name'] as String? ?? '',
          addedAt:
              _date(row['added_at']) ??
              DateTime.fromMillisecondsSinceEpoch(0, isUtc: true),
          lastOpenedAt: _date(row['last_opened_at']),
          deletedAt: _date(row['deleted_at']),
          updatedAt: _date(row['updated_at']),
        ),
    ];
  }

  @override
  Future<List<RemoteReadingPosition>> pullReadingPositions() async {
    final rows = await _client
        .from('reading_progress')
        .select()
        .eq('user_id', _userId);
    return [
      for (final row in rows)
        RemoteReadingPosition(
          bookId: row['book_hash'] as String,
          chapterId: row['chapter_id'] as String? ?? '',
          paragraphId: row['paragraph_id'] as String? ?? '',
          charOffset: (row['char_offset'] as num?)?.toInt() ?? 0,
          percent: (row['percent'] as num?)?.toDouble() ?? 0,
          finished: row['finished'] == true,
          updatedAt: _date(row['updated_at']),
        ),
    ];
  }

  @override
  Future<List<RemoteHighlight>> pullHighlights() async {
    final rows = await _client
        .from('highlights')
        .select()
        .eq('user_id', _userId);
    return [
      for (final row in rows)
        RemoteHighlight(
          id: row['id'] as String,
          bookId: row['book_hash'] as String,
          chapterId: row['chapter_id'] as String? ?? '',
          paragraphId: row['paragraph_id'] as String? ?? '',
          startOffset: (row['start_offset'] as num?)?.toInt() ?? 0,
          endOffset: (row['end_offset'] as num?)?.toInt() ?? 0,
          color: row['color'] as String? ?? 'yellow',
          createdAt:
              _date(row['created_at']) ??
              DateTime.fromMillisecondsSinceEpoch(0, isUtc: true),
          deletedAt: _date(row['deleted_at']),
          updatedAt: _date(row['updated_at']),
        ),
    ];
  }

  @override
  Future<RemoteSettings?> pullSettings() async {
    final rows = await _client
        .from('user_settings')
        .select()
        .eq('user_id', _userId)
        .limit(1);
    if (rows.isEmpty) return null;
    final row = rows.first;
    return RemoteSettings(
      readerJson: row['reader_json'] as String? ?? '{}',
      ttsJson: row['tts_json'] as String? ?? '{}',
      updatedAt: _date(row['updated_at']),
    );
  }

  @override
  Future<void> deleteRemoteBookContent(String bookHash) async {
    final userId = _userId;
    await _client
        .from('reading_progress')
        .delete()
        .eq('user_id', userId)
        .eq('book_hash', bookHash);
    await _client
        .from('highlights')
        .delete()
        .eq('user_id', userId)
        .eq('book_hash', bookHash);
  }

  static DateTime? _date(Object? value) {
    if (value == null) return null;
    if (value is DateTime) return value.toUtc();
    if (value is String && value.isNotEmpty) {
      return DateTime.tryParse(value)?.toUtc();
    }
    return null;
  }
}
