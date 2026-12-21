import 'dart:async';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/data/book_repository.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/data/memory_book_store.dart';
import 'package:pagevoice/features/sync/network_status.dart';
import 'package:pagevoice/features/sync/sync_controller.dart'
    show networkStatusProvider;
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/offline_downloads.dart';
import 'package:pagevoice/features/tts/pronunciation.dart';
import 'package:pagevoice/features/tts/speech_settings_controller.dart';
import 'package:pagevoice/features/tts/tts_cache.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/test_harness.dart';

class _FakeNetworkStatus implements NetworkStatus {
  bool online = true;

  @override
  bool get isOnline => online;

  @override
  Stream<bool> get changes => const Stream<bool>.empty();

  @override
  void dispose() {}
}

class _DownloadProvider implements TtsProvider {
  @override
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];
  final List<String?> synthesizedVoices = <String?>[];
  Completer<void>? gate;
  int gateOnCall = 0;
  final Map<String, Object> failOnText = {};
  CharacterTiming Function(String text)? handlerTiming;
  int calls = 0;

  @override
  Future<List<TtsModel>> models(String apiKey) async => const [
    TtsModel(
      id: 'model-a',
      name: 'Model A',
      supportedVoices: [
        TtsVoice(id: 'alloy', name: 'Alloy'),
        TtsVoice(id: 'echo', name: 'Echo'),
      ],
    ),
  ];

  @override
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async =>
      model.supportedVoices;

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    calls++;
    synthesized.add(text);
    synthesizedVoices.add(voice?.id);
    final failure = failOnText[text];
    if (failure != null) throw failure;
    final activeGate = gate;
    if (activeGate != null && (gateOnCall == 0 || calls == gateOnCall)) {
      await activeGate.future;
    }
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([8, text.length & 0xFF, 6]),
      timing: handlerTiming?.call(text),
    );
  }
}

TtsSettings _cloudSettings({List<PronunciationEntry> pronunciations = const []}) {
  return TtsSettings(
    providerId: 'openrouter',
    modelId: 'model-a',
    voiceId: 'alloy',
    pronunciations: pronunciations,
  );
}

const _model = TtsModel(
  id: 'model-a',
  name: 'Model A',
  supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
);
const _primaryVoice = TtsVoice(id: 'alloy', name: 'Alloy');

Future<OfflineDownloadRequest> _requestFor(
  TestHarness harness,
  String bookId, {
  TtsSettings? settings,
  String? chapterId,
  String bookTitle = 'Offline Book',
}) async {
  final segments = await loadNarrationSegmentsForBook(
    harness.repository,
    bookId,
    chapterId: chapterId,
  );
  return buildOfflineDownloadRequest(
    bookId: bookId,
    bookTitle: bookTitle,
    scopeLabel: chapterId == null ? 'Entire book' : 'Chapter',
    chapterId: chapterId,
    settings: settings ?? _cloudSettings(),
    model: _model,
    primaryVoice: _primaryVoice,
    secondaryVoice: null,
    segments: segments,
  );
}

