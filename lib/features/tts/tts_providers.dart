import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../../config/app_config.dart';
import '../../data/book_repository.dart';
import '../../data/data_providers.dart';
import '../sync/sync_controller.dart' show networkStatusProvider;
import 'credential_store.dart';
import 'elevenlabs_tts_provider.dart';
import 'narration_audio_backend.dart';
import 'narration_engine.dart';
import 'openrouter_tts_provider.dart';
import 'tts_cache.dart';
import 'tts_models.dart';
import 'system_speech_backend.dart';
import 'system_speech_factory.dart';
import 'tts_provider.dart';
import 'tts_settings.dart';

String ttsProviderLabel(String providerId) {
  if (providerId == 'elevenlabs') return 'ElevenLabs';
  if (providerId == kSystemTtsProviderId) return 'Device';
  return 'OpenRouter';
}

Map<String, TtsProvider> createTtsProviders(
  AppConfig config,
  http.Client client,
) {
  return {
    OpenRouterTtsProvider.providerId: OpenRouterTtsProvider(
      client: client,
      baseUrl: config.effectiveOpenRouterBaseUrl,
    ),
    ElevenLabsTtsProvider.providerId: ElevenLabsTtsProvider(
      client: client,
      baseUrl: config.effectiveElevenLabsBaseUrl,
    ),
  };
}

final httpClientProvider = Provider<http.Client>((ref) {
  final client = http.Client();
  ref.onDispose(client.close);
  return client;
});

final ttsProvidersProvider = Provider<Map<String, TtsProvider>>((ref) {
  return createTtsProviders(
    ref.watch(appConfigProvider),
    ref.watch(httpClientProvider),
  );
});

final ttsCredentialStoreProvider = Provider<TtsCredentialStore>(
  (ref) => const SecureTtsCredentialStore(),
);

final ttsCacheProvider = Provider<TtsCache>(
  (ref) => TtsCache(
    repository: ref.watch(bookRepositoryProvider),
    store: ref.watch(bookStoreProvider),
  ),
);

final narrationAudioBackendProvider = Provider<NarrationAudioBackend>(
  (ref) => JustAudioNarrationBackend(),
);

/// Browser SpeechSynthesis on web, native Android TextToSpeech on Android.
/// Overridden in tests with a fake backend.
final systemSpeechBackendProvider = Provider<SystemSpeechBackend>(
  (ref) => createSystemSpeechBackend(),
);

Future<void> persistTtsSpeed(BookRepository repository, double speed) async {
  final row = await repository.getSettings();
  final prefs = TtsSettings.decode(row.ttsJson).copyWith(speed: speed);
  await repository.saveTtsSettingsJson(prefs.encode());
}

final narrationEngineProvider = Provider<NarrationEngine>((ref) {
  final repository = ref.watch(bookRepositoryProvider);
  final engine = NarrationEngine(
    cache: ref.watch(ttsCacheProvider),
    providers: ref.watch(ttsProvidersProvider),
    credentials: ref.watch(ttsCredentialStoreProvider),
    audio: ref.watch(narrationAudioBackendProvider),
    systemSpeech: ref.watch(systemSpeechBackendProvider),
    onSpeedChanged: (speed) => persistTtsSpeed(repository, speed),
    isOnline: () => ref.read(networkStatusProvider).isOnline,
  );
  ref.onDispose(engine.dispose);
  return engine;
});

/// In-memory cache of fetched TTS model catalogs shared between the speech
/// settings screen and the reader's narration model resolution.
class TtsCatalogCache {
  final Map<String, List<TtsModel>> _models = {};
  final Map<String, List<TtsVoice>> _voices = {};

  List<TtsModel>? modelsFor(String providerId) => _models[providerId];

  void setModels(String providerId, List<TtsModel> models) {
    _models[providerId] = List.unmodifiable(models);
  }

  TtsModel? findModel(String providerId, String modelId) {
    if (modelId.isEmpty) return null;
    for (final model in modelsFor(providerId) ?? const <TtsModel>[]) {
      if (model.id == modelId) return model;
    }
    return null;
  }

  List<TtsVoice>? voicesFor(String providerId) => _voices[providerId];

  void setVoices(String providerId, List<TtsVoice> voices) {
    if (voices.isEmpty) return;
    _voices[providerId] = List.unmodifiable(voices);
  }

  TtsVoice? findVoice(String providerId, String voiceId) {
    if (voiceId.isEmpty) return null;
    for (final voice in voicesFor(providerId) ?? const <TtsVoice>[]) {
      if (voice.id == voiceId) return voice;
    }
    return null;
  }

  void clear(String providerId) {
    _models.remove(providerId);
    _voices.remove(providerId);
  }
}

final ttsCatalogCacheProvider = Provider<TtsCatalogCache>(
  (ref) => TtsCatalogCache(),
);
