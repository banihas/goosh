import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/offline_downloads.dart';
import 'package:pagevoice/features/tts/pronunciation.dart';
import 'package:pagevoice/features/tts/speech_settings_controller.dart';
import 'package:pagevoice/features/tts/speech_settings_screen.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_providers.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class _UiProvider implements TtsProvider {
  @override
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];
  final List<String?> synthesizedVoices = <String?>[];
  Completer<void>? gate;
  int gateOnCall = 0;
  int calls = 0;
  CharacterTiming Function(String text)? timingBuilder;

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
    final activeGate = gate;
    if (activeGate != null && (gateOnCall == 0 || calls == gateOnCall)) {
      await activeGate.future;
    }
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([9, text.length & 0xFF, 1]),
      timing: timingBuilder?.call(text),
    );
  }
}

CharacterTiming _timingFor(String text) {
  return CharacterTiming(
    characters: text.split(''),
    startMs: [for (var i = 0; i < text.length; i++) i * 100],
    endMs: [for (var i = 0; i < text.length; i++) i * 100 + 100],
  );
}

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  String reason = 'condition',
  int maxTicks = 400,
}) async {
  for (var i = 0; i < maxTicks && !condition(); i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  expect(condition(), isTrue, reason: 'Timed out waiting for $reason');
  await tester.pump(const Duration(milliseconds: 10));
}

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isNotEmpty) {
    await tester.ensureVisible(finder.first);
    await tester.pumpAndSettle();
    return;
  }
  final scrollable = find.byType(Scrollable).first;
  final state = tester.state<ScrollableState>(scrollable);
  if (state.position.pixels > state.position.minScrollExtent) {
    state.position.jumpTo(state.position.minScrollExtent);
    await tester.pumpAndSettle();
  }
  for (var i = 0; i < 40 && finder.evaluate().isEmpty; i++) {
    await tester.drag(scrollable, const Offset(0, -400));
    await tester.pumpAndSettle();
  }
  expect(finder, findsOneWidget, reason: 'could not scroll to $finder');
  await tester.ensureVisible(finder.first);
  await tester.pumpAndSettle();
}

String _textOf(WidgetTester tester, Key key) {
  final widget = tester.widget<Text>(find.byKey(key));
  return widget.data ?? widget.textSpan?.toPlainText() ?? '';
}

SpeechSettingsController _speechController(WidgetTester tester) {
  final container = ProviderScope.containerOf(
    tester.element(find.byType(SpeechSettingsScreen)),
  );
  return container.read(speechSettingsControllerProvider.notifier);
}

SpeechSettingsState _speechState(WidgetTester tester) {
  final container = ProviderScope.containerOf(
    tester.element(find.byType(SpeechSettingsScreen)),
  );
  return container.read(speechSettingsControllerProvider);
}

