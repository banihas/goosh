import 'dart:typed_data';

import 'sync_models.dart';

export 'sync_models.dart';

/// Cloud data and cover-storage contract used by [SyncEngine]. Production uses
/// [SupabaseSyncGateway] over Supabase; tests use an in-memory fake.
///
/// Implementations must scope every operation to the currently authenticated
/// user and must never receive API keys or device-local file paths.
abstract interface class SyncGateway {
  /// Uploads (overwriting) a book cover JPEG to the user's private folder.
  Future<void> uploadCover({
    required String bookHash,
    required Uint8List bytes,
  });

  /// Downloads a book cover JPEG, returning null when the object is absent.
  Future<Uint8List?> downloadCover(String bookHash);

  /// Best-effort cover object deletion. Callers also guard this call.
  Future<void> deleteCover(String bookHash);

  Future<void> pushBooks(List<RemoteBook> books);
  Future<void> pushReadingPositions(List<RemoteReadingPosition> rows);
  Future<void> pushHighlights(List<RemoteHighlight> rows);
  Future<void> pushSettings(RemoteSettings settings);

  Future<List<RemoteBook>> pullBooks();
  Future<List<RemoteReadingPosition>> pullReadingPositions();
  Future<List<RemoteHighlight>> pullHighlights();
  Future<RemoteSettings?> pullSettings();

  /// Deletes remote reading progress and highlight rows for a tombstoned book
  /// after its `books.deleted_at` tombstone push succeeds.
  Future<void> deleteRemoteBookContent(String bookHash);
}
