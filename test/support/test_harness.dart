import 'dart:async';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:flutter/foundation.dart'
    show TargetPlatform, debugDefaultTargetPlatformOverride;
import 'package:flutter/services.dart' show FontLoader, rootBundle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart'
    show Size, SizedBox, TextDirection;
import 'package:pagevoice/app.dart';
import 'package:pagevoice/config/app_config.dart';
import 'package:pagevoice/config/platform_info.dart' show debugWebOverride;
import 'package:pagevoice/data/book_repository.dart';
import 'package:pagevoice/data/data_providers.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/data/memory_book_store.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/features/import/import_service.dart';
import 'package:pagevoice/features/ocr/ocr_extractor.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_audio_backend.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/system_speech_backend.dart';
import 'package:pagevoice/features/tts/tts_cache.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_providers.dart';
import 'package:pagevoice/features/update/apk_installer.dart';
import 'package:pagevoice/features/update/update_controller.dart';
import 'package:pagevoice/features/update/update_service.dart';
import 'package:pagevoice/ui/shell.dart' show desktopDropEnabledProvider;

import 'fake_narration_backend.dart';
import 'fake_update.dart';

bool _fontsLoaded = false;

/// Loads the bundled Literata/Atkinson Hyperlegible/Roboto Mono fonts so
/// widget tests paginate with the real typefaces instead of fallback fonts.
Future<void> loadTestFonts() async {
  if (_fontsLoaded) return;
  TestWidgetsFlutterBinding.ensureInitialized();
  final literata = FontLoader('Literata')
    ..addFont(rootBundle.load('assets/fonts/Literata-Regular.ttf'))
    ..addFont(rootBundle.load('assets/fonts/Literata-Italic.ttf'))
    ..addFont(rootBundle.load('assets/fonts/Literata-Medium.ttf'))
    ..addFont(rootBundle.load('assets/fonts/Literata-SemiBold.ttf'));
  final atkinson = FontLoader('Atkinson Hyperlegible')
    ..addFont(rootBundle.load('assets/fonts/AtkinsonHyperlegible-Regular.ttf'))
    ..addFont(rootBundle.load('assets/fonts/AtkinsonHyperlegible-Italic.ttf'))
    ..addFont(rootBundle.load('assets/fonts/AtkinsonHyperlegible-Bold.ttf'))
    ..addFont(
      rootBundle.load('assets/fonts/AtkinsonHyperlegible-BoldItalic.ttf'),
    );
  final mono = FontLoader('RobotoMono')
    ..addFont(rootBundle.load('assets/fonts/RobotoMono-Regular.ttf'));
  await Future.wait([literata.load(), atkinson.load(), mono.load()]);
  _fontsLoaded = true;
}

class TestHarness {
  TestHarness._({
    required this.db,
    required this.store,
    required this.repository,
    required this.extractor,
    required this.importService,
    required this.ttsCache,
    required this.ttsProviders,
    required this.credentials,
    required this.audioBackend,
    required this.systemSpeechBackend,
    required this.engine,
    required this.updateService,
    required this.apkInstaller,
  });

  final AppDatabase db;
  final MemoryBookStore store;
  final BookRepository repository;
  final PdfExtractor extractor;
  final ImportService importService;
  final TtsCache ttsCache;
  final Map<String, TtsProvider> ttsProviders;
  final TtsCredentialStore credentials;
  final NarrationAudioBackend audioBackend;
  final SystemSpeechBackend systemSpeechBackend;
  final NarrationEngine engine;
  final UpdateService updateService;
  final ApkInstaller apkInstaller;

