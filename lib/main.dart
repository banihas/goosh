import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart'
    show WidgetsFlutterBinding, runApp;
import 'package:pdfrx/pdfrx.dart' show pdfrxFlutterInitialize;
import 'package:supabase_flutter/supabase_flutter.dart' show Supabase;

import 'app.dart';
import 'config/app_config.dart';
import 'data/book_repository.dart';
import 'data/book_store.dart';
import 'data/data_providers.dart';
import 'data/database.dart';
import 'features/tts/audio_handler_setup_io.dart'
    if (dart.library.js_interop) 'features/tts/audio_handler_setup_web.dart'
    as platform_audio;
import 'features/tts/credential_store.dart';
import 'features/tts/narration_audio_backend.dart';
import 'features/tts/narration_engine.dart';
import 'features/tts/tts_cache.dart';
import 'features/tts/tts_providers.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final config = AppConfig.fromEnvironment();
  if (config.supabaseConfigured) {
    await Supabase.initialize(
      url: config.supabaseUrl!,
      publishableKey: config.supabaseAnonKey!,
    );
  }
  await pdfrxFlutterInitialize();
  final database = AppDatabase.open();
  final store = await BookStore.forApp();
  final repository = BookRepository(db: database, store: store);

  // Provider HTTP clients are shared by speech settings and narration; debug
  // base-URL overrides come from AppConfig.
  final httpClient = http.Client();
  final ttsProviders = createTtsProviders(config, httpClient);
  const credentials = SecureTtsCredentialStore();
  final ttsCache = TtsCache(repository: repository, store: store);
  final engine = NarrationEngine(
    cache: ttsCache,
    providers: ttsProviders,
    credentials: credentials,
    audio: JustAudioNarrationBackend(),
    onSpeedChanged: (speed) => persistTtsSpeed(repository, speed),
  );
  await platform_audio.initPlatformAudio(engine);

  runApp(
    ProviderScope(
      overrides: [
        appConfigProvider.overrideWithValue(config),
        databaseProvider.overrideWithValue(database),
        bookStoreProvider.overrideWithValue(store),
        bookRepositoryProvider.overrideWithValue(repository),
        ttsProvidersProvider.overrideWithValue(ttsProviders),
        ttsCredentialStoreProvider.overrideWithValue(credentials),
        ttsCacheProvider.overrideWithValue(ttsCache),
        narrationEngineProvider.overrideWithValue(engine),
      ],
      child: const PageVoiceApp(),
    ),
  );
}
