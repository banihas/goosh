import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/speech_settings_controller.dart';
import 'package:pagevoice/features/tts/speech_settings_screen.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/test_harness.dart';

class SettingsFakeProvider implements TtsProvider {
  SettingsFakeProvider({
    required this.id,
    required this.modelsResult,
    this.voicesResult = const [],
  });

  @override
  final String id;

  List<TtsModel> modelsResult;
  List<TtsVoice> voicesResult;
  Object? modelsError;
  Object? voicesError;
  int synthesizeCalls = 0;
  final List<String> modelKeys = [];
  final List<String> voiceCalls = [];

  @override
  Future<List<TtsModel>> models(String apiKey) async {
    modelKeys.add(apiKey);
    final error = modelsError;
    if (error != null) throw error;
    return modelsResult;
  }

  @override
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async {
    voiceCalls.add('${model.id}:$apiKey');
    final error = voicesError;
    if (error != null) throw error;
    return voicesResult;
  }

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    synthesizeCalls++;
    throw const TtsProviderException('Not used in settings tests.');
  }
}

Future<void> _seedCache(TestHarness harness, {int bytes = 1536}) async {
  final relative = await harness.store.storeTtsAudioBytes(
    'openrouter',
    'cache-key-1',
    Uint8List(bytes),
  );
  await harness.repository.putTtsCacheEntry(
    cacheKey: 'cache-key-1',
    bookId: 'book-1',
    providerId: 'openrouter',
    modelId: 'model-a',
    voiceId: 'alloy',
    relativeAudioPath: relative,
    bytes: bytes,
  );
}

Finder _renderedTextContaining(String text) {
  return find.byWidgetPredicate((widget) {
    if (widget is Text) {
      final value = widget.data ?? widget.textSpan?.toPlainText() ?? '';
      return value.contains(text);
    }
    return false;
  });
}

