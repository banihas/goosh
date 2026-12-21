import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../data/book_repository.dart';
import '../../data/book_store.dart';
import '../reader/reader_settings.dart';
import '../tts/tts_settings.dart';
import 'sync_auth.dart';
import 'sync_gateway.dart';

enum SyncOutcome { synced, notSignedIn }

@immutable
class SyncResult {
  const SyncResult({
    required this.outcome,
    this.lastSyncedAt,
    this.pushedBooks = 0,
    this.pushedReadingPositions = 0,
    this.pushedHighlights = 0,
    this.pushedSettings = 0,
    this.pulledBooks = 0,
    this.pulledReadingPositions = 0,
    this.pulledHighlights = 0,
    this.downloadedCovers = 0,
    this.conflicts = 0,
  });

  const SyncResult.notSignedIn()
    : outcome = SyncOutcome.notSignedIn,
      lastSyncedAt = null,
      pushedBooks = 0,
      pushedReadingPositions = 0,
      pushedHighlights = 0,
      pushedSettings = 0,
      pulledBooks = 0,
      pulledReadingPositions = 0,
      pulledHighlights = 0,
      downloadedCovers = 0,
      conflicts = 0;

  final SyncOutcome outcome;
  final DateTime? lastSyncedAt;
  final int pushedBooks;
  final int pushedReadingPositions;
  final int pushedHighlights;
  final int pushedSettings;
  final int pulledBooks;
  final int pulledReadingPositions;
  final int pulledHighlights;
  final int downloadedCovers;

  /// Number of remote rows skipped because the matching local row still had
  /// unsynced edits (local wins; the next sync pushes the local version).
  final int conflicts;
}

/// Push-before-pull sync engine over [SyncGateway].
///
/// Local SQLite is the source of truth. Every sync runs serially:
/// 1. upload covers for dirty books that have a local cover;
/// 2. push dirty books, reading progress, highlights (including tombstones),
///    and settings — clearing dirty flags only after each group succeeds;
///    tombstoned books additionally purge their cloud progress/highlights and
///    best-effort cover object after the tombstone push;
/// 3. pull books first, then progress/highlights for non-tombstoned books, then
///    settings, applying remote rows unless the local row is still dirty;
/// 4. download covers for metadata-only remote books;
/// 5. remember `lastSyncedAt`.
class SyncEngine {
  SyncEngine({
    required this.repository,
    required this.store,
    required this.gateway,
    required this.auth,
    DateTime Function()? clock,
  }) : _clock = clock ?? (() => DateTime.now().toUtc());

  final BookRepository repository;
  final BookStore store;
  final SyncGateway gateway;
  final SyncAuthGateway auth;
  final DateTime Function() _clock;

  Future<void> _tail = Future<void>.value();

  /// Runs one sync after any previously queued sync completes. Concurrent
  /// callers are serialized; a failed run still allows later runs to proceed.
  Future<SyncResult> syncNow() {
    final completer = Completer<SyncResult>();
    _tail = _tail.then((_) async {
      try {
        final result = await _syncOnce();
        if (!completer.isCompleted) completer.complete(result);
      } catch (error, stackTrace) {
        if (!completer.isCompleted) {
          completer.completeError(error, stackTrace);
        }
      }
    });
    return completer.future;
  }

