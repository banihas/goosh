import 'dart:async';
import 'dart:typed_data';

import 'package:pagevoice/features/sync/sync_auth.dart';
import 'package:pagevoice/features/sync/sync_gateway.dart';

class FakeSyncAuthGateway implements SyncAuthGateway {
  FakeSyncAuthGateway({this.currentUser, this.emitAuthStates = true});

  @override
  SyncUser? currentUser;
  bool emitAuthStates;
  final StreamController<SyncUser?> _states =
      StreamController<SyncUser?>.broadcast();

  final List<String> sentCodeEmails = <String>[];
  final List<String> verifiedEmails = <String>[];
  SyncUser? nextVerifyUser;
  Object? sendError;
  Object? verifyError;
  Object? signOutError;
  int verifyCalls = 0;
  int signOutCalls = 0;

  @override
  Stream<SyncUser?> get authStateChanges => _states.stream;

  void _emit(SyncUser? user) {
    if (emitAuthStates && !_states.isClosed) _states.add(user);
  }

  void setUser(SyncUser? user) {
    currentUser = user;
    _emit(user);
  }

  @override
  Future<void> sendOtp(String email) async {
    final error = sendError;
    if (error != null) throw error;
    sentCodeEmails.add(email);
  }

  @override
  Future<SyncUser> verifyOtp({
    required String email,
    required String code,
  }) async {
    verifyCalls++;
    verifiedEmails.add(email);
    final error = verifyError;
    if (error != null) throw error;
    final user =
        nextVerifyUser ??
        SyncUser(id: 'user-${email.split('@').first}', email: email);
    currentUser = user;
    _emit(user);
    return user;
  }

  @override
  Future<void> signOut() async {
    signOutCalls++;
    final error = signOutError;
    if (error != null) {
      // Even when the server revoke fails, the controller clears local state,
      // mirroring the production gateway's best-effort sign-out.
      throw error;
    }
    currentUser = null;
    _emit(null);
  }

  Future<void> dispose() => _states.close();
}

/// Stateful in-memory server + Storage fake. Push methods upsert into the
/// remote maps so a subsequent pull behaves like the real backend, and every
/// call is wrapped to detect overlapping sync runs.
class FakeSyncGateway implements SyncGateway {
  final Map<String, RemoteBook> remoteBooks = <String, RemoteBook>{};
  final Map<String, RemoteReadingPosition> remotePositions =
      <String, RemoteReadingPosition>{};
  final Map<String, RemoteHighlight> remoteHighlights =
      <String, RemoteHighlight>{};
  RemoteSettings? remoteSettings;
  final Map<String, Uint8List> covers = <String, Uint8List>{};

  final List<String> callLog = <String>[];
  final List<String> deletedContentBooks = <String>[];
  final List<bool> contentDeletedAfterTombstone = <bool>[];
  final List<String> uploadedCoverBooks = <String>[];
  final List<String> downloadCoverCalls = <String>[];
  final List<List<RemoteBook>> pushedBookBatches = <List<RemoteBook>>[];
  final List<List<RemoteReadingPosition>> pushedPositionBatches =
      <List<RemoteReadingPosition>>[];
  final List<List<RemoteHighlight>> pushedHighlightBatches =
      <List<RemoteHighlight>>[];
  final List<RemoteSettings> pushedSettingsRows = <RemoteSettings>[];

  Duration pullDelay = Duration.zero;
  int _active = 0;
  int maxConcurrent = 0;

  bool failUploadCover = false;
  bool failPushBooks = false;
  bool failPushPositions = false;
  bool failPushHighlights = false;
  bool failPushSettings = false;
  bool failPullBooks = false;
  bool failPullPositions = false;
  bool failPullHighlights = false;
  bool failPullSettings = false;
  bool failDeleteContent = false;
  bool failDeleteCover = false;

  Future<T> _track<T>(String label, Future<T> Function() action) async {
    callLog.add(label);
    _active++;
    if (_active > maxConcurrent) maxConcurrent = _active;
    try {
      return await action();
    } finally {
      _active--;
    }
  }

  void _maybeDelay() {
    if (pullDelay > Duration.zero) {
      // The delay is awaited by callers inside _track.
    }
  }