void main() {
  late TestHarness harness;
  late SettingsFakeProvider openRouter;
  late SettingsFakeProvider elevenLabs;
  late MemoryTtsCredentialStore credentials;

  const orModelA = TtsModel(
    id: 'model-a',
    name: 'Model A',
    supportedVoices: [
      TtsVoice(id: 'alloy', name: 'Alloy'),
      TtsVoice(id: 'echo', name: 'Echo'),
    ],
  );
  const orModelB = TtsModel(
    id: 'model-b',
    name: 'Model B',
    supportedVoices: [
      TtsVoice(id: 'brave', name: 'Brave'),
      TtsVoice(id: 'calm', name: 'Calm'),
    ],
  );
  const elModel1 = TtsModel(id: 'el-model-1', name: 'Eleven Model One');
  const elModel2 = TtsModel(id: 'el-model-2', name: 'Eleven Model Two');

  setUp(() async {
    openRouter = SettingsFakeProvider(
      id: 'openrouter',
      modelsResult: const [orModelA, orModelB],
    );
    elevenLabs = SettingsFakeProvider(
      id: 'elevenlabs',
      modelsResult: const [elModel1, elModel2],
      voicesResult: const [
        TtsVoice(id: 'v1', name: 'Voice One'),
        TtsVoice(id: 'v2', name: 'Voice Two'),
      ],
    );
    harness = await TestHarness.create(
      ttsProviders: {
        'openrouter': openRouter,
        'elevenlabs': elevenLabs,
      },
    );
    credentials = harness.credentials as MemoryTtsCredentialStore;
  });

  tearDown(() async {
    await harness.dispose();
  });

  ProviderContainer containerWithOverrides() {
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    return container;
  }

  group('SpeechSettingsController', () {
    test('load reports defaults, cache size, save and remove key', () async {
      await _seedCache(harness);
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      var state = container.read(speechSettingsControllerProvider);
      expect(state.loading, isFalse);
      expect(state.settings, const TtsSettings());
      expect(state.hasKey, isFalse);
      expect(state.models, isEmpty);
      expect(state.voices, isEmpty);
      expect(state.cacheBytes, 1536);
      expect(state.error, isNull);

      await controller.testConnection('');
      state = container.read(speechSettingsControllerProvider);
      expect(state.error, 'Enter an API key first.');
      expect(state.testing, isFalse);
      expect(openRouter.modelKeys, isEmpty);

      expect(await controller.saveKey('   '), isFalse);
      state = container.read(speechSettingsControllerProvider);
      expect(state.error, 'Enter an API key to save.');
      expect(await credentials.readKey('openrouter'), isNull);

      expect(await controller.saveKey('  sk-save-secret  '), isTrue);
      state = container.read(speechSettingsControllerProvider);
      expect(state.hasKey, isTrue);
      expect(state.error, isNull);
      expect(state.message, contains('saved on this device'));
      expect(await credentials.readKey('openrouter'), 'sk-save-secret');
      expect(state.message!.contains('sk-save-secret'), isFalse);
      final settingsRow = await harness.repository.getSettings();
      expect(settingsRow.ttsJson.contains('sk-save-secret'), isFalse);

      await controller.removeKey();
      state = container.read(speechSettingsControllerProvider);
      expect(state.hasKey, isFalse);
      expect(state.message, 'API key removed from this device.');
      expect(await credentials.readKey('openrouter'), isNull);
    });

    test('test connection, model/voice selection and cached reload', () async {
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.saveKey('sk-or-stored');

      await controller.testConnection('');
      var state = container.read(speechSettingsControllerProvider);
      expect(openRouter.modelKeys, ['sk-or-stored']);
      expect(state.testing, isFalse);
      expect(state.error, isNull);
      expect(state.hasKey, isTrue);
      expect(state.models.map((m) => m.id).toList(), ['model-a', 'model-b']);
      expect(state.voices.map((v) => v.id).toList(), ['alloy', 'echo']);
      expect(state.settings.providerId, 'openrouter');
      expect(state.settings.modelId, 'model-a');
      expect(state.settings.voiceId, 'alloy');
      expect(
        state.message,
        'Connected to OpenRouter. 2 models available.',
      );
      expect(state.message!.contains('sk-or-stored'), isFalse);
      var row = await harness.repository.getSettings();
      expect(row.ttsJson.contains('sk-or-stored'), isFalse);
      var decoded = TtsSettings.decode(row.ttsJson);
      expect(decoded.modelId, 'model-a');
      expect(decoded.voiceId, 'alloy');

      await controller.selectModel('model-b');
      state = container.read(speechSettingsControllerProvider);
      expect(state.loadingVoices, isFalse);
      expect(state.settings.modelId, 'model-b');
      expect(state.settings.voiceId, 'brave');
      expect(state.voices.map((v) => v.id).toList(), ['brave', 'calm']);
      expect(openRouter.modelKeys, hasLength(1));

      await controller.selectVoice('calm');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.voiceId, 'calm');
      row = await harness.repository.getSettings();
      decoded = TtsSettings.decode(row.ttsJson);
      expect(decoded.modelId, 'model-b');
      expect(decoded.voiceId, 'calm');
      expect(row.ttsJson.contains('sk-or-stored'), isFalse);

      // Reload uses the in-memory catalog cache and restores model/voice.
      await controller.load(force: true);
      state = container.read(speechSettingsControllerProvider);
      expect(state.loading, isFalse);
      expect(state.hasKey, isTrue);
      expect(state.models.map((m) => m.id).toList(), ['model-a', 'model-b']);
      expect(state.voices.map((v) => v.id).toList(), ['brave', 'calm']);
      expect(state.settings.modelId, 'model-b');
      expect(state.settings.voiceId, 'calm');
      expect(openRouter.modelKeys, hasLength(1));
    });

    test('provider switch, ElevenLabs voices, cache clear', () async {
      await _seedCache(harness);
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.saveKey('sk-or-key');

      await controller.setProvider('elevenlabs');
      var state = container.read(speechSettingsControllerProvider);
      expect(state.settings.providerId, 'elevenlabs');
      expect(state.settings.modelId, '');
      expect(state.settings.voiceId, '');
      expect(state.models, isEmpty);
      expect(state.voices, isEmpty);
      expect(state.hasKey, isFalse);

      await controller.saveKey('xi-el-key');
      expect(await credentials.readKey('elevenlabs'), 'xi-el-key');
      expect(await credentials.readKey('openrouter'), 'sk-or-key');

      await controller.testConnection('');
      state = container.read(speechSettingsControllerProvider);
      expect(elevenLabs.modelKeys, ['xi-el-key']);
      expect(state.hasKey, isTrue);
      expect(state.models.map((m) => m.id).toList(), ['el-model-1', 'el-model-2']);
      expect(state.voices.map((v) => v.id).toList(), ['v1', 'v2']);
      expect(state.settings.modelId, 'el-model-1');
      expect(state.settings.voiceId, 'v1');
      expect(state.message, 'Connected to ElevenLabs. 2 models available.');
      expect(state.message!.contains('xi-el-key'), isFalse);
      final row = await harness.repository.getSettings();
      expect(row.ttsJson.contains('xi-el-key'), isFalse);
      expect(row.ttsJson.contains('sk-or-key'), isFalse);

      // Selecting a different ElevenLabs model fetches voices for it.
      final voiceCallsBefore = elevenLabs.voiceCalls.length;
      await controller.selectModel('el-model-2');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.modelId, 'el-model-2');
      expect(state.settings.voiceId, 'v1');
      expect(state.loadingVoices, isFalse);
      expect(elevenLabs.voiceCalls.length, voiceCallsBefore + 1);
      expect(elevenLabs.voiceCalls.last, 'el-model-2:xi-el-key');

      await controller.setProvider('openrouter');
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.providerId, 'openrouter');
      expect(state.hasKey, isTrue);
      expect(state.models, isEmpty);
      expect(state.voices, isEmpty); // modelId reset to '' on switch

      expect(await harness.repository.totalTtsCacheBytes(), 1536);
      await controller.clearNarrationCache();
      state = container.read(speechSettingsControllerProvider);
      expect(state.cacheBytes, 0);
      expect(state.message, 'Narration cache cleared.');
      expect(await harness.repository.totalTtsCacheBytes(), 0);
      expect(await harness.repository.getTtsCacheEntry('cache-key-1'), isNull);
    });

    test('typed unsaved key is used but not stored or persisted', () async {
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.testConnection('  sk-typed-only  ');
      final state = container.read(speechSettingsControllerProvider);
      expect(openRouter.modelKeys, ['sk-typed-only']);
      expect(state.hasKey, isFalse);
      expect(state.testing, isFalse);
      expect(state.error, isNull);
      expect(state.models, isNotEmpty);
      expect(state.settings.modelId, 'model-a');
      expect(state.settings.voiceId, 'alloy');
      expect(state.message, 'Connected to OpenRouter. 2 models available.');
      expect(await credentials.readKey('openrouter'), isNull);
      final row = await harness.repository.getSettings();
      expect(row.ttsJson.contains('sk-typed-only'), isFalse);
      expect(TtsSettings.decode(row.ttsJson).modelId, 'model-a');
    });

    test('maps invalid key, empty catalog and generic failures', () async {
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();

      openRouter.modelsError = const TtsInvalidKeyException(
        'Your OpenRouter API key is invalid or unauthorized. '
        'Update it in Settings → Speech.',
      );
      await controller.testConnection('sk-bad-key');
      var state = container.read(speechSettingsControllerProvider);
      expect(state.testing, isFalse);
      expect(state.error, contains('invalid or unauthorized'));
      expect(state.message, isNull);
      expect(state.models, isEmpty);
      expect(state.error!.contains('sk-bad-key'), isFalse);
      expect(await credentials.readKey('openrouter'), isNull);

      openRouter.modelsError = StateError('socket failed sk-bad-key');
      await controller.testConnection('sk-bad-key');
      state = container.read(speechSettingsControllerProvider);
      expect(
        state.error,
        'Could not connect to OpenRouter. Check your connection and API key.',
      );
      expect(state.error!.contains('sk-bad-key'), isFalse);
      expect(state.testing, isFalse);

      openRouter.modelsError = null;
      openRouter.modelsResult = const [];
      await controller.testConnection('sk-valid-empty');
      state = container.read(speechSettingsControllerProvider);
      expect(state.error, isNull);
      expect(
        state.message,
        'Connected, but no speech models with MP3 support were returned.',
      );
      expect(state.models, isEmpty);
      expect(state.settings.modelId, '');
      expect(await credentials.readKey('openrouter'), isNull);
    });

    test('ElevenLabs voice loading errors are actionable', () async {
      final container = containerWithOverrides();
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load();
      await controller.setProvider('elevenlabs');
      await controller.testConnection('xi-key');
      var state = container.read(speechSettingsControllerProvider);
      expect(state.models, hasLength(2));

      elevenLabs.voicesError = const TtsInvalidKeyException(
        'Your ElevenLabs API key is invalid or unauthorized.',
      );
      await controller.selectModel('el-model-2');
      state = container.read(speechSettingsControllerProvider);
      expect(state.loadingVoices, isFalse);
      expect(state.voices, isEmpty);
      expect(state.error, contains('ElevenLabs API key is invalid'));
      expect(state.error!.contains('xi-key'), isFalse);
    });

    test('formatCacheBytes formats B, KB and MB', () {
      expect(formatCacheBytes(512), '512 B');
      expect(formatCacheBytes(1536), '1.5 KB');
      expect(formatCacheBytes(2 * 1024 * 1024 + 512 * 1024), '2.50 MB');
    });
  });

  group('SpeechSettingsScreen', () {
    testWidgets('save key, test connection, select model/voice, clear cache', (
      tester,
    ) async {
      await _seedCache(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1200),
        platform: TargetPlatform.macOS,
      );
      expect(find.text('Speech'), findsOneWidget);
      expect(find.byKey(const Key('speech-provider-segmented')), findsOneWidget);
      expect(find.text('No key saved'), findsOneWidget);
      expect(find.byKey(const Key('speech-key-field')), findsOneWidget);

      const secret = 'sk-ui-secret-123';
      await tester.enterText(
        find.byKey(const Key('speech-key-field')),
        secret,
      );
      await tester.tap(find.byKey(const Key('speech-save-key')));
      await tester.pumpAndSettle();
      expect(find.text('Key saved'), findsOneWidget);
      expect(find.textContaining(secret), findsNothing);
      expect(await credentials.readKey('openrouter'), secret);
      expect(
        (await harness.repository.getSettings()).ttsJson.contains(secret),
        isFalse,
      );

      await tester.tap(find.byKey(const Key('speech-test-connection')));
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(SpeechSettingsScreen)),
      );
      var state = container.read(speechSettingsControllerProvider);
      expect(state.testing, isFalse);
      expect(state.settings.modelId, 'model-a');
      expect(state.settings.voiceId, 'alloy');
      expect(
        tester.widget<Text>(find.byKey(const Key('speech-message'))).data,
        'Connected to OpenRouter. 2 models available.',
      );
      expect(find.text('Model A'), findsOneWidget);
      expect(find.text('Alloy'), findsOneWidget);
      expect(find.textContaining(secret), findsNothing);

      // Select the second model and second voice via the dropdowns.
      await tester.tap(find.byKey(const Key('speech-model-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Model B').last);
      await tester.pumpAndSettle();
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.modelId, 'model-b');
      expect(state.settings.voiceId, 'brave');
      expect(find.text('Model B'), findsOneWidget);

      await tester.tap(find.byKey(const Key('speech-voice-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Calm').last);
      await tester.pumpAndSettle();
      state = container.read(speechSettingsControllerProvider);
      expect(state.settings.voiceId, 'calm');
      final row = await harness.repository.getSettings();
      expect(TtsSettings.decode(row.ttsJson).voiceId, 'calm');
      expect(row.ttsJson.contains(secret), isFalse);

      // Remove key.
      await tester.tap(find.byKey(const Key('speech-remove-key')));
      await tester.pumpAndSettle();
      expect(find.text('No key saved'), findsOneWidget);
      expect(await credentials.readKey('openrouter'), isNull);
      expect(
        (await harness.repository.getSettings()).ttsJson.contains(secret),
        isFalse,
      );

      // Clear narration cache at the bottom of the screen.
      await tester.scrollUntilVisible(
        find.byKey(const Key('speech-clear-cache')),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('speech-cache-size'))).data,
        '1.5 KB cached on this device',
      );
      await tester.tap(find.byKey(const Key('speech-clear-cache')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('speech-clear-cache-dialog')), findsOneWidget);
      await tester.tap(find.byKey(const Key('speech-clear-cache-confirm')));
      await tester.pumpAndSettle();
      expect(
        tester.widget<Text>(find.byKey(const Key('speech-cache-size'))).data,
        '0 B cached on this device',
      );
      expect(await harness.repository.totalTtsCacheBytes(), 0);
      await unmountPageVoiceApp(tester);
    });

    testWidgets('invalid typed key shows actionable error without leaking it', (
      tester,
    ) async {
      openRouter.modelsError = const TtsInvalidKeyException(
        'Your OpenRouter API key is invalid or unauthorized. '
        'Update it in Settings → Speech.',
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1000),
        platform: TargetPlatform.macOS,
      );
      const bad = 'sk-typed-bad-secret';
      await tester.enterText(find.byKey(const Key('speech-key-field')), bad);
      await tester.tap(find.byKey(const Key('speech-test-connection')));
      await tester.pumpAndSettle();
      final errorText = tester
          .widget<Text>(find.byKey(const Key('speech-error')))
          .data!;
      expect(errorText, contains('invalid or unauthorized'));
      expect(errorText, isNot(contains(bad)));
      expect(_renderedTextContaining(bad), findsNothing);
      expect(find.text('No key saved'), findsOneWidget);
      expect(await credentials.readKey('openrouter'), isNull);
      expect(
        (await harness.repository.getSettings()).ttsJson.contains(bad),
        isFalse,
      );

      openRouter.modelsError = null;
      await tester.enterText(
        find.byKey(const Key('speech-key-field')),
        'sk-typed-good',
      );
      await tester.tap(find.byKey(const Key('speech-test-connection')));
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(SpeechSettingsScreen)),
      );
      final state = container.read(speechSettingsControllerProvider);
      expect(state.error, isNull);
      expect(state.hasKey, isFalse);
      expect(state.models, hasLength(2));
      expect(find.text('Model A'), findsOneWidget);
      expect(_renderedTextContaining('sk-typed-good'), findsNothing);
      expect(await credentials.readKey('openrouter'), isNull);
      await unmountPageVoiceApp(tester);
    });

    testWidgets('switching provider resets selection and key status', (
      tester,
    ) async {
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1000),
        platform: TargetPlatform.macOS,
      );
      await credentials.saveKey('openrouter', 'sk-or-existing');
      final container = ProviderScope.containerOf(
        tester.element(find.byType(SpeechSettingsScreen)),
      );
      final controller = container.read(
        speechSettingsControllerProvider.notifier,
      );
      await controller.load(force: true);
      await tester.pumpAndSettle();
      expect(find.text('Key saved'), findsOneWidget);

      await tester.tap(
        find.descendant(
          of: find.byKey(const Key('speech-provider-segmented')),
          matching: find.text('ElevenLabs'),
        ),
      );
      await tester.pumpAndSettle();
      final state = container.read(speechSettingsControllerProvider);
      expect(state.settings.providerId, 'elevenlabs');
      expect(state.hasKey, isFalse);
      expect(state.models, isEmpty);
      expect(state.voices, isEmpty);
      expect(find.text('No key saved'), findsOneWidget);
      expect(find.text('ElevenLabs API key'), findsOneWidget);
      expect(await credentials.readKey('openrouter'), 'sk-or-existing');

      await tester.enterText(
        find.byKey(const Key('speech-key-field')),
        'xi-el-ui',
      );
      await tester.tap(find.byKey(const Key('speech-save-key')));
      await tester.pumpAndSettle();
      expect(await credentials.readKey('elevenlabs'), 'xi-el-ui');
      await tester.tap(find.byKey(const Key('speech-test-connection')));
      await tester.pumpAndSettle();
      final afterTest = container.read(speechSettingsControllerProvider);
      expect(afterTest.error, isNull);
      expect(afterTest.models, hasLength(2));
      expect(afterTest.voices.map((v) => v.name).toList(), [
        'Voice One',
        'Voice Two',
      ]);
      expect(find.text('Voice One'), findsOneWidget);
      expect(find.textContaining('xi-el-ui'), findsNothing);
      await unmountPageVoiceApp(tester);
    });
  });
}