Future<void> waitFor(
  bool Function() condition, {
  String reason = 'condition',
  Duration timeout = const Duration(seconds: 3),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

ProviderContainer _container(
  TestHarness harness,
  _FakeNetworkStatus network,
) {
  final container = ProviderContainer(
    overrides: harness.overrides(
      extra: [networkStatusProvider.overrideWithValue(network)],
    ),
  );
  addTearDown(container.dispose);
  return container;
}

Future<void> _seedTwoBooks(TestHarness harness) async {
  await seedSimpleBook(
    harness,
    hash: 'book-1',
    book: simpleBook(
      title: 'Offline Book',
      chaptersToParagraphs: {
        'Chapter One': [
          'First sentence. Second sentence.',
          'Second paragraph.',
        ],
        'Chapter Two': ['Third paragraph.'],
      },
    ),
  );
  await seedSimpleBook(
    harness,
    hash: 'book-2',
    book: simpleBook(
      title: 'Other Book',
      chaptersToParagraphs: {
        'Only Chapter': ['Other book sentence.'],
      },
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('request estimates clips and spoken characters with pronunciation', () async {
    final harness = await TestHarness.create();
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    final allSegments = await loadNarrationSegmentsForBook(
      harness.repository,
      'book-1',
    );
    expect(allSegments.length, greaterThan(2));
    const entries = [
      PronunciationEntry(
        id: 'p1',
        source: 'paragraph',
        replacement: 'paragraphh',
      ),
    ];
    final request = await _requestFor(
      harness,
      'book-1',
      settings: _cloudSettings(pronunciations: entries),
    );
    expect(request.segments, hasLength(allSegments.length));
    expect(
      request.totalCharacters,
      allSegments.fold<int>(
        0,
        (sum, segment) =>
            sum + pronounceText(segment.text, entries).text.length,
      ),
    );
    expect(
      request.totalCharacters,
      greaterThan(
        allSegments.fold<int>(0, (sum, s) => sum + s.text.length),
      ),
    );
    final chapterOnly = await _requestFor(
      harness,
      'book-1',
      chapterId: 'c0002',
    );
    expect(
      chapterOnly.segments,
      hasLength(allSegments.where((s) => s.chapterId == 'c0002').length),
    );
    expect(chapterOnly.segments.every((s) => s.chapterId == 'c0002'), isTrue);
  });

  test('controller downloads clips, accounts per book, and plays offline without network', () async {
    final network = _FakeNetworkStatus();
    final provider = _DownloadProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
      isOnline: () => network.online,
    );
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final container = _container(harness, network);
    final controller = container.read(offlineDownloadControllerProvider.notifier);
    final request = await _requestFor(harness, 'book-1');
    final clipCount = request.segments.length;
    expect(clipCount, greaterThan(2));

    await controller.start(request);
    final job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.completed);
    expect(job.processedClips, clipCount);
    expect(job.synthesizedClips, clipCount);
    expect(job.cachedClips, 0);
    expect(provider.synthesized, [for (final s in request.segments) s.text]);
    expect(await harness.repository.totalTtsCacheBytes(), greaterThan(0));
    final usage = await harness.repository.ttsCacheUsageByBook();
    expect(usage.single.bookTitle, 'Offline Book');
    expect(usage.single.clipCount, clipCount);

    // Go offline: downloaded clips play from cache with no provider calls.
    network.online = false;
    final callsAfterDownload = provider.calls;
    final engine = harness.engine;
    await engine.start(
      bookId: 'book-1',
      bookTitle: 'Offline Book',
      segments: request.segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: _model,
      voice: _primaryVoice,
    );
    await waitFor(
      () => engine.state.status == NarrationStatus.playing,
      reason: 'offline cached playback',
    );
    expect(provider.calls, callsAfterDownload);
    final audio = harness.audioBackend as FakeNarrationAudioBackend;
    audio.completeSegment();
    await waitFor(
      () =>
          engine.state.segmentIndex == 1 &&
          engine.state.status == NarrationStatus.playing,
      reason: 'second cached clip offline',
    );
    expect(provider.calls, callsAfterDownload);
    await engine.stop();

    // Uncached text fails cleanly offline without calling the provider.
    const uncachedText = 'This passage was not downloaded.';
    final uncached = TtsSegment(
      id: 'px:0-${uncachedText.length}',
      paragraphId: 'px',
      chapterId: 'c9',
      chapterTitle: 'Extra',
      sourcePage: 1,
      startOffset: 0,
      endOffset: uncachedText.length,
      text: uncachedText,
    );
    await engine.start(
      bookId: 'book-1',
      bookTitle: 'Offline Book',
      segments: [uncached],
      startIndex: 0,
      providerId: 'openrouter',
      model: _model,
      voice: _primaryVoice,
    );
    await waitFor(
      () => engine.state.status == NarrationStatus.error,
      reason: 'uncached offline error',
    );
    expect(provider.calls, callsAfterDownload);
    expect(engine.state.errorMessage, contains('offline'));
    expect(engine.state.errorMessage, contains('not downloaded'));
    await engine.stop();
  });

  test('controller refuses offline/system/missing-key starts without provider billing', () async {
    final network = _FakeNetworkStatus();
    final provider = _DownloadProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    final container = _container(harness, network);
    final controller = container.read(offlineDownloadControllerProvider.notifier);
    final request = await _requestFor(harness, 'book-1');

    // Missing key.
    await controller.start(request);
    var job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.failed);
    expect(job.errorMessage, contains('API key'));
    expect(provider.calls, 0);

    // Offline.
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    network.online = false;
    await controller.start(request);
    job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.failed);
    expect(job.errorMessage, contains('Connect to the internet'));
    expect(provider.calls, 0);

    // System provider needs no downloads.
    network.online = true;
    final systemRequest = buildOfflineDownloadRequest(
      bookId: 'book-1',
      bookTitle: 'Offline Book',
      scopeLabel: 'Entire book',
      chapterId: null,
      settings: const TtsSettings(providerId: kSystemTtsProviderId),
      model: const TtsModel(id: 'system', name: 'Device speech'),
      primaryVoice: null,
      secondaryVoice: null,
      segments: request.segments,
    );
    await controller.start(systemRequest);
    job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.failed);
    expect(job.errorMessage, contains('already work offline'));
    expect(provider.calls, 0);
  });

  test('cancel stops the queue and retry reuses cached clips', () async {
    final network = _FakeNetworkStatus();
    final provider = _DownloadProvider();
    final gate = Completer<void>();
    provider.gate = gate;
    provider.gateOnCall = 2;
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final container = _container(harness, network);
    final controller = container.read(offlineDownloadControllerProvider.notifier);
    final request = await _requestFor(harness, 'book-1');
    final clipCount = request.segments.length;
    expect(clipCount, greaterThan(2));

    final run = controller.start(request);
    await waitFor(
      () => provider.calls == 2,
      reason: 'second clip in flight',
    );
    await waitFor(
      () =>
          container.read(offlineDownloadControllerProvider).job?.processedClips ==
          1,
      reason: 'first clip processed',
    );
    controller.cancel();
    var job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.cancelled);
    gate.complete();
    await run;
    job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.cancelled);
    expect(job.processedClips, 1);

    // Retry reuses the cached clip(s) and finishes the queue.
    await controller.retry();
    job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.completed);
    expect(job.processedClips, clipCount);
    expect(job.cachedClips, greaterThanOrEqualTo(1));
    final entries = await harness.repository.getTtsCacheEntries();
    expect(entries, hasLength(clipCount));
  });

  test('failure leaves no partial cache row/file and retry completes', () async {
    final network = _FakeNetworkStatus();
    final provider = _DownloadProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final container = _container(harness, network);
    final controller = container.read(offlineDownloadControllerProvider.notifier);
    final request = await _requestFor(harness, 'book-1');
    final clipCount = request.segments.length;
    final failingSegment = request.segments[1];
    provider.failOnText[failingSegment.text] =
        const TtsProviderException('Provider refused the request.');

    await controller.start(request);
    var job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.failed);
    expect(job.errorMessage, 'Provider refused the request.');
    expect(job.processedClips, 1);
    final entries = await harness.repository.getTtsCacheEntries();
    expect(entries, hasLength(1));
    final failedKey = ttsCacheKey(
      providerId: 'openrouter',
      modelId: 'model-a',
      voiceId: 'alloy',
      text: failingSegment.text,
    );
    expect(await harness.repository.getTtsCacheEntry(failedKey), isNull);
    expect(
      (await harness.store.readTtsAudioBytes(
        harness.store.relativeTtsAudioPath('openrouter', failedKey),
      )),
      isNull,
    );

    provider.failOnText.clear();
    await controller.retry();
    job = container.read(offlineDownloadControllerProvider).job!;
    expect(job.status, OfflineDownloadStatus.completed);
    expect(job.processedClips, clipCount);
    expect(job.cachedClips, greaterThanOrEqualTo(1));
    expect(
      await harness.repository.getTtsCacheEntries(),
      hasLength(clipCount),
    );
  });

  test('storage failure mid-synthesis cleans up audio and alignment blobs', () async {
    final store = _FailingAlignmentStore();
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(() async {
      await store.close();
      await db.close();
    });
    final repository = BookRepository(db: db, store: store);
    final cache = TtsCache(repository: repository, store: store);
    final provider = _DownloadProvider();
    const text = 'Alignment cleanup.';
    final segment = TtsSegment(
      id: 'p1:0-${text.length}',
      paragraphId: 'p1',
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      sourcePage: 1,
      startOffset: 0,
      endOffset: text.length,
      text: text,
    );
    final key = ttsCacheKey(
      providerId: 'openrouter',
      modelId: 'model-a',
      voiceId: '',
      text: text,
    );
    provider.handlerTiming = (t) => CharacterTiming(
      characters: t.split(''),
      startMs: [for (var i = 0; i < t.length; i++) i * 10],
      endMs: [for (var i = 0; i < t.length; i++) i * 10 + 10],
    );
    await expectLater(
      cache.synthesizeAndStore(
        bookId: 'book',
        provider: provider,
        apiKey: 'sk-test',
        model: _model,
        voice: null,
        segment: segment,
        cacheKey: key,
      ),
      throwsA(isA<StateError>()),
    );
    expect(await repository.getTtsCacheEntry(key), isNull);
    expect(store.blobs.keys.where((k) => k.startsWith('tts/')), isEmpty);
  });

  test('per-book cache summary, removal, clear, and orphan pruning', () async {
    final network = _FakeNetworkStatus();
    final harness = await TestHarness.create();
    addTearDown(harness.dispose);
    await _seedTwoBooks(harness);
    final container = _container(harness, network);
    final speech = container.read(speechSettingsControllerProvider.notifier);

    Future<TtsCacheEntry> seed(
      String key,
      String bookId,
      int bytes, {
      String? alignment,
    }) async {
      final store = harness.store;
      final audio = await store.storeTtsAudioBytes(
        'openrouter',
        key,
        Uint8List(bytes),
      );
      String? alignmentPath;
      if (alignment != null) {
        alignmentPath = await store.storeTtsAlignmentBytes(
          'openrouter',
          key,
          Uint8List.fromList(alignment.codeUnits),
        );
      }
      await harness.repository.putTtsCacheEntry(
        cacheKey: key,
        bookId: bookId,
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        relativeAudioPath: audio,
        relativeAlignmentPath: alignmentPath,
        bytes: bytes,
      );
      return (await harness.repository.getTtsCacheEntry(key))!;
    }

    final first = await seed('key-1', 'book-1', 100);
    await seed('key-2', 'book-1', 200, alignment: '{}');
    await seed('key-3', 'book-2', 50);
    // Orphan blob with no row and a row whose audio file disappeared.
    await harness.store.storeTtsAudioBytes(
      'openrouter',
      'orphan-file',
      Uint8List.fromList([1, 2, 3]),
    );
    final missing = await seed('key-missing', 'book-1', 40, alignment: '{}');
    await harness.store.deleteTtsFile(missing.relativeAudioPath);

    await speech.load(force: true);
    var state = container.read(speechSettingsControllerProvider);
    // Prune removed the row with missing audio and orphaned files first.
    expect(await harness.repository.getTtsCacheEntry('key-missing'), isNull);
    expect(await harness.repository.getTtsCacheEntry('key-1'), isNotNull);
    expect(first.relativeAudioPath, isNotEmpty);
    expect(missing.relativeAlignmentPath, isNotNull);
    expect(
      await harness.store.hasTtsFile(missing.relativeAlignmentPath!),
      isFalse,
    );
    expect(
      await harness.store.hasTtsFile('tts/openrouter/orphan-file.mp3'),
      isFalse,
    );
    expect(state.cacheByBook.map((u) => u.bookId).toList(), ['book-1', 'book-2']);
    expect(state.cacheByBook.first.bookTitle, 'Offline Book');
    expect(state.cacheByBook.first.clipCount, 2);
    expect(state.cacheByBook.first.bytes, 300);
    expect(state.cacheByBook.last.bookTitle, 'Other Book');
    expect(state.cacheByBook.last.bytes, 50);
    expect(state.cacheBytes, 350);

    await speech.removeBookNarrationCache('book-1');
    state = container.read(speechSettingsControllerProvider);
    expect(state.cacheByBook.map((u) => u.bookId).toList(), ['book-2']);
    expect(state.cacheBytes, 50);
    expect(await harness.repository.getTtsCacheEntry('key-2'), isNull);

    await speech.clearNarrationCache();
    state = container.read(speechSettingsControllerProvider);
    expect(state.cacheByBook, isEmpty);
    expect(state.cacheBytes, 0);
    expect(await harness.repository.getTtsCacheEntries(), isEmpty);
    expect(
      harness.store.blobs.keys.where((k) => k.startsWith('tts/')),
      isEmpty,
    );
  });
}

class _FailingAlignmentStore extends MemoryBookStore {
  bool closed = false;
  Future<void> close() async {
    closed = true;
  }

  @override
  Future<String> storeTtsAlignmentBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    throw StateError('Storage full while writing alignment.');
  }
}