  static Future<TestHarness> create({
    PdfExtractor? extractor,
    bool renderCovers = false,
    Map<String, TtsProvider>? ttsProviders,
    TtsCredentialStore? credentials,
    NarrationAudioBackend? audioBackend,
    SystemSpeechBackend? systemSpeechBackend,
    NarrationEngine? engine,
    OcrExtractor? ocrExtractor,
    Timer Function(Duration, void Function())? timerFactory,
    bool Function()? isOnline,
    UpdateService? updateService,
    ApkInstaller? apkInstaller,
  }) async {
    final store = MemoryBookStore();
    await store.ensureBaseDirectories();
    final db = AppDatabase(NativeDatabase.memory());
    final repo = BookRepository(db: db, store: store);
    final extractorImpl = extractor ?? PdfExtractor(renderCovers: renderCovers);
    final service = ImportService(
      repository: repo,
      store: store,
      extractor: extractorImpl,
      ocrExtractor: ocrExtractor,
    );
    final cache = TtsCache(repository: repo, store: store);
    final providers = ttsProviders ?? const <String, TtsProvider>{};
    final credentialStore = credentials ?? MemoryTtsCredentialStore();
    final audio = audioBackend ?? FakeNarrationAudioBackend();
    final speech = systemSpeechBackend ?? UnavailableSystemSpeechBackend();
    final engineImpl =
        engine ??
        NarrationEngine(
          cache: cache,
          providers: providers,
          credentials: credentialStore,
          audio: audio,
          systemSpeech: speech,
          onSpeedChanged: (speed) => persistTtsSpeed(repo, speed),
          timerFactory: timerFactory,
          isOnline: isOnline,
        );
    return TestHarness._(
      db: db,
      store: store,
      repository: repo,
      extractor: extractorImpl,
      importService: service,
      ttsCache: cache,
      ttsProviders: providers,
      credentials: credentialStore,
      audioBackend: audio,
      systemSpeechBackend: speech,
      engine: engineImpl,
      updateService: updateService ?? FakeUpdateService(),
      apkInstaller: apkInstaller ?? StubApkInstaller(),
    );
  }

  List<Override> overrides({
    AppConfig config = const AppConfig(),
    List<Override> extra = const [],
  }) {
    return [
      appConfigProvider.overrideWithValue(config),
      databaseProvider.overrideWithValue(db),
      bookStoreProvider.overrideWithValue(store),
      bookRepositoryProvider.overrideWithValue(repository),
      pdfExtractorProvider.overrideWithValue(extractor),
      ttsCacheProvider.overrideWithValue(ttsCache),
      ttsProvidersProvider.overrideWithValue(ttsProviders),
      ttsCredentialStoreProvider.overrideWithValue(credentials),
      systemSpeechBackendProvider.overrideWithValue(systemSpeechBackend),
      narrationEngineProvider.overrideWithValue(engine),
      updateServiceProvider.overrideWithValue(updateService),
      apkInstallerProvider.overrideWithValue(apkInstaller),
      desktopDropEnabledProvider.overrideWithValue(false),
      ...extra,
    ];
  }

  Future<void> dispose() async {
    try {
      await engine.dispose();
    } catch (_) {}
    try {
      await db.close().timeout(const Duration(seconds: 2));
    } catch (_) {
      // A failed widget test may leave a pending drift stream timer.
    }
  }
}

/// Seeds a book directly through the repository (no PDF extraction required).
Future<ExtractionResult> seedBook(
  TestHarness harness, {
  required String hash,
  required String title,
  String author = 'Test Author',
  required List<ExtractedChapter> chapters,
  required List<ExtractedParagraph> paragraphs,
  List<ExtractedTocEntry> tocEntries = const [],
  List<ExtractedParagraphLayout> paragraphLayouts = const [],
  List<ExtractedFigure> figures = const [],
  bool metadataOnly = false,
  bool createPdf = true,
  String? coverPath,
}) async {
  final result = ExtractionResult(
    title: title,
    author: author,
    pageCount: 1,
    chapters: chapters,
    paragraphs: paragraphs,
    tocEntries: tocEntries,
    coverJpeg: null,
    paragraphLayouts: paragraphLayouts,
    figures: figures,
  );
  if (metadataOnly) {
    await harness.repository.applyRemoteBook(
      id: hash,
      title: title,
      author: author,
      pageCount: 1,
      sourceFileName: '$title.pdf',
      addedAt: DateTime.now().toUtc(),
    );
    return result;
  }
  final pdfPath = harness.store.pdfPathFor(hash);
  if (createPdf) {
    await harness.store.storePdfBytes(
      Uint8List.fromList(const [0x25, 0x50, 0x44, 0x46]),
      hash,
    );
  }
  await harness.repository.persistExtraction(
    hash: hash,
    result: result,
    sourceFileName: '$title.pdf',
    localPdfPath: pdfPath,
    coverPath: coverPath,
    extractionVersion: kExtractionVersion,
  );
  return result;
}