  Future<SyncResult> _syncOnce() async {
    final user = auth.currentUser;
    if (user == null) return const SyncResult.notSignedIn();

    final syncState = await repository.getSyncState();
    if (syncState.userId != null && syncState.userId != user.id) {
      final linked =
          (syncState.boundEmail != null && syncState.boundEmail!.isNotEmpty)
          ? syncState.boundEmail!
          : user.email;
      throw SyncAccountMismatchException(
        'Goosh is linked to $linked. Remove local app data to use another '
        'account.',
      );
    }
    if (syncState.userId == null) {
      await repository.bindSyncUser(user.id, email: user.email);
    }

    // (1) Upload covers for dirty books that have a cover on this device.
    final dirtyBooks = await repository.getDirtyBooks();
    for (final book in dirtyBooks) {
      if (book.deletedAt != null) continue;
      if (!await store.hasCover(book.id)) continue;
      final bytes = await store.readCoverBytes(book.id);
      if (bytes == null || bytes.isEmpty) continue;
      await gateway.uploadCover(bookHash: book.id, bytes: bytes);
    }

    // (2) Push dirty rows, clearing dirty flags only after each group succeeds.
    var pushedBooks = 0;
    if (dirtyBooks.isNotEmpty) {
      await gateway.pushBooks([
        for (final book in dirtyBooks)
          RemoteBook(
            id: book.id,
            title: book.title,
            author: book.author,
            pageCount: book.pageCount,
            sourceFileName: book.sourceFileName,
            addedAt: book.addedAt,
            lastOpenedAt: book.lastOpenedAt,
            deletedAt: book.deletedAt,
          ),
      ]);
      final tombstones = [
        for (final book in dirtyBooks)
          if (book.deletedAt != null) book,
      ];
      for (final book in tombstones) {
        await gateway.deleteRemoteBookContent(book.id);
        try {
          await gateway.deleteCover(book.id);
        } catch (_) {
          // Cover deletion is best-effort; an orphaned object never blocks sync.
        }
      }
      await repository.clearBooksDirty(dirtyBooks.map((book) => book.id));
      pushedBooks = dirtyBooks.length;
    }

    var pushedPositions = 0;
    final dirtyPositions = await repository.getDirtyReadingPositions();
    if (dirtyPositions.isNotEmpty) {
      await gateway.pushReadingPositions([
        for (final row in dirtyPositions)
          RemoteReadingPosition(
            bookId: row.bookId,
            chapterId: row.chapterId,
            paragraphId: row.paragraphId,
            charOffset: row.charOffset,
            percent: row.percent,
            finished: row.finished,
          ),
      ]);
      await repository.clearReadingPositionsDirty(
        dirtyPositions.map((row) => row.bookId),
      );
      pushedPositions = dirtyPositions.length;
    }

    var pushedHighlights = 0;
    final dirtyHighlights = await repository.getDirtyHighlights();
    if (dirtyHighlights.isNotEmpty) {
      await gateway.pushHighlights([
        for (final highlight in dirtyHighlights)
          RemoteHighlight(
            id: highlight.id,
            bookId: highlight.bookId,
            chapterId: highlight.chapterId,
            paragraphId: highlight.paragraphId,
            startOffset: highlight.startOffset,
            endOffset: highlight.endOffset,
            color: highlight.color,
            createdAt: highlight.createdAt,
            deletedAt: highlight.deletedAt,
          ),
      ]);
      await repository.clearHighlightsDirty(
        dirtyHighlights.map((highlight) => highlight.id),
      );
      pushedHighlights = dirtyHighlights.length;
    }

    var pushedSettings = 0;
    final settingsRow = await repository.getSettings();
    if (settingsRow.dirty) {
      await gateway.pushSettings(
        RemoteSettings(
          readerJson: stripLocalOnlyReaderSettings(settingsRow.readerJson),
          ttsJson: TtsSettings.decode(settingsRow.ttsJson).encode(),
        ),
      );
      await repository.clearSettingsDirty();
      pushedSettings = 1;
    }

    // (3) Pull: books first, then dependent progress/highlights and settings.
    var pulledBooks = 0;
    var pulledPositions = 0;
    var pulledHighlights = 0;
    var downloadedCovers = 0;
    var conflicts = 0;
    final tombstonedBooks = <String>{};

    final remoteBooks = await gateway.pullBooks();
    for (final remote in remoteBooks) {
      if (remote.deletedAt != null) tombstonedBooks.add(remote.id);
      final result = await repository.applyRemoteBook(
        id: remote.id,
        title: remote.title,
        author: remote.author,
        pageCount: remote.pageCount,
        sourceFileName: remote.sourceFileName,
        addedAt: remote.addedAt,
        lastOpenedAt: remote.lastOpenedAt,
        deletedAt: remote.deletedAt,
      );
      if (result == ApplyBookResult.skippedDirty) conflicts++;
      if (remote.deletedAt != null) {
        if (result != ApplyBookResult.skippedDirty) {
          // Remote tombstone already purged local artifacts via applyRemoteBook.
          await store.deleteCover(remote.id);
        }
        continue;
      }
      if (result == ApplyBookResult.applied) {
        pulledBooks++;
        final local = await repository.getBook(remote.id);
        if (local != null && local.localPdfPath == null) {
          final coverBytes = await gateway.downloadCover(remote.id);
          if (coverBytes != null && coverBytes.isNotEmpty) {
            final coverPath = await store.storeCoverBytes(
              coverBytes,
              remote.id,
            );
            await repository.setBookCoverPath(remote.id, coverPath);
            downloadedCovers++;
          }
        }
      }
    }

    final remotePositions = await gateway.pullReadingPositions();
    for (final row in remotePositions) {
      if (tombstonedBooks.contains(row.bookId)) continue;
      final localPosition = await repository.getReadingPosition(row.bookId);
      if (localPosition != null && localPosition.dirty) conflicts++;
      final applied = await repository.applyRemoteReadingPosition(
        bookId: row.bookId,
        chapterId: row.chapterId,
        paragraphId: row.paragraphId,
        charOffset: row.charOffset,
        percent: row.percent,
        finished: row.finished,
      );
      if (applied) pulledPositions++;
    }

    final remoteHighlights = await gateway.pullHighlights();
    for (final row in remoteHighlights) {
      if (tombstonedBooks.contains(row.bookId)) continue;
      final localHighlight = await repository.getHighlight(row.id);
      if (localHighlight != null && localHighlight.dirty) conflicts++;
      final applied = await repository.applyRemoteHighlight(
        id: row.id,
        bookId: row.bookId,
        chapterId: row.chapterId,
        paragraphId: row.paragraphId,
        startOffset: row.startOffset,
        endOffset: row.endOffset,
        color: row.color,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? row.createdAt,
        deletedAt: row.deletedAt,
      );
      if (applied) pulledHighlights++;
    }

    final remoteSettings = await gateway.pullSettings();
    if (remoteSettings != null) {
      final localSettings = await repository.getSettings();
      if (localSettings.dirty) {
        conflicts++;
      } else {
        await repository.applyRemoteSettings(
          readerJson: stripLocalOnlyReaderSettings(remoteSettings.readerJson),
          ttsJson: TtsSettings.decode(remoteSettings.ttsJson).encode(),
        );
      }
    }

    final syncedAt = _clock().toUtc();
    await repository.setLastSyncedAt(syncedAt);
    return SyncResult(
      outcome: SyncOutcome.synced,
      lastSyncedAt: syncedAt,
      pushedBooks: pushedBooks,
      pushedReadingPositions: pushedPositions,
      pushedHighlights: pushedHighlights,
      pushedSettings: pushedSettings,
      pulledBooks: pulledBooks,
      pulledReadingPositions: pulledPositions,
      pulledHighlights: pulledHighlights,
      downloadedCovers: downloadedCovers,
      conflicts: conflicts,
    );
  }
}
