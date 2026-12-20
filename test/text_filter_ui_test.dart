import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/text_filter_settings.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/test_harness.dart';

const _filterHash = 'book-text-filter';

class _FakeTtsProvider implements TtsProvider {
  @override
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];

  @override
  Future<List<TtsModel>> models(String apiKey) async => const [
    TtsModel(
      id: 'model-a',
      name: 'Model A',
      supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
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
    synthesized.add(text);
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([1, text.length & 0xFF, 2]),
    );
  }
}

Future<void> _seedFilterBook(TestHarness harness) async {
  final pdfPath = harness.store.pdfPathFor(_filterHash);
  await harness.store.storePdfBytes(
    Uint8List.fromList(const [0x25, 0x50, 0x44, 0x46]),
    _filterHash,
  );
  const bodyText =
      'Alpha (skip me) beta https://example.com end.';
  const mathText = 'Equation: x^2 + y^2 = r^2';
  const captionText = 'Figure 1: Caption line.';
  final result = ExtractionResult(
    title: 'Filter Book',
    author: 'Test Author',
    pageCount: 1,
    chapters: const [
      ExtractedChapter(
        id: 'c0001',
        title: 'Chapter One',
        orderIndex: 0,
        startPage: 1,
      ),
    ],
    paragraphs: const [
      ExtractedParagraph(
        id: 'p000001',
        chapterId: 'c0001',
        orderIndex: 0,
        kind: ParagraphKind.heading,
        text: 'Chapter One',
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000002',
        chapterId: 'c0001',
        orderIndex: 1,
        kind: ParagraphKind.body,
        text: bodyText,
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000003',
        chapterId: 'c0001',
        orderIndex: 2,
        kind: ParagraphKind.body,
        text: captionText,
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000004',
        chapterId: 'c0001',
        orderIndex: 3,
        kind: ParagraphKind.body,
        text: mathText,
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000005',
        chapterId: 'c0001',
        orderIndex: 4,
        kind: ParagraphKind.body,
        text: 'Tail paragraph for narration.',
        sourcePage: 1,
      ),
    ],
    tocEntries: const [
      ExtractedTocEntry(
        id: 't0001',
        parentId: null,
        title: 'Chapter One',
        depth: 0,
        orderIndex: 0,
        targetChapterId: 'c0001',
        targetParagraphId: 'p000001',
      ),
    ],
    coverJpeg: null,
    paragraphLayouts: [
      ExtractedParagraphLayout(
        paragraphId: 'p000002',
        layout: ParagraphLayout(
          bounds: const [0.1, 0.2, 0.9, 0.3],
          spans: [
            LayoutSpan(
              start: 0,
              end: bodyText.length,
              left: 0.1,
              top: 0.2,
              right: 0.9,
              bottom: 0.3,
            ),
          ],
        ),
      ),
      ExtractedParagraphLayout(
        paragraphId: 'p000003',
        layout: ParagraphLayout(
          bounds: const [0.1, 0.4, 0.9, 0.43],
          spans: [
            LayoutSpan(
              start: 0,
              end: captionText.length,
              left: 0.1,
              top: 0.4,
              right: 0.9,
              bottom: 0.43,
            ),
          ],
          structural: const {StructuralCategory.figureCaption},
        ),
      ),
      ExtractedParagraphLayout(
        paragraphId: 'p000004',
        layout: ParagraphLayout(
          bounds: const [0.1, 0.5, 0.9, 0.54],
          spans: [
            LayoutSpan(
              start: 0,
              end: mathText.length,
              left: 0.1,
              top: 0.5,
              right: 0.9,
              bottom: 0.54,
            ),
          ],
          structural: const {StructuralCategory.mathFormula},
        ),
      ),
    ],
  );
  await harness.repository.persistExtraction(
    hash: _filterHash,
    result: result,
    sourceFileName: 'filter_book.pdf',
    localPdfPath: pdfPath,
    extractionVersion: kExtractionVersion,
  );
}