/// Builds chapters/paragraphs from a simple map of chapter titles to body
/// paragraphs. IDs are deterministic (`c0001`, `p000001`, `t0001`).
ExtractionResult simpleBook({
  required String title,
  String author = 'Test Author',
  required Map<String, List<String>> chaptersToParagraphs,
  List<String>? tocTitles,
}) {
  final chapters = <ExtractedChapter>[];
  final paragraphs = <ExtractedParagraph>[];
  final toc = <ExtractedTocEntry>[];
  var paragraphOrder = 0;
  var chapterOrder = 0;
  var tocOrder = 0;
  chaptersToParagraphs.forEach((chapterTitle, bodyParagraphs) {
    final chapterId = 'c${(chapterOrder + 1).toString().padLeft(4, '0')}';
    chapters.add(
      ExtractedChapter(
        id: chapterId,
        title: chapterTitle,
        orderIndex: chapterOrder,
        startPage: chapterOrder + 1,
      ),
    );
    final headingId = 'p${(paragraphOrder + 1).toString().padLeft(6, '0')}';
    paragraphs.add(
      ExtractedParagraph(
        id: headingId,
        chapterId: chapterId,
        orderIndex: paragraphOrder,
        kind: ParagraphKind.heading,
        text: chapterTitle,
        sourcePage: chapterOrder + 1,
      ),
    );
    paragraphOrder++;
    for (final body in bodyParagraphs) {
      paragraphs.add(
        ExtractedParagraph(
          id: 'p${(paragraphOrder + 1).toString().padLeft(6, '0')}',
          chapterId: chapterId,
          orderIndex: paragraphOrder,
          kind: ParagraphKind.body,
          text: body,
          sourcePage: chapterOrder + 1,
        ),
      );
      paragraphOrder++;
    }
    if (tocTitles == null || tocTitles.contains(chapterTitle)) {
      toc.add(
        ExtractedTocEntry(
          id: 't${(tocOrder + 1).toString().padLeft(4, '0')}',
          parentId: null,
          title: chapterTitle,
          depth: 0,
          orderIndex: tocOrder,
          targetChapterId: chapterId,
          targetParagraphId: headingId,
        ),
      );
      tocOrder++;
    }
    chapterOrder++;
  });
  return ExtractionResult(
    title: title,
    author: author,
    pageCount: chapterOrder,
    chapters: chapters,
    paragraphs: paragraphs,
    tocEntries: toc,
    coverJpeg: null,
  );
}

Future<void> seedSimpleBook(
  TestHarness harness, {
  required String hash,
  required ExtractionResult book,
  bool metadataOnly = false,
  String? coverPath,
}) async {
  await seedBook(
    harness,
    hash: hash,
    title: book.title,
    author: book.author,
    chapters: book.chapters,
    paragraphs: book.paragraphs,
    tocEntries: book.tocEntries,
    paragraphLayouts: book.paragraphLayouts,
    figures: book.figures,
    metadataOnly: metadataOnly,
    coverPath: coverPath,
  );
}

String longParagraph(String seed, {int lines = 40}) {
  return List.generate(
    lines,
    (i) =>
        '$seed sentence number $i carries enough words to fill a comfortable reading line and flow into the next page cleanly.',
  ).join(' ');
}

Future<void> pumpPageVoiceApp(
  WidgetTester tester,
  TestHarness harness, {
  String initialLocation = '/',
  Size size = const Size(1280, 800),
  TargetPlatform platform = TargetPlatform.android,
  AppConfig config = const AppConfig(),
  List<Override> extraOverrides = const [],
  double textScale = 1.0,
  TextDirection? textDirection,
}) async {
  // Tests use `TargetPlatform.macOS` as shorthand for a web browser target so
  // they can exercise wide/narrow browser layouts on the Dart VM.
  debugWebOverride = platform == TargetPlatform.macOS;
  debugDefaultTargetPlatformOverride = platform;
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  tester.platformDispatcher.textScaleFactorTestValue = textScale;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
  addTearDown(() {
    debugDefaultTargetPlatformOverride = null;
    debugWebOverride = null;
  });
  await tester.pumpWidget(
    ProviderScope(
      overrides: harness.overrides(config: config, extra: extraOverrides),
      child: PageVoiceApp(
        routerConfig: createAppRouter(initialLocation: initialLocation),
        forcedTextDirection: textDirection,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// Unmounts the app inside the test body so Riverpod disposes drift stream
/// queries (which schedule a zero-duration timer) before invariant checks.
Future<void> unmountPageVoiceApp(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(milliseconds: 10));
  await tester.pump();
}

Uint8List multiByte(List<int> bytes) => Uint8List.fromList(bytes);