Future<void> _prepareCloudSpeech(
  WidgetTester tester,
  TestHarness harness, {
  Size size = const Size(900, 1200),
  TargetPlatform platform = TargetPlatform.macOS,
  double textScale = 1.0,
}) async {
  await harness.credentials.saveKey('openrouter', 'sk-ui-key');
  await pumpPageVoiceApp(
    tester,
    harness,
    initialLocation: '/settings/speech',
    size: size,
    platform: platform,
    textScale: textScale,
  );
  await tester.pumpAndSettle();
  await _speechController(tester).testConnection('');
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Speech settings controller audio depth', () {
    test('pronunciation CRUD validation, toggles, and secondary voice sanitizing', () async {
      final provider = _UiProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-test');
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.testConnection('');
      var state = container.read(speechSettingsControllerProvider);
      expect(state.settings.modelId, 'model-a');
      expect(state.settings.voiceId, 'alloy');
      expect(
        container.read(ttsCatalogCacheProvider).findVoice('openrouter', 'echo')?.name,
        'Echo',
      );
      expect(
        container.read(ttsCatalogCacheProvider).voicesFor('openrouter')?.length,
        2,
      );

      expect(
        await controller.addPronunciation(source: '   ', replacement: 'x'),
        'Enter a word or phrase to replace.',
      );
      expect(
        await controller.addPronunciation(source: 'quay', replacement: '   '),
        'Enter how the word or phrase should be pronounced.',
      );
      expect(
        await controller.addPronunciation(source: ' quay ', replacement: ' key '),
        isNull,
      );
      expect(
        await controller.addPronunciation(source: 'QUAY', replacement: 'kay'),
        contains('already exists'),
      );
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.pronunciations, hasLength(1));
      expect(state.settings.pronunciations.single.source, 'quay');
      expect(state.settings.pronunciations.single.replacement, 'key');
      final entry = state.settings.pronunciations.single;
      expect(
        await controller.updatePronunciation(
          entry.id,
          source: 'quay',
          replacement: 'kay',
        ),
        isNull,
      );
      await controller.togglePronunciation(entry.id, false);
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.pronunciations.single.replacement, 'kay');
      expect(state.settings.pronunciations.single.enabled, isFalse);
      final persisted = TtsSettings.decode(
        (await harness.repository.getSettings()).ttsJson,
      );
      expect(persisted.pronunciations.single.enabled, isFalse);
      await controller.deletePronunciation(entry.id);
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.pronunciations, isEmpty);

      // Secondary voice selection persists when distinct, and is cleared when
      // the primary changes to the same voice or the model loses it.
      await controller.setVoiceCastMode(VoiceCastMode.paragraph);
      await controller.selectSecondaryVoice('echo');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.secondaryVoiceId, 'echo');
      expect(state.settings.voiceCastMode, VoiceCastMode.paragraph);
      await controller.selectVoice('echo');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.voiceId, 'echo');
      expect(state.settings.secondaryVoiceId, '');
      await controller.selectSecondaryVoice('alloy');
      await controller.setPitch(1.3);
      await controller.setPauseMode(NarrationPauseMode.long);
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.pitch, 1.3);
      expect(state.settings.pauseMode, NarrationPauseMode.long);
      await controller.selectModel('model-a');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.secondaryVoiceId, '');
      expect(state.settings.pitch, 1.3);
      expect(state.settings.pauseMode, NarrationPauseMode.long);
    });

    test('system provider exposes server-free controls and validates voices', () async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.setProvider(kSystemTtsProviderId);
      var state = container.read(speechSettingsControllerProvider);
      expect(state.settings.providerId, kSystemTtsProviderId);
      expect(state.voices.map((v) => v.id).toList(), [
        '',
        'voice-one',
        'voice-two',
      ]);
      await controller.selectVoice('voice-one');
      await controller.selectSecondaryVoice('voice-two');
      await controller.setVoiceCastMode(VoiceCastMode.chapter);
      await controller.setPitch(0.8);
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.secondaryVoiceId, 'voice-two');
      expect(state.settings.voiceCastMode, VoiceCastMode.chapter);
      expect(state.settings.pitch, 0.8);
      await controller.selectVoice('voice-two');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.secondaryVoiceId, '');
    });
  });

  group('Speech settings UI', () {
    testWidgets('cloud speech controls, cast, pronunciation CRUD, and validation', (
      tester,
    ) async {
      final provider = _UiProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await _prepareCloudSpeech(tester, harness);

      // Pitch is disabled for cloud voices with an explanation.
      await _scrollTo(tester, find.byKey(const Key('speech-pitch-slider')));
      final pitchSlider = tester.widget<Slider>(
        find.byKey(const Key('speech-pitch-slider')),
      );
      expect(pitchSlider.onChanged, isNull);
      expect(_textOf(tester, const Key('speech-pitch-value')), '1.0 · neutral');
      expect(
        _textOf(tester, const Key('speech-pitch-note')),
        contains('cloud voices keep their natural pitch'),
      );

      // Pause segmented updates visible value and persisted setting.
      await _scrollTo(tester, find.byKey(const Key('speech-pause-medium')));
      await tester.tap(find.byKey(const Key('speech-pause-medium')));
      await tester.pumpAndSettle();
      expect(
        _speechState(tester).settings.pauseMode,
        NarrationPauseMode.medium,
      );
      expect(
        _textOf(tester, const Key('speech-pause-value')),
        contains('Medium (500 ms)'),
      );

      // Voice cast: alternate by paragraph with a distinct second voice.
      await _scrollTo(tester, find.byKey(const Key('speech-cast-paragraph')));
      await tester.tap(find.byKey(const Key('speech-cast-paragraph')));
      await tester.pumpAndSettle();
      expect(
        _speechState(tester).settings.voiceCastMode,
        VoiceCastMode.paragraph,
      );
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-secondary-voice-dropdown')),
      );
      await tester.tap(find.byKey(const Key('speech-secondary-voice-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Echo').last);
      await tester.pumpAndSettle();
      expect(_speechState(tester).settings.secondaryVoiceId, 'echo');
      expect(
        _textOf(tester, const Key('speech-cast-summary')),
        contains('Alternates by paragraph between Alloy and Echo.'),
      );

      // Pronunciation dictionary add, search, toggle, edit, delete.
      await _scrollTo(tester, find.byKey(const Key('pronunciation-add')));
      await tester.tap(find.byKey(const Key('pronunciation-add')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('pronunciation-dialog')), findsOneWidget);
      await tester.tap(find.byKey(const Key('pronunciation-save')));
      await tester.pumpAndSettle();
      expect(
        _textOf(tester, const Key('pronunciation-dialog-error')),
        contains('Enter a word or phrase'),
      );
      await tester.enterText(
        find.byKey(const Key('pronunciation-source-field')),
        'quay',
      );
      await tester.enterText(
        find.byKey(const Key('pronunciation-replacement-field')),
        'key',
      );
      await tester.tap(find.byKey(const Key('pronunciation-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('pronunciation-dialog')), findsNothing);
      var state = _speechState(tester);
      expect(state.settings.pronunciations, hasLength(1));
      final entry = state.settings.pronunciations.single;
      expect(find.text('quay'), findsOneWidget);
      expect(find.text('Spoken as: key'), findsOneWidget);

      await _scrollTo(
        tester,
        find.byKey(const Key('pronunciation-search')),
      );
      await tester.enterText(
        find.byKey(const Key('pronunciation-search')),
        'zzz',
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('pronunciation-no-results')), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('pronunciation-search')),
        'qua',
      );
      await tester.pumpAndSettle();
      expect(find.text('quay'), findsOneWidget);

      await _scrollTo(
        tester,
        find.byKey(Key('pronunciation-toggle-${entry.id}')),
      );
      await tester.tap(find.byKey(Key('pronunciation-toggle-${entry.id}')));
      await tester.pumpAndSettle();
      expect(_speechState(tester).settings.pronunciations.single.enabled, isFalse);
      expect(find.text('Disabled'), findsOneWidget);

      await _scrollTo(
        tester,
        find.byKey(Key('pronunciation-edit-${entry.id}')),
      );
      await tester.tap(find.byKey(Key('pronunciation-edit-${entry.id}')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('pronunciation-dialog')), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('pronunciation-replacement-field')),
        'kay',
      );
      await tester.tap(find.byKey(const Key('pronunciation-save')));
      await tester.pumpAndSettle();
      state = _speechState(tester);
      expect(state.settings.pronunciations.single.replacement, 'kay');
      expect(find.text('Spoken as: kay'), findsOneWidget);

      await _scrollTo(
        tester,
        find.byKey(Key('pronunciation-delete-${entry.id}')),
      );
      await tester.tap(find.byKey(Key('pronunciation-delete-${entry.id}')));
      await tester.pumpAndSettle();
      expect(_speechState(tester).settings.pronunciations, isEmpty);
      expect(find.byKey(const Key('pronunciation-empty')), findsOneWidget);
      await unmountPageVoiceApp(tester);
    });

    testWidgets('system speech enables pitch and cast, disables cloud offline download', (
      tester,
    ) async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          voiceId: 'voice-one',
        ).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1200),
        platform: TargetPlatform.android,
      );
      await tester.pumpAndSettle();

      await _scrollTo(tester, find.byKey(const Key('speech-pitch-slider')));
      final slider = tester.widget<Slider>(
        find.byKey(const Key('speech-pitch-slider')),
      );
      expect(slider.onChanged, isNotNull);
      expect(
        _textOf(tester, const Key('speech-pitch-note')),
        contains('device speech'),
      );
      final rect = tester.getRect(find.byKey(const Key('speech-pitch-slider')));
      await tester.tapAt(Offset(rect.left + rect.width * 0.75, rect.center.dy));
      await tester.pumpAndSettle();
      expect(_speechState(tester).settings.pitch, greaterThan(1.0));
      expect(
        _textOf(tester, const Key('speech-pitch-value')),
        isNot('1.0 · neutral'),
      );

      await _scrollTo(tester, find.byKey(const Key('speech-cast-paragraph')));
      await tester.tap(find.byKey(const Key('speech-cast-paragraph')));
      await tester.pumpAndSettle();
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-secondary-voice-dropdown')),
      );
      await tester.tap(find.byKey(const Key('speech-secondary-voice-dropdown')));
      await tester.pumpAndSettle();
      expect(find.text('Voice One').evaluate(), isEmpty);
      await tester.tap(find.text('Voice Two').last);
      await tester.pumpAndSettle();
      expect(_speechState(tester).settings.secondaryVoiceId, 'voice-two');
      expect(
        _textOf(tester, const Key('speech-cast-summary')),
        contains('Alternates by paragraph between Voice One and Voice Two.'),
      );

      await _scrollTo(tester, find.byKey(const Key('speech-offline-download')));
      final offlineButton = tester.widget<FilledButton>(
        find.byKey(const Key('speech-offline-download')),
      );
      expect(offlineButton.onPressed, isNull);
      expect(
        _textOf(tester, const Key('speech-offline-note')),
        contains('already work offline'),
      );
      await unmountPageVoiceApp(tester);
    });

    testWidgets('offline download dialog confirms cost, shows progress, and completes', (
      tester,
    ) async {
      final provider = _UiProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await seedSimpleBook(
        harness,
        hash: 'download-book',
        book: simpleBook(
          title: 'Download Book',
          chaptersToParagraphs: {
            'Chapter One': ['Sentence one. Sentence two.'],
            'Chapter Two': ['Last sentence.'],
          },
        ),
      );
      await _prepareCloudSpeech(tester, harness);

      await _scrollTo(
        tester,
        find.byKey(const Key('speech-offline-download')),
      );
      await tester.tap(find.byKey(const Key('speech-offline-download')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('offline-download-dialog')), findsOneWidget);
      await _pumpUntil(
        tester,
        () => _textOf(tester, const Key('offline-estimate')).contains('clips'),
        reason: 'offline estimate loaded',
      );
      expect(
        _textOf(tester, const Key('offline-cost-warning')),
        contains('OpenRouter'),
      );
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('offline-download-start')))
            .onPressed,
        isNull,
      );
      await tester.tap(find.byKey(const Key('offline-cost-confirm')));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('offline-download-start')))
            .onPressed,
        isNotNull,
      );
      await tester.tap(find.byKey(const Key('offline-download-start')));
      await tester.pump();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(SpeechSettingsScreen)),
      );
      await _pumpUntil(
        tester,
        () =>
            container
                .read(offlineDownloadControllerProvider)
                .job
                ?.status ==
            OfflineDownloadStatus.completed,
        reason: 'offline download completed',
      );
      final job = container.read(offlineDownloadControllerProvider).job!;
      expect(job.totalClips, greaterThan(1));
      expect(provider.synthesized, hasLength(job.totalClips));
      expect(
        _textOf(tester, const Key('offline-progress-text')),
        contains('Downloaded'),
      );
      await tester.tap(find.byKey(const Key('offline-dialog-close')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () =>
            _speechState(tester)
                .cacheByBook
                .any((usage) => usage.bookTitle == 'Download Book'),
        reason: 'cache summary refreshed after download',
      );
      expect(_speechState(tester).cacheBytes, greaterThan(0));
      await unmountPageVoiceApp(tester);
    });

    testWidgets('offline download dialog cancels in-flight queue from the UI', (
      tester,
    ) async {
      final provider = _UiProvider();
      final gate = Completer<void>();
      provider.gate = gate;
      provider.gateOnCall = 2;
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await seedSimpleBook(
        harness,
        hash: 'cancel-book',
        book: simpleBook(
          title: 'Cancel Book',
          chaptersToParagraphs: {
            'Chapter One': ['One.', 'Two.', 'Three.'],
          },
        ),
      );
      await _prepareCloudSpeech(tester, harness);
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-offline-download')),
      );
      await tester.tap(find.byKey(const Key('speech-offline-download')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => _textOf(tester, const Key('offline-estimate')).contains('clips'),
        reason: 'offline estimate loaded',
      );
      await tester.tap(find.byKey(const Key('offline-cost-confirm')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('offline-download-start')));
      await tester.pump();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(SpeechSettingsScreen)),
      );
      await _pumpUntil(
        tester,
        () => provider.calls == 2,
        reason: 'second clip in flight',
      );
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('offline-download-cancel')).evaluate().isNotEmpty,
        reason: 'cancel button visible',
      );
      await tester.tap(find.byKey(const Key('offline-download-cancel')));
      await tester.pumpAndSettle();
      expect(
        container.read(offlineDownloadControllerProvider).job?.status,
        OfflineDownloadStatus.cancelled,
      );
      expect(
        _textOf(tester, const Key('offline-progress-text')),
        contains('Cancelled'),
      );
      gate.complete();
      await tester.pump(const Duration(milliseconds: 20));
      expect(
        container.read(offlineDownloadControllerProvider).job?.status,
        OfflineDownloadStatus.cancelled,
      );
      await unmountPageVoiceApp(tester);
    });

    testWidgets('narrow 320 px at 200% text scale lays out audio depth controls and dialog without overflow', (
      tester,
    ) async {
      final provider = _UiProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await seedSimpleBook(
        harness,
        hash: 'narrow-book',
        book: simpleBook(
          title: 'Narrow Book',
          chaptersToParagraphs: {
            'Chapter One': ['Narrow sentence.'],
          },
        ),
      );
      final relative = await harness.store.storeTtsAudioBytes(
        'openrouter',
        'narrow-cache-key',
        Uint8List.fromList(List<int>.filled(64, 7)),
      );
      await harness.repository.putTtsCacheEntry(
        cacheKey: 'narrow-cache-key',
        bookId: 'narrow-book',
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        relativeAudioPath: relative,
        bytes: 64,
      );
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
          secondaryVoiceId: 'echo',
          voiceCastMode: VoiceCastMode.paragraph,
          pitch: 1.2,
          pauseMode: NarrationPauseMode.long,
          pronunciations: [
            PronunciationEntry(
              id: 'p1',
              source: 'quay',
              replacement: 'key',
            ),
            PronunciationEntry(
              id: 'p2',
              source: 'New York',
              replacement: 'Noo Yawk',
            ),
          ],
        ).encode(),
      );
      await _prepareCloudSpeech(
        tester,
        harness,
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      for (var i = 0; i < 8; i++) {
        await tester.drag(
          find.byType(Scrollable).first,
          const Offset(0, -300),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
      }
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-clear-cache')),
      );
      expect(tester.takeException(), isNull);
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-offline-download')),
      );
      await tester.tap(find.byKey(const Key('speech-offline-download')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('offline-download-dialog')).evaluate().isNotEmpty,
        reason: 'offline dialog opened narrow',
      );
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('offline-dialog-close')));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    });

    testWidgets('speech cache management shows per-book sizes and confirms removal', (
      tester,
    ) async {
      final provider = _UiProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await seedSimpleBook(
        harness,
        hash: 'cache-book',
        book: simpleBook(
          title: 'Cache Book',
          chaptersToParagraphs: {
            'Chapter One': ['Cached sentence.'],
          },
        ),
      );
      final audio = await harness.store.storeTtsAudioBytes(
        'openrouter',
        'cache-key',
        Uint8List.fromList(List<int>.filled(2048, 3)),
      );
      await harness.repository.putTtsCacheEntry(
        cacheKey: 'cache-key',
        bookId: 'cache-book',
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        relativeAudioPath: audio,
        bytes: 2048,
      );
      await _prepareCloudSpeech(tester, harness);
      await _scrollTo(
        tester,
        find.byKey(const Key('speech-remove-book-cache-cache-book')),
      );
      expect(find.text('Cache Book'), findsOneWidget);
      expect(find.textContaining('1 clip · 2.0 KB'), findsOneWidget);
      await tester.tap(
        find.byKey(const Key('speech-remove-book-cache-cache-book')),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('remove-book-cache-dialog')), findsOneWidget);
      await tester.tap(find.byKey(const Key('remove-book-cache-confirm')));
      await tester.pumpAndSettle();
      expect(_speechState(tester).cacheBytes, 0);
      expect(_speechState(tester).cacheByBook, isEmpty);
      expect(await harness.repository.getTtsCacheEntry('cache-key'), isNull);
      await unmountPageVoiceApp(tester);
    });
  });

  group('Reader audio depth UI', () {
    testWidgets('transport shows the speaking cast voice and alternates by paragraph', (
      tester,
    ) async {
      final fake = FakeSystemSpeechBackend(
        voicesList: const [
          TtsVoice(id: 'voice-one', name: 'Voice One'),
          TtsVoice(id: 'voice-two', name: 'Voice Two'),
        ],
      );
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          voiceId: 'voice-one',
          secondaryVoiceId: 'voice-two',
          voiceCastMode: VoiceCastMode.paragraph,
        ).encode(),
      );
      await seedSimpleBook(
        harness,
        hash: 'cast-book',
        book: simpleBook(
          title: 'Cast Book',
          chaptersToParagraphs: {
            'Chapter One': ['First paragraph.', 'Second paragraph.'],
          },
        ),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/cast-book',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'cast narration playing',
      );
      expect(
        _textOf(tester, const Key('transport-voice-cast')),
        'Primary voice · Voice One',
      );
      expect(fake.speaks.first.voiceId, 'voice-one');
      fake.completeUtterance();
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'second paragraph cast voice',
      );
      expect(
        _textOf(tester, const Key('transport-voice-cast')),
        'Second voice · Voice Two',
      );
      expect(fake.speaks.last.voiceId, 'voice-two');
      await unmountPageVoiceApp(tester);
    });

    testWidgets('offline uncached cloud narration shows clear error and Use device voice fallback', (
      tester,
    ) async {
      final provider = _UiProvider();
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
        systemSpeechBackend: fake,
        isOnline: () => false,
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-offline');
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
        ).encode(),
      );
      await seedSimpleBook(
        harness,
        hash: 'offline-reader',
        book: simpleBook(
          title: 'Offline Reader',
          chaptersToParagraphs: {
            'Chapter One': ['Not downloaded sentence.'],
          },
        ),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/offline-reader',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.error,
        reason: 'offline uncached error',
      );
      expect(provider.synthesized, isEmpty);
      expect(
        _textOf(tester, const Key('transport-error')),
        contains('offline'),
      );
      expect(find.byKey(const Key('mini-use-device-voice')), findsOneWidget);
      await tester.tap(find.byKey(const Key('mini-use-device-voice')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.providerId == kSystemTtsProviderId &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'device voice fallback plays',
      );
      expect(fake.speaks, isNotEmpty);
      final settings = TtsSettings.decode(
        (await harness.repository.getSettings()).ttsJson,
      );
      expect(settings.providerId, kSystemTtsProviderId);
      await unmountPageVoiceApp(tester);
    });

    testWidgets('word-level updates keep a single narration live announcement', (
      tester,
    ) async {
      final provider = _UiProvider()..timingBuilder = _timingFor;
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-announce');
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
        ).encode(),
      );
      await seedSimpleBook(
        harness,
        hash: 'announce-book',
        book: simpleBook(
          title: 'Announce Book',
          chaptersToParagraphs: {
            'Chapter One': ['Alpha beta gamma. Delta epsilon.'],
          },
        ),
      );
      final semantics = tester.ensureSemantics();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/announce-book',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'word narration playing',
      );
      await tester.pump(const Duration(milliseconds: 20));
      expect(
        find.semantics.byLabel(RegExp(r'^Narration playing')).evaluate(),
        hasLength(1),
      );
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      for (final ms in [250, 750, 1250, 1750]) {
        audio.emitPosition(Duration(milliseconds: ms));
        await tester.pump(const Duration(milliseconds: 20));
        expect(harness.engine.state.activeWordRange, isNotNull);
        expect(
          find.semantics.byLabel(RegExp(r'^Narration playing')).evaluate(),
          hasLength(1),
        );
      }
      expect(harness.engine.state.activeRange, isNotNull);
      semantics.dispose();
      await unmountPageVoiceApp(tester);
    });
  });
}