Future<ProviderContainer> _container(WidgetTester tester) async {
  return ProviderScope.containerOf(tester.element(find.byType(ReaderScreen)));
}

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  int maxTicks = 300,
}) async {
  for (var i = 0; i < maxTicks && !condition(); i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  expect(condition(), isTrue);
  await tester.pump(const Duration(milliseconds: 10));
}

Future<void> _settle(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 30));
  await tester.pump(const Duration(milliseconds: 30));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late _FakeTtsProvider provider;
  late MemoryTtsCredentialStore credentials;

  setUp(() async {
    provider = _FakeTtsProvider();
    harness = await TestHarness.create(ttsProviders: {'openrouter': provider});
    credentials = harness.credentials as MemoryTtsCredentialStore;
  });
  tearDown(() async {
    await harness.dispose();
  });

  testWidgets(
    'three-dots menu opens Text Filter; all tabs, toggles and margins persist',
    (tester) async {
      await _seedFilterBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_filterHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await _settle(tester);

      var container = await _container(tester);
      var state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter, TextFilterSettings.defaults);
      expect(state.textFilter.isDefault, isTrue);

      // Open the overflow menu and Text Filter.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      expect(find.text('Text Filter'), findsOneWidget);
      await tester.tap(find.byKey(const Key('text-filter-menu-item')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('text-filter-sheet')), findsOneWidget);

      // All three tabs exist and Skip Text is initially active.
      expect(find.text('Skip Text'), findsOneWidget);
      expect(find.text('AI Filter (PDF)'), findsOneWidget);
      expect(find.text('Margins (PDF)'), findsOneWidget);
      for (final label in const [
        'Text inside round brackets ()',
        'Text inside square brackets []',
        'Text inside curly brackets {}',
        'URLs',
        'Superscripts and subscripts',
        'Vertical text',
      ]) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      for (final key in const [
        'filter-round-brackets',
        'filter-square-brackets',
        'filter-curly-brackets',
        'filter-urls',
        'filter-superscript-subscript',
        'filter-vertical-text',
      ]) {
        final tile = tester.widget<SwitchListTile>(find.byKey(Key(key)));
        expect(tile.value, isFalse, reason: key);
      }

      // Toggle two Skip Text filters and verify state + persisted JSON.
      await tester.tap(find.byKey(const Key('filter-round-brackets')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('filter-urls')));
      await tester.pumpAndSettle();
      container = await _container(tester);
      state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter.skipRoundBrackets, isTrue);
      expect(state.textFilter.skipUrls, isTrue);

      // AI Filter tab: note and six independent toggles.
      await tester.tap(find.byKey(const Key('text-filter-tab-ai-filter')));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('on-device PDF layout analysis'),
        findsOneWidget,
      );
      for (final label in const [
        'Headers, footers, and footnotes',
        'Figures and images',
        'Figure captions',
        'Tables, charts, and graphs',
        'Table, chart, and graph captions',
        'Mathematical formulas',
      ]) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      for (final key in const [
        'filter-headers-footers-footnotes',
        'filter-figures-images',
        'filter-figure-captions',
        'filter-tables-charts-graphs',
        'filter-table-chart-graph-captions',
        'filter-math-formulas',
      ]) {
        final tile = tester.widget<SwitchListTile>(find.byKey(Key(key)));
        expect(tile.value, isFalse, reason: key);
      }
      await tester.tap(find.byKey(const Key('filter-figure-captions')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter.skipFigureCaptions, isTrue);
      expect(state.textFilter.skipFiguresImages, isFalse);
      expect(state.textFilter.skipTableChartGraphCaptions, isFalse);

      // Margins tab: four independent controls, note, reset.
      await tester.tap(find.byKey(const Key('text-filter-tab-margins')));
      await tester.pumpAndSettle();
      expect(find.textContaining('OCR margin re-scanning is out of scope'), findsOneWidget);
      for (final label in const ['Top', 'Bottom', 'Left', 'Right']) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      for (final key in const [
        'margin-top-control',
        'margin-bottom-control',
        'margin-left-control',
        'margin-right-control',
      ]) {
        expect(tester.widget<Slider>(find.byKey(Key(key))).value, 0);
      }
      tester.widget<Slider>(find.byKey(const Key('margin-top-control')))
          .onChanged!(20);
      await tester.pumpAndSettle();
      tester.widget<Slider>(find.byKey(const Key('margin-bottom-control')))
          .onChanged!(10);
      await tester.pumpAndSettle();
      tester.widget<Slider>(find.byKey(const Key('margin-left-control')))
          .onChanged!(15);
      await tester.pumpAndSettle();
      tester.widget<Slider>(find.byKey(const Key('margin-right-control')))
          .onChanged!(5);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter.marginTop, 20);
      expect(state.textFilter.marginBottom, 10);
      expect(state.textFilter.marginLeft, 15);
      expect(state.textFilter.marginRight, 5);
      await tester.tap(find.byKey(const Key('margins-reset')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter.hasMargins, isFalse);

      // Set a margin again before closing to verify persistence.
      tester.widget<Slider>(find.byKey(const Key('margin-left-control')))
          .onChanged!(25);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('text-filter-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('text-filter-sheet')), findsNothing);

      await _settle(tester);
      final saved = await harness.repository.getSettings();
      final decoded = TextFilterSettings.decode(saved.textFilterJson);
      expect(decoded.skipRoundBrackets, isTrue);
      expect(decoded.skipUrls, isTrue);
      expect(decoded.skipFigureCaptions, isTrue);
      expect(decoded.marginLeft, 25);
      expect(decoded.marginTop, 0);

      // Reload the app from scratch: controller loads persisted settings.
      await unmountPageVoiceApp(tester);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_filterHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await _settle(tester);
      container = await _container(tester);
      state = container.read(readerControllerProvider(_filterHash));
      expect(state.textFilter, decoded);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('wide browser Text Filter dialog is readable and all tabs usable', (
    tester,
  ) async {
    await _seedFilterBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_filterHash',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    await _settle(tester);
    await tester.tap(find.byKey(const Key('reader-more-menu')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('text-filter-menu-item')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('text-filter-sheet')), findsOneWidget);
    final sheetWidth = tester
        .getSize(find.byKey(const Key('text-filter-sheet')))
        .width;
    expect(sheetWidth, greaterThan(300));
    expect(sheetWidth, lessThanOrEqualTo(640));
    await tester.tap(find.byKey(const Key('text-filter-tab-ai-filter')));
    await tester.pumpAndSettle();
    expect(find.text('Mathematical formulas'), findsOneWidget);
    await tester.tap(find.byKey(const Key('filter-math-formulas')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('text-filter-tab-margins')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('margin-top-control')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'toggling filters during narration restarts cleanly with filtered text and cache keys',
    (tester) async {
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
          speed: 1.0,
        ).encode(),
      );
      await credentials.saveKey('openrouter', 'sk-filter-test-secret');
      await _seedFilterBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_filterHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await _settle(tester);

      final container = await _container(tester);
      final controller = container.read(
        readerControllerProvider(_filterHash).notifier,
      );
      await controller.refreshNarrationAvailability();
      final started = await controller.listenFromHere('p000002', 0);
      expect(started, isTrue);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId == 'p000002',
      );
      expect(
        harness.engine.state.currentSegment!.text,
        'Alpha (skip me) beta https://example.com end.',
      );
      expect(
        provider.synthesized,
        contains('Alpha (skip me) beta https://example.com end.'),
      );
      final beforeText = harness.engine.state.currentSegment!.text;

      // Toggle round brackets through the UI while narration is active.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('text-filter-menu-item')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('filter-round-brackets')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('text-filter-close')));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.text ==
                'Alpha beta https://example.com end.',
      );
      final afterText = harness.engine.state.currentSegment!.text;
      expect(afterText, isNot(beforeText));
      expect(provider.synthesized, contains(afterText));
      expect(
        ttsCacheKey(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
          text: beforeText,
        ),
        isNot(
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: 'alloy',
            text: afterText,
          ),
        ),
      );
      final entries = await harness.repository.getTtsCacheEntries();
      expect(
        entries.any(
          (entry) =>
              entry.cacheKey ==
              ttsCacheKey(
                providerId: 'openrouter',
                modelId: 'model-a',
                voiceId: 'alloy',
                text: afterText,
              ),
        ),
        isTrue,
      );
      // Active highlight ranges refer to original kept spans only.
      final highlight = container
          .read(readerControllerProvider(_filterHash))
          .narrationHighlight;
      expect(highlight, isNotNull);
      expect(highlight!.paragraphId, 'p000002');
      for (final range in highlight.ranges) {
        // Skipped "(skip me)" lives at offsets 6..15.
        expect(range.startOffset >= 6 && range.endOffset <= 15, isFalse);
      }
      await unmountPageVoiceApp(tester);
    },
  );
}
