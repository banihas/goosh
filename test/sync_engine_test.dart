import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/sync/sync_engine.dart';
import 'package:pagevoice/features/sync/sync_gateway.dart';
import 'package:pagevoice/features/tts/pronunciation.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_sync.dart';
import 'support/test_harness.dart';

const _userA = SyncUser(id: 'user-a', email: 'a@example.com');
const _userB = SyncUser(id: 'user-b', email: 'b@example.com');

Future<void> _seedLocalBook(
  TestHarness harness, {
  String hash = 'local-hash',
  String title = 'Local Book',
  bool withCover = true,
}) async {
  final book = simpleBook(
    title: title,
    chaptersToParagraphs: {
      'Chapter One': ['Body paragraph for $title.'],
    },
  );
  await seedSimpleBook(harness, hash: hash, book: book);
  if (withCover) {
    await harness.store.storeCoverBytes(
      Uint8List.fromList([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]),
      hash,
    );
    await harness.repository.setBookCoverPath(
      hash,
      harness.store.coverPathFor(hash),
    );
  }
}

void main() {
  late TestHarness harness;
  late FakeSyncGateway gateway;
  late FakeSyncAuthGateway auth;
  late SyncEngine engine;
  final now = DateTime.utc(2026, 12, 19, 12, 30);

  setUp(() async {
    harness = await TestHarness.create();
    gateway = FakeSyncGateway();
    auth = FakeSyncAuthGateway(currentUser: _userA);
    engine = SyncEngine(
      repository: harness.repository,
      store: harness.store,
      gateway: gateway,
      auth: auth,
      clock: () => now,
    );
    addTearDown(auth.dispose);
  });

  tearDown(() async {
    await harness.dispose();
  });

  test('layout preferences stay device-local across push and pull', () async {
    await harness.repository.saveReaderSettingsJson(
      const ReaderSettings()
          .copyWith(
            theme: ReaderThemeKind.rosePineDawn,
            fontSize: 20,
            pageLayout: ReaderPageLayout.single,
            orientation: ReaderOrientation.vertical,
            fixedToc: true,
          )
          .encode(),
    );
    final first = await engine.syncNow();
    expect(first.pushedSettings, 1);
    final pushed = gateway.pushedSettingsRows.single.readerJson;
    expect(pushed, isNot(contains('pageLayout')));
    expect(pushed, isNot(contains('orientation')));
    expect(pushed, isNot(contains('fixedToc')));
    final pushedDecoded = ReaderSettings.decode(pushed);
    expect(pushedDecoded.theme, ReaderThemeKind.rosePineDawn);
    expect(pushedDecoded.fontSize, 20);
    expect(pushedDecoded.pageLayout, ReaderPageLayout.auto);

    // Remote synced settings apply while local-only layout prefs survive.
    gateway.remoteSettings = RemoteSettings(
      readerJson: const ReaderSettings()
          .copyWith(fontSize: 21, theme: ReaderThemeKind.rosePine)
          .encode(),
      ttsJson: const TtsSettings().encode(),
      updatedAt: now,
    );
    final second = await engine.syncNow();
    expect(second.outcome, SyncOutcome.synced);
    final local = await harness.repository.getSettings();
    final decoded = ReaderSettings.decode(local.readerJson);
    expect(decoded.fontSize, 21);
    expect(decoded.theme, ReaderThemeKind.rosePine);
    expect(decoded.pageLayout, ReaderPageLayout.single);
    expect(decoded.orientation, ReaderOrientation.vertical);
    expect(decoded.fixedToc, isTrue);
  });

  test('audio depth speech settings and pronunciation entries sync in both directions', () async {
    final localSettings = const TtsSettings().copyWith(
      providerId: kSystemTtsProviderId,
      voiceId: 'voice-one',
      speed: 1.5,
      pitch: 1.3,
      pauseMode: NarrationPauseMode.medium,
      secondaryVoiceId: 'voice-two',
      voiceCastMode: VoiceCastMode.paragraph,
      pronunciations: const [
        PronunciationEntry(id: 'p1', source: 'quay', replacement: 'key'),
        PronunciationEntry(
          id: 'p2',
          source: 'New York',
          replacement: 'Noo Yawk',
          enabled: false,
        ),
      ],
    );
    await harness.repository.saveTtsSettingsJson(localSettings.encode());
    final first = await engine.syncNow();
    expect(first.outcome, SyncOutcome.synced);
    expect(first.pushedSettings, 1);
    final pushed = gateway.pushedSettingsRows.single.ttsJson;
    expect(pushed, localSettings.encode());
    expect(pushed.toLowerCase().contains('sk-'), isFalse);
    final pushedDecoded = TtsSettings.decode(pushed);
    expect(pushedDecoded.pitch, 1.3);
    expect(pushedDecoded.pauseMode, NarrationPauseMode.medium);
    expect(pushedDecoded.secondaryVoiceId, 'voice-two');
    expect(pushedDecoded.voiceCastMode, VoiceCastMode.paragraph);
    expect(pushedDecoded.pronunciations, localSettings.pronunciations);
    expect((await harness.repository.getSettings()).dirty, isFalse);

    final remoteSettings = const TtsSettings().copyWith(
      providerId: 'openrouter',
      modelId: 'model-a',
      voiceId: 'alloy',
      pitch: 0.8,
      pauseMode: NarrationPauseMode.long,
      secondaryVoiceId: 'echo',
      voiceCastMode: VoiceCastMode.chapter,
      pronunciations: const [
        PronunciationEntry(id: 'r1', source: 'read', replacement: 'red'),
      ],
    );
    gateway.remoteSettings = RemoteSettings(
      readerJson: const ReaderSettings().encode(),
      ttsJson: remoteSettings.encode(),
      updatedAt: now,
    );
    final second = await engine.syncNow();
    expect(second.outcome, SyncOutcome.synced);
    final local = await harness.repository.getSettings();
    expect(local.dirty, isFalse);
    final decoded = TtsSettings.decode(local.ttsJson);
    expect(decoded, remoteSettings);
    expect(decoded.pitch, 0.8);
    expect(decoded.pauseMode, NarrationPauseMode.long);
    expect(decoded.secondaryVoiceId, 'echo');
    expect(decoded.voiceCastMode, VoiceCastMode.chapter);
    expect(decoded.pronunciations.single.source, 'read');
  });

  test('pushes dirty covers first, clears dirty flags, binds account, and sets lastSyncedAt', () async {
    await _seedLocalBook(harness);
    final paragraphs = await harness.repository.getParagraphs('local-hash');
    await harness.repository.saveReadingPosition(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 4,
      percent: 0.4,
      finished: false,
    );
    final highlight = await harness.repository.addHighlight(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      startOffset: 0,
      endOffset: 6,
    );
    final readerJson = const ReaderSettings().encode();
    final ttsSettings = const TtsSettings().copyWith(
      providerId: 'openrouter',
      modelId: 'model-a',
      voiceId: 'alloy',
      speed: 1.25,
    );
    await harness.repository.saveReaderSettingsJson(readerJson);
    await harness.repository.saveTtsSettingsJson(ttsSettings.encode());

    final result = await engine.syncNow();
    expect(result.outcome, SyncOutcome.synced);
    expect(result.lastSyncedAt, now);
    expect(result.pushedBooks, 1);
    expect(result.pushedReadingPositions, 1);
    expect(result.pushedHighlights, 1);
    expect(result.pushedSettings, 1);

    // Cover upload happens before the book push; all pushes precede pulls.
    final uploadIndex = gateway.callLog.indexOf('uploadCover:local-hash');
    final pushBooksIndex = gateway.callLog.indexWhere(
      (entry) => entry.startsWith('pushBooks:'),
    );
    final pullBooksIndex = gateway.callLog.indexOf('pullBooks');
    expect(uploadIndex, greaterThanOrEqualTo(0));
    expect(pushBooksIndex, greaterThan(uploadIndex));
    expect(pullBooksIndex, greaterThan(pushBooksIndex));
    expect(
      gateway.callLog
          .where((entry) => entry.startsWith('push'))
          .every((entry) => gateway.callLog.indexOf(entry) < pullBooksIndex),
      isTrue,
    );
    expect(gateway.uploadedCoverBooks, ['local-hash']);
    expect(gateway.covers['local-hash'], [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]);

    // Remote rows contain only syncable fields.
    final pushedBook = gateway.remoteBooks['local-hash']!;
    expect(pushedBook.title, 'Local Book');
    expect(pushedBook.author, 'Test Author');
    expect(pushedBook.pageCount, 1);
    expect(pushedBook.sourceFileName, 'Local Book.pdf');
    expect(pushedBook.deletedAt, isNull);
    expect(pushedBook.updatedAt, isNull);
    final pushedPosition = gateway.remotePositions['local-hash']!;
    expect(pushedPosition.chapterId, 'c0001');
    expect(pushedPosition.paragraphId, paragraphs.first.id);
    expect(pushedPosition.charOffset, 4);
    expect(pushedPosition.percent, 0.4);
    expect(pushedPosition.finished, isFalse);
    final pushedHighlight = gateway.remoteHighlights[highlight.id]!;
    expect(pushedHighlight.bookId, 'local-hash');
    expect(pushedHighlight.startOffset, 0);
    expect(pushedHighlight.endOffset, 6);
    expect(pushedHighlight.color, 'yellow');
    expect(pushedHighlight.deletedAt, isNull);

    // Settings JSON contains preferences only, never API keys/tokens.
    expect(gateway.pushedSettingsRows, hasLength(1));
    final pushedSettings = gateway.pushedSettingsRows.single;
    expect(pushedSettings.readerJson, readerJson);
    expect(pushedSettings.ttsJson, ttsSettings.encode());
    for (final forbidden in const [
      'apikey',
      'api_key',
      '"key"',
      'token',
      'secret',
      'sk-',
    ]) {
      expect(pushedSettings.ttsJson.toLowerCase().contains(forbidden), isFalse);
      expect(
        pushedSettings.readerJson.toLowerCase().contains(forbidden),
        isFalse,
      );
      expect(pushedSettings.readerJson.toLowerCase().contains('key'), isFalse);
    }

    expect(await harness.repository.getDirtyBooks(), isEmpty);
    expect(await harness.repository.getDirtyReadingPositions(), isEmpty);
    expect(await harness.repository.getDirtyHighlights(), isEmpty);
    final settingsRow = await harness.repository.getSettings();
    expect(settingsRow.dirty, isFalse);
    final syncState = await harness.repository.getSyncState();
    expect(syncState.userId, _userA.id);
    expect(syncState.boundEmail, _userA.email);
    expect(syncState.lastSyncedAt, now);
    // Local files remain on this device.
    expect(await harness.store.hasPdf('local-hash'), isTrue);
    expect(await harness.store.hasCover('local-hash'), isTrue);
  });

  test('pulls books first, applies dependent rows, downloads metadata covers, and purges tombstones', () async {
    // Local synced artifacts for a book that is tombstoned remotely.
    await _seedLocalBook(harness, hash: 'gone-hash', title: 'Gone Book');
    final goneParagraphs = await harness.repository.getParagraphs('gone-hash');
    await harness.repository.saveReadingPosition(
      bookId: 'gone-hash',
      chapterId: 'c0001',
      paragraphId: goneParagraphs.first.id,
      charOffset: 0,
      percent: 0.2,
      finished: false,
    );
    final goneHighlight = await harness.repository.addHighlight(
      bookId: 'gone-hash',
      chapterId: 'c0001',
      paragraphId: goneParagraphs.first.id,
      startOffset: 0,
      endOffset: 2,
    );
    await harness.repository.clearBooksDirty(['gone-hash']);
    await harness.repository.clearReadingPositionsDirty(['gone-hash']);
    await harness.repository.clearHighlightsDirty([goneHighlight.id]);

    gateway.remoteBooks['remote-hash'] = RemoteBook(
      id: 'remote-hash',
      title: 'Cloud Book',
      author: 'Cloud Author',
      pageCount: 3,
      sourceFileName: 'cloud.pdf',
      addedAt: DateTime.utc(2026, 1, 1),
      lastOpenedAt: DateTime.utc(2026, 1, 2),
      updatedAt: now,
    );
    gateway.remoteBooks['gone-hash'] = RemoteBook(
      id: 'gone-hash',
      title: 'Gone Book',
      author: 'Test Author',
      pageCount: 2,
      sourceFileName: 'Gone Book.pdf',
      addedAt: DateTime.utc(2026, 1, 1),
      deletedAt: DateTime.utc(2026, 1, 3),
      updatedAt: now,
    );
    final remoteCoverBytes = Uint8List.fromList([0x89, 0x50, 0x4E, 0x47]);
    gateway.covers['remote-hash'] = remoteCoverBytes;
    gateway.remotePositions['remote-hash'] = const RemoteReadingPosition(
      bookId: 'remote-hash',
      chapterId: 'c0001',
      paragraphId: 'p000002',
      charOffset: 12,
      percent: 0.5,
      finished: false,
    );
    gateway.remotePositions['gone-hash'] = const RemoteReadingPosition(
      bookId: 'gone-hash',
      chapterId: 'c0001',
      paragraphId: 'p000002',
      charOffset: 0,
      percent: 0.9,
      finished: false,
    );
    final activeHighlight = RemoteHighlight(
      id: 'remote-h1',
      bookId: 'remote-hash',
      chapterId: 'c0001',
      paragraphId: 'p000002',
      startOffset: 0,
      endOffset: 5,
      color: 'yellow',
      createdAt: DateTime.utc(2026, 1, 4),
      updatedAt: now,
    );
    final tombstoneHighlight = RemoteHighlight(
      id: 'remote-h2',
      bookId: 'remote-hash',
      chapterId: 'c0001',
      paragraphId: 'p000002',
      startOffset: 6,
      endOffset: 9,
      color: 'yellow',
      createdAt: DateTime.utc(2026, 1, 4),
      deletedAt: DateTime.utc(2026, 1, 5),
      updatedAt: now,
    );
    gateway.remoteHighlights[activeHighlight.id] = activeHighlight;
    gateway.remoteHighlights[tombstoneHighlight.id] = tombstoneHighlight;
    gateway.remoteHighlights['gone-h1'] = RemoteHighlight(
      id: 'gone-h1',
      bookId: 'gone-hash',
      chapterId: 'c0001',
      paragraphId: 'p000002',
      startOffset: 0,
      endOffset: 4,
      color: 'yellow',
      createdAt: DateTime.utc(2026, 1, 4),
      updatedAt: now,
    );
    final remoteReaderJson = const ReaderSettings()
        .copyWith(fontSize: 20)
        .encode();
    final remoteTtsJson = const TtsSettings()
        .copyWith(
          providerId: 'elevenlabs',
          modelId: 'el-model',
          voiceId: 'voice-1',
          speed: 1.5,
        )
        .encode();
    gateway.remoteSettings = RemoteSettings(
      readerJson: remoteReaderJson,
      ttsJson: remoteTtsJson,
      updatedAt: now,
    );

    final result = await engine.syncNow();
    expect(result.outcome, SyncOutcome.synced);
    expect(result.pulledBooks, 1);
    expect(result.pulledReadingPositions, 1);
    expect(result.pulledHighlights, 2);
    expect(result.downloadedCovers, 1);
    expect(gateway.downloadCoverCalls, ['remote-hash']);

    // Metadata-only cloud book keeps metadata/progress and downloads its cover.
    final cloudBook = await harness.repository.getBook('remote-hash');
    expect(cloudBook, isNotNull);
    expect(cloudBook!.title, 'Cloud Book');
    expect(cloudBook.author, 'Cloud Author');
    expect(cloudBook.localPdfPath, isNull);
    expect(cloudBook.coverPath, harness.store.coverPathFor('remote-hash'));
    expect(await harness.store.hasCover('remote-hash'), isTrue);
    expect(await harness.store.readCoverBytes('remote-hash'), remoteCoverBytes);
    final cloudPosition = await harness.repository.getReadingPosition(
      'remote-hash',
    );
    expect(cloudPosition, isNotNull);
    expect(cloudPosition!.paragraphId, 'p000002');
    expect(cloudPosition.charOffset, 12);
    expect(cloudPosition.percent, 0.5);
    expect(cloudPosition.dirty, isFalse);

    // Active highlight applied; tombstone stored; dependent rows for remotely
    // tombstoned books are skipped.
    final appliedHighlight = await harness.repository.getHighlight('remote-h1');
    expect(appliedHighlight, isNotNull);
    expect(appliedHighlight!.deletedAt, isNull);
    expect(appliedHighlight.dirty, isFalse);
    final storedTombstone = await harness.repository.getHighlight('remote-h2');
    expect(storedTombstone, isNotNull);
    expect(storedTombstone!.deletedAt, isNotNull);
    expect(
      (await harness.repository.watchActiveHighlights('remote-hash').first)
          .map((h) => h.id)
          .toList(),
      ['remote-h1'],
    );
    expect(await harness.repository.getHighlight('gone-h1'), isNull);
    expect(await harness.repository.getReadingPosition('gone-hash'), isNull);

    // Remote tombstone purges local book artifacts.
    expect(await harness.repository.getBook('gone-hash'), isNull);
    expect(await harness.store.hasPdf('gone-hash'), isFalse);
    expect(await harness.store.hasCover('gone-hash'), isFalse);
    expect(await harness.repository.getHighlight(goneHighlight.id), isNull);

    // Remote settings applied when local settings are clean.
    final localSettings = await harness.repository.getSettings();
    expect(localSettings.readerJson, remoteReaderJson);
    expect(localSettings.ttsJson, remoteTtsJson);
    expect(localSettings.dirty, isFalse);
    expect((await harness.repository.getSyncState()).lastSyncedAt, now);
  });

  test('failed push keeps conflicting local rows dirty and a retry pushes local edits', () async {
    await _seedLocalBook(harness, title: 'Local Edited');
    final paragraphs = await harness.repository.getParagraphs('local-hash');
    await harness.repository.saveReadingPosition(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 1,
      percent: 0.1,
      finished: false,
    );
    final highlight = await harness.repository.addHighlight(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      startOffset: 0,
      endOffset: 3,
    );
    await harness.repository.saveTtsSettingsJson(
      const TtsSettings(modelId: 'model-a').encode(),
    );
    gateway.remoteBooks['local-hash'] = RemoteBook(
      id: 'local-hash',
      title: 'Remote Stale',
      author: 'Other',
      pageCount: 1,
      sourceFileName: 'old.pdf',
      addedAt: DateTime.utc(2025, 1, 1),
      updatedAt: now,
    );

    gateway.failPushBooks = true;
    await expectLater(engine.syncNow(), throwsA(isA<Exception>()));
    expect(
      (await harness.repository.getBook('local-hash'))!.title,
      'Local Edited',
    );
    expect(await harness.repository.getDirtyBooks(), hasLength(1));
    expect(await harness.repository.getDirtyReadingPositions(), hasLength(1));
    expect(await harness.repository.getDirtyHighlights(), hasLength(1));
    expect((await harness.repository.getSettings()).dirty, isTrue);
    expect((await harness.repository.getSyncState()).lastSyncedAt, isNull);
    expect(gateway.callLog.contains('pullBooks'), isFalse);
    expect(gateway.remoteBooks['local-hash']!.title, 'Remote Stale');

    gateway.failPushBooks = false;
    final retry = await engine.syncNow();
    expect(retry.outcome, SyncOutcome.synced);
    expect(retry.pushedBooks, 1);
    expect(retry.pushedReadingPositions, 1);
    expect(retry.pushedHighlights, 1);
    expect(retry.pushedSettings, 1);
    expect(
      (await harness.repository.getBook('local-hash'))!.title,
      'Local Edited',
    );
    expect(gateway.remoteBooks['local-hash']!.title, 'Local Edited');
    expect(gateway.remoteHighlights[highlight.id]!.bookId, 'local-hash');
    expect(await harness.repository.getDirtyBooks(), isEmpty);
    expect(await harness.repository.getDirtyReadingPositions(), isEmpty);
    expect(await harness.repository.getDirtyHighlights(), isEmpty);
    expect((await harness.repository.getSettings()).dirty, isFalse);
    expect((await harness.repository.getSyncState()).lastSyncedAt, now);
  });

  test(
    'partial push failure clears succeeded groups and retries the failed group',
    () async {
      await _seedLocalBook(harness);
      final paragraphs = await harness.repository.getParagraphs('local-hash');
      await harness.repository.saveReadingPosition(
        bookId: 'local-hash',
        chapterId: 'c0001',
        paragraphId: paragraphs.first.id,
        charOffset: 2,
        percent: 0.2,
        finished: false,
      );
      await harness.repository.addHighlight(
        bookId: 'local-hash',
        chapterId: 'c0001',
        paragraphId: paragraphs.first.id,
        startOffset: 0,
        endOffset: 3,
      );
      await harness.repository.saveReaderSettingsJson(
        const ReaderSettings().encode(),
      );

      gateway.failPushHighlights = true;
      await expectLater(engine.syncNow(), throwsA(isA<Exception>()));
      expect(await harness.repository.getDirtyBooks(), isEmpty);
      expect(await harness.repository.getDirtyReadingPositions(), isEmpty);
      expect(await harness.repository.getDirtyHighlights(), hasLength(1));
      expect((await harness.repository.getSettings()).dirty, isTrue);
      expect(gateway.remoteHighlights, isEmpty);
      expect(gateway.pushedSettingsRows, isEmpty);

      gateway.failPushHighlights = false;
      final retry = await engine.syncNow();
      expect(retry.pushedBooks, 0);
      expect(retry.pushedReadingPositions, 0);
      expect(retry.pushedHighlights, 1);
      expect(retry.pushedSettings, 1);
      expect(await harness.repository.getDirtyHighlights(), isEmpty);
      expect((await harness.repository.getSettings()).dirty, isFalse);
      expect(gateway.remoteHighlights, hasLength(1));
      expect(gateway.pushedSettingsRows, hasLength(1));
      expect((await harness.repository.getSyncState()).lastSyncedAt, now);
    },
  );

  test('delete everywhere pushes tombstone, purges cloud rows, and tolerates cover deletion failure', () async {
    await _seedLocalBook(harness);
    final paragraphs = await harness.repository.getParagraphs('local-hash');
    final highlight = await harness.repository.addHighlight(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      startOffset: 0,
      endOffset: 4,
    );
    await harness.repository.saveReadingPosition(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 0,
      percent: 0.3,
      finished: false,
    );
    // Simulate cloud rows and a cover already existing on the server.
    gateway.remoteBooks['local-hash'] = RemoteBook(
      id: 'local-hash',
      title: 'Local Book',
      author: 'Test Author',
      pageCount: 2,
      sourceFileName: 'Local Book.pdf',
      addedAt: DateTime.utc(2026, 1, 1),
    );
    gateway.remotePositions['local-hash'] = const RemoteReadingPosition(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: 'p000001',
      charOffset: 0,
      percent: 0.3,
      finished: false,
    );
    gateway.remoteHighlights[highlight.id] = RemoteHighlight(
      id: highlight.id,
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      startOffset: 0,
      endOffset: 4,
      color: 'yellow',
      createdAt: DateTime.utc(2026, 1, 2),
    );
    gateway.covers['local-hash'] = Uint8List.fromList([1, 2, 3]);

    await harness.repository.deleteEverywhere('local-hash');
    final tombstone = await harness.repository.getBook('local-hash');
    expect(tombstone, isNotNull);
    expect(tombstone!.deletedAt, isNotNull);
    expect(tombstone.dirty, isTrue);

    gateway.failDeleteCover = true;
    final result = await engine.syncNow();
    expect(result.outcome, SyncOutcome.synced);
    expect(gateway.deletedContentBooks, ['local-hash']);
    expect(gateway.contentDeletedAfterTombstone, [true]);
    expect(
      gateway.callLog.indexOf('deleteRemoteBookContent:local-hash'),
      greaterThan(
        gateway.callLog.indexWhere((entry) => entry.startsWith('pushBooks:')),
      ),
    );
    expect(gateway.callLog, contains('deleteCover:local-hash'));
    expect(gateway.remotePositions.containsKey('local-hash'), isFalse);
    expect(
      gateway.remoteHighlights.values.where((h) => h.bookId == 'local-hash'),
      isEmpty,
    );
    // Orphaned cover object remains because deletion failed, yet sync finished
    // and the tombstone was pulled back to purge the local row.
    expect(gateway.covers.containsKey('local-hash'), isTrue);
    expect(await harness.repository.getBook('local-hash'), isNull);
    expect(await harness.repository.getDirtyBooks(), isEmpty);
    expect((await harness.repository.getSyncState()).lastSyncedAt, now);
  });

  test('remove from this device keeps cloud progress intact while local artifacts disappear', () async {
    await _seedLocalBook(harness);
    final paragraphs = await harness.repository.getParagraphs('local-hash');
    await harness.repository.saveReadingPosition(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 4,
      percent: 0.4,
      finished: false,
    );
    await engine.syncNow();
    expect(gateway.remotePositions, contains('local-hash'));
    expect(gateway.covers, contains('local-hash'));
    final remotePosition = gateway.remotePositions['local-hash']!;
    final remoteCover = gateway.covers['local-hash']!;

    // "Remove from this device" is local-only: PDF, chapters, paragraphs and
    // local cover cache go away; metadata and synced progress stay.
    await harness.repository.removeLocalBookData('local-hash');
    expect(await harness.store.hasPdf('local-hash'), isFalse);
    expect(await harness.store.hasCover('local-hash'), isFalse);
    expect(await harness.repository.getParagraphs('local-hash'), isEmpty);
    final localBook = await harness.repository.getBook('local-hash');
    expect(localBook, isNotNull);
    expect(localBook!.localPdfPath, isNull);
    expect(localBook.coverPath, isNull);
    expect(localBook.deletedAt, isNull);
    final position = await harness.repository.getReadingPosition('local-hash');
    expect(position, isNotNull);
    expect(position!.percent, 0.4);

    // A later sync never tombstones the cloud records or deletes progress.
    final result = await engine.syncNow();
    expect(result.outcome, SyncOutcome.synced);
    expect(gateway.deletedContentBooks, isEmpty);
    expect(gateway.remotePositions['local-hash'], isNotNull);
    expect(
      gateway.remotePositions['local-hash']!.charOffset,
      remotePosition.charOffset,
    );
    expect(gateway.covers['local-hash'], remoteCover);
    expect(gateway.remoteBooks['local-hash']!.deletedAt, isNull);
    final afterSyncBook = await harness.repository.getBook('local-hash');
    expect(afterSyncBook, isNotNull);
    expect(afterSyncBook!.localPdfPath, isNull);
    expect(afterSyncBook.deletedAt, isNull);
    expect(await harness.store.hasPdf('local-hash'), isFalse);
    expect(
      await harness.repository.getReadingPosition('local-hash'),
      isNotNull,
    );
  });

  test('concurrent sync requests are serialized', () async {
    gateway.pullDelay = const Duration(milliseconds: 30);
    final first = engine.syncNow();
    final second = engine.syncNow();
    final results = await Future.wait([first, second]);
    expect(results.every((r) => r.outcome == SyncOutcome.synced), isTrue);
    expect(gateway.maxConcurrent, 1);
    expect(gateway.callLog.where((e) => e == 'pullBooks').length, 2);
  });

  test('signed-out sync is a no-op; mismatched account is refused without writes', () async {
    await _seedLocalBook(harness);
    auth.currentUser = null;
    final skipped = await engine.syncNow();
    expect(skipped.outcome, SyncOutcome.notSignedIn);
    expect(gateway.callLog, isEmpty);
    expect((await harness.repository.getBook('local-hash'))!.dirty, isTrue);

    await harness.repository.bindSyncUser(
      _userA.id,
      email: 'linked@example.com',
    );
    auth.currentUser = _userB;
    await expectLater(
      engine.syncNow(),
      throwsA(
        isA<SyncAccountMismatchException>().having(
          (error) => error.message,
          'message',
          'Goosh is linked to linked@example.com. Remove local app data to '
              'use another account.',
        ),
      ),
    );
    expect(gateway.callLog, isEmpty);
    final syncState = await harness.repository.getSyncState();
    expect(syncState.userId, _userA.id);
    expect(syncState.boundEmail, 'linked@example.com');
    final localBook = await harness.repository.getBook('local-hash');
    expect(localBook, isNotNull);
    expect(localBook!.title, 'Local Book');
    expect(localBook.dirty, isTrue);
    expect(await harness.repository.getDirtyBooks(), hasLength(1));
  });

  test('sync uploads only syncable data and never device-local rows or secrets', () async {
    await _seedLocalBook(harness, withCover: false);
    final paragraphs = await harness.repository.getParagraphs('local-hash');
    await harness.repository.addBookmark(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 2,
    );
    await harness.repository.addNote(
      bookId: 'local-hash',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      startOffset: 0,
      endOffset: 4,
      content: 'Private local note',
    );
    await harness.repository.addImageHighlight(
      bookId: 'local-hash',
      targetKind: 'page',
      pageNumber: 1,
      left: 0.1,
      top: 0.1,
      width: 0.2,
      height: 0.2,
      note: 'Private region',
    );
    final collection = await harness.repository.createCollection('Local shelf');
    await harness.repository.addBookToCollection(
      collection.id,
      'local-hash',
    );
    await harness.repository.addToReadingQueue('local-hash');
    await harness.repository.saveTtsSettingsJson(
      '{"providerId":"openrouter","modelId":"m","voiceId":"v",'
      '"speed":1.0,"apiKey":"sk-never-upload","token":"tok-never-upload"}',
    );

    final result = await engine.syncNow();
    expect(result.outcome, SyncOutcome.synced);
    expect(gateway.pushedBookBatches.single.single.id, 'local-hash');
    expect(gateway.pushedSettingsRows, hasLength(1));
    final pushedTts = gateway.pushedSettingsRows.single.ttsJson;
    expect(pushedTts, isNot(contains('sk-never-upload')));
    expect(pushedTts, isNot(contains('tok-never-upload')));
    expect(pushedTts.toLowerCase(), isNot(contains('apikey')));
    expect(pushedTts.toLowerCase(), isNot(contains('token')));
    expect(
      gateway.callLog.any(
        (entry) =>
            entry.contains('Note') ||
            entry.contains('Bookmark') ||
            entry.contains('Image') ||
            entry.contains('Collection') ||
            entry.contains('Queue'),
      ),
      isFalse,
    );
    // Device-local data remains intact and local-only after sync.
    expect(await harness.repository.getNotes('local-hash'), hasLength(1));
    expect(await harness.repository.getBookmarks('local-hash'), hasLength(1));
    expect(
      await harness.repository.getImageHighlights('local-hash'),
      hasLength(1),
    );
    expect(await harness.repository.getCollections(), hasLength(1));
    expect(await harness.repository.getReadingQueueBookIds(), ['local-hash']);
    expect(
      (await harness.repository.getAllBooks(includeDeleted: false)).single.dirty,
      isFalse,
    );
  });
}
