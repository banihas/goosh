import 'dart:async';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/semantics.dart' show SemanticsBinding, SemanticsHandle;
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
import 'features/extraction/pdf_extractor.dart';
import 'features/import/import_service.dart';
import 'features/import/sample_pdf.dart';
import 'features/ocr/ocr_engine.dart';
import 'features/ocr/ocr_extractor.dart';
import 'features/reader/page_rasterizer.dart';
import 'features/sync/network_status.dart';
import 'features/tts/audio_handler_setup_io.dart'
    if (dart.library.js_interop) 'features/tts/audio_handler_setup_web.dart'
    as platform_audio;
import 'features/tts/credential_store.dart';
import 'features/tts/narration_audio_backend.dart';
import 'features/tts/narration_engine.dart';
import 'features/tts/system_speech_factory.dart';
import 'features/tts/tts_cache.dart';
import 'features/tts/tts_providers.dart';

SemanticsHandle? _webSemanticsHandle;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (kIsWeb) {
    // Build the web accessibility tree from startup instead of waiting for the
    // user to activate Flutter's accessibility placeholder.
    _webSemanticsHandle ??= SemanticsBinding.instance.ensureSemantics();
  }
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
  final systemSpeech = createSystemSpeechBackend();
  final networkStatus = createNetworkStatus();
  final engine = NarrationEngine(
    cache: ttsCache,
    providers: ttsProviders,
    credentials: credentials,
    audio: JustAudioNarrationBackend(),
    systemSpeech: systemSpeech,
    onSpeedChanged: (speed) => persistTtsSpeed(repository, speed),
    isOnline: () => networkStatus.isOnline,
  );
  await platform_audio.initPlatformAudio(engine);
  final importService = ImportService(
    repository: repository,
    store: store,
    extractor: PdfExtractor(),
    ocrExtractor: OcrExtractor(
      rasterizer: PdfrxPageRasterizer(),
      engine: createPlatformOcrEngine(),
    ),
  );

  runApp(
    ProviderScope(
      overrides: [
        importServiceProvider.overrideWithValue(importService),
        appConfigProvider.overrideWithValue(config),
        databaseProvider.overrideWithValue(database),
        bookStoreProvider.overrideWithValue(store),
        bookRepositoryProvider.overrideWithValue(repository),
        ttsProvidersProvider.overrideWithValue(ttsProviders),
        ttsCredentialStoreProvider.overrideWithValue(credentials),
        ttsCacheProvider.overrideWithValue(ttsCache),
        systemSpeechBackendProvider.overrideWithValue(systemSpeech),
        narrationEngineProvider.overrideWithValue(engine),
      ],
      child: const PageVoiceApp(),
    ),
  );

  // First-run onboarding: seed the bundled sample PDF after the UI starts so a
  // slow extraction or failure can never block startup. Existing installations
  // with books are marked handled without importing anything.
  unawaited(
    SamplePdfSeeder(
      repository: repository,
      importService: importService,
    ).ensureSeededIfNeeded(),
  );
}