  @override
  Future<void> uploadCover({
    required String bookHash,
    required Uint8List bytes,
  }) {
    return _track('uploadCover:$bookHash', () async {
      if (failUploadCover) throw Exception('uploadCover failed');
      covers[bookHash] = Uint8List.fromList(bytes);
      uploadedCoverBooks.add(bookHash);
    });
  }

  @override
  Future<Uint8List?> downloadCover(String bookHash) {
    return _track('downloadCover:$bookHash', () async {
      downloadCoverCalls.add(bookHash);
      final bytes = covers[bookHash];
      return bytes == null ? null : Uint8List.fromList(bytes);
    });
  }

  @override
  Future<void> deleteCover(String bookHash) {
    return _track('deleteCover:$bookHash', () async {
      if (failDeleteCover) throw Exception('deleteCover failed');
      covers.remove(bookHash);
    });
  }

  @override
  Future<void> pushBooks(List<RemoteBook> books) {
    return _track('pushBooks:${books.map((b) => b.id).join(',')}', () async {
      if (failPushBooks) throw Exception('pushBooks failed');
      pushedBookBatches.add(List<RemoteBook>.unmodifiable(books));
      for (final book in books) {
        remoteBooks[book.id] = book;
      }
    });
  }

  @override
  Future<void> pushReadingPositions(List<RemoteReadingPosition> rows) {
    return _track(
      'pushReadingPositions:${rows.map((r) => r.bookId).join(',')}',
      () async {
        if (failPushPositions) throw Exception('pushReadingPositions failed');
        pushedPositionBatches.add(
          List<RemoteReadingPosition>.unmodifiable(rows),
        );
        for (final row in rows) {
          remotePositions[row.bookId] = row;
        }
      },
    );
  }

  @override
  Future<void> pushHighlights(List<RemoteHighlight> rows) {
    return _track(
      'pushHighlights:${rows.map((r) => r.id).join(',')}',
      () async {
        if (failPushHighlights) throw Exception('pushHighlights failed');
        pushedHighlightBatches.add(List<RemoteHighlight>.unmodifiable(rows));
        for (final row in rows) {
          remoteHighlights[row.id] = row;
        }
      },
    );
  }

  @override
  Future<void> pushSettings(RemoteSettings settings) {
    return _track('pushSettings', () async {
      if (failPushSettings) throw Exception('pushSettings failed');
      pushedSettingsRows.add(settings);
      remoteSettings = settings;
    });
  }

  @override
  Future<List<RemoteBook>> pullBooks() {
    return _track('pullBooks', () async {
      _maybeDelay();
      if (pullDelay > Duration.zero) await Future<void>.delayed(pullDelay);
      if (failPullBooks) throw Exception('pullBooks failed');
      return List<RemoteBook>.of(remoteBooks.values);
    });
  }

  @override
  Future<List<RemoteReadingPosition>> pullReadingPositions() {
    return _track('pullReadingPositions', () async {
      if (failPullPositions) throw Exception('pullReadingPositions failed');
      return List<RemoteReadingPosition>.of(remotePositions.values);
    });
  }

  @override
  Future<List<RemoteHighlight>> pullHighlights() {
    return _track('pullHighlights', () async {
      if (failPullHighlights) throw Exception('pullHighlights failed');
      return List<RemoteHighlight>.of(remoteHighlights.values);
    });
  }

  @override
  Future<RemoteSettings?> pullSettings() {
    return _track('pullSettings', () async {
      if (failPullSettings) throw Exception('pullSettings failed');
      return remoteSettings;
    });
  }

  @override
  Future<void> deleteRemoteBookContent(String bookHash) {
    return _track('deleteRemoteBookContent:$bookHash', () async {
      if (failDeleteContent) throw Exception('deleteRemoteBookContent failed');
      final tombstone = remoteBooks[bookHash]?.deletedAt;
      contentDeletedAfterTombstone.add(tombstone != null);
      deletedContentBooks.add(bookHash);
      remotePositions.remove(bookHash);
      remoteHighlights.removeWhere((_, row) => row.bookId == bookHash);
    });
  }
}
