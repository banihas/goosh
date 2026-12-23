import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/original_page_pane.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/reader/reader_styles.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_system_speech_backend.dart';
import 'support/reader_fixtures.dart';
import 'support/test_harness.dart';

Future<void> _waitReady(ProviderContainer container, String hash) async {
  for (var i = 0; i < 300; i++) {
    final state = container.read(readerControllerProvider(hash));
    if (state.ready) return;
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  fail('ReaderController did not become ready');
}

Future<void> _flush() => Future<void>.delayed(const Duration(milliseconds: 30));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  test(
    'spacing, measure, continuous mode and ruler settings round trip locally',
    () {
      final defaultsJson = ReaderSettings.defaults.encode();
      expect(defaultsJson, isNot(contains('paragraphSpacing')));
      expect(defaultsJson, isNot(contains('letterSpacing')));
      expect(defaultsJson, isNot(contains('wordSpacing')));
      expect(defaultsJson, isNot(contains('measureChars')));
      expect(defaultsJson, isNot(contains('readingMode')));
      expect(defaultsJson, isNot(contains('readingRuler')));

      const settings = ReaderSettings(
        fontSize: 20,
        lineHeight: 1.7,
        paragraphSpacing: 1.6,
        letterSpacing: 0.12,
        wordSpacing: 0.16,
        measureChars: 52,
        layoutMode: ReaderLayoutMode.continuous,
        readingRuler: true,
      );
      final encoded = settings.encode();
      expect(encoded, contains('"paragraphSpacing":1.6'));
      expect(encoded, contains('"letterSpacing":0.12'));
      expect(encoded, contains('"wordSpacing":0.16'));
      expect(encoded, contains('"measureChars":52'));
      expect(encoded, contains('"readingMode":"continuous"'));
      expect(encoded, contains('"readingRuler":true'));
      expect(ReaderSettings.decode(encoded), settings);

      final stripped = stripLocalOnlyReaderSettings(encoded);
      for (final key in [
        'paragraphSpacing',
        'letterSpacing',
        'wordSpacing',
        'measureChars',
        'readingMode',
        'readingRuler',
      ]) {
        expect(stripped, isNot(contains(key)), reason: key);
      }
      expect(stripped, contains('"fontSize":20'));

      final merged = mergeLocalReaderSettings(
        remoteJson: const ReaderSettings(fontSize: 22).encode(),
        localJson: encoded,
      );
      final mergedDecoded = ReaderSettings.decode(merged);
      expect(mergedDecoded.fontSize, 22);
      expect(mergedDecoded.paragraphSpacing, 1.6);
      expect(mergedDecoded.measureChars, 52);
      expect(mergedDecoded.layoutMode, ReaderLayoutMode.continuous);
      expect(mergedDecoded.readingRuler, isTrue);

      final clamped = ReaderSettings.fromJson({
        'paragraphSpacing': 99,
        'letterSpacing': -1,
        'wordSpacing': 99,
        'measureChars': 5,
        'readingMode': 'nonsense',
        'readingRuler': 'yes',
      });
      expect(clamped.paragraphSpacing, ReaderSettings.maxParagraphSpacing);
      expect(clamped.letterSpacing, ReaderSettings.minLetterSpacing);
      expect(clamped.wordSpacing, ReaderSettings.maxWordSpacing);
      expect(clamped.measureChars, ReaderSettings.minMeasureChars);
      expect(clamped.layoutMode, ReaderLayoutMode.paginated);
      expect(clamped.readingRuler, isFalse);
    },
  );

  test('paginationStyle applies paragraph, letter and word spacing', () {
    const settings = ReaderSettings(
      fontSize: 20,
      lineHeight: 1.6,
      paragraphSpacing: 1.5,
      letterSpacing: 0.12,
      wordSpacing: 0.16,
    );
    final style = paginationStyleFor(settings, PageVoiceTheme.readerRosePineDawn);
    expect(style.bodyStyle.letterSpacing, closeTo(2.4, 0.001));
    expect(style.bodyStyle.wordSpacing, closeTo(3.2, 0.001));
    expect(style.paragraphSpacing, closeTo(30, 0.001));
    expect(style.headingSpacing, closeTo(37, 0.001));
    expect(style.inlineCodeStyle?.fontFamily, 'RobotoMono');
  });

  test(
    'spacing and measure repaginate while preserving the reading anchor',
    () async {
      const hash = 'depth-repage';
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 6),
      );
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      container.listen(readerControllerProvider(hash), (_, _) {});
      await _waitReady(container, hash);
      final controller = container.read(
        readerControllerProvider(hash).notifier,
      );
      controller.updateLayout(const Size(360, 560), twoPage: false);
      await _flush();
      controller.nextPage();
      await _flush();
      var state = container.read(readerControllerProvider(hash));
      final anchorParagraph = state.currentSlices.first.paragraphId;
      final anchorOffset = state.currentSlices.first.startOffset;
      final pagesBefore = state.pageCount;

      await controller.updateSettings(
        const ReaderSettings(
          fontSize: 18,
          paragraphSpacing: 1.8,
          letterSpacing: 0.16,
          wordSpacing: 0.20,
          measureChars: 40,
        ),
      );
      await _flush();
      state = container.read(readerControllerProvider(hash));
      expect(state.pageCount, greaterThanOrEqualTo(pagesBefore));
      expect(
        state.currentSlices.any(
          (slice) =>
              slice.paragraphId == anchorParagraph &&
              anchorOffset >= slice.startOffset &&
              anchorOffset < slice.endOffset,
        ),
        isTrue,
      );
      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"paragraphSpacing":1.8'));
      expect(row.readerJson, contains('"letterSpacing":0.16'));
      expect(row.readerJson, contains('"wordSpacing":0.2'));
      expect(row.readerJson, contains('"measureChars":40'));
      expect(row.dirty, isTrue);

      // Two-page and vertical layouts also honor the spacing update.
      controller.updateLayout(const Size(900, 640), twoPage: true);
      await _flush();
      state = container.read(readerControllerProvider(hash));
      expect(state.twoPage, isTrue);
      await controller.updateSettings(
        state.settings.copyWith(orientation: ReaderOrientation.vertical),
      );
      await _flush();
      state = container.read(readerControllerProvider(hash));
      expect(state.settings.orientation, ReaderOrientation.vertical);
      expect(state.currentSlices, isNotEmpty);
    },
  );

  testWidgets(
    'appearance spacing sliders persist and repaginate; continuous mode scrolls, jumps, tracks TOC, restores and narrates',
    (tester) async {
      const hash = 'depth-continuous';
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 7),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(430, 840),
        platform: TargetPlatform.android,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      expect(find.byKey(const Key('reader-page-view')), findsOneWidget);

      // Spacing slider in Appearance changes layout and persists locally.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(
        find.byKey(const Key('paragraph-spacing-slider')),
      );
      await tester.pumpAndSettle();
      await tester.drag(
        find.byKey(const Key('paragraph-spacing-slider')),
        const Offset(120, 0),
      );
      await tester.pumpAndSettle();
      var state = container.read(readerControllerProvider(hash));
      expect(state.settings.paragraphSpacing, greaterThan(0.75));
      expect(find.textContaining('em'), findsWidgets);

      // Switch to continuous scroll.
      await tester.ensureVisible(find.byKey(const Key('reading-mode-segment')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('segment-continuous-scroll')));
      await tester.pumpAndSettle();
      await tester.tapAt(const Offset(4, 4));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('continuous-reader')), findsOneWidget);
      expect(find.byKey(const Key('reader-page-view')), findsNothing);
      expect(find.byKey(const Key('page-nav-bar')), findsNothing);
      expect(find.byKey(const Key('listening-ribbon')), findsOneWidget);
      expect(
        find.byWidgetPredicate((widget) {
          final key = widget.key;
          return key is Key && key.toString().contains('continuous-gutter-');
        }),
        findsWidgets,
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('reader-footer-page'))).data,
        'Continuous scroll',
      );
      state = container.read(readerControllerProvider(hash));
      expect(state.settings.layoutMode, ReaderLayoutMode.continuous);
      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"readingMode":"continuous"'));

      // Scroll updates position and persists after the debounce.
      final beforeParagraph = state.currentSlices.first.paragraphId;
      await tester.drag(
        find.byKey(const Key('continuous-reader')),
        const Offset(0, -900),
      );
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 400));
      state = container.read(readerControllerProvider(hash));
      expect(state.settings.layoutMode, ReaderLayoutMode.continuous);
      final saved = await harness.repository.getReadingPosition(hash);
      expect(saved, isNotNull);
      expect(
        saved!.paragraphId != beforeParagraph ||
            saved.charOffset > 0 ||
            saved.percent > 0,
        isTrue,
      );

      // TOC jump in continuous mode scrolls to Chapter Two and updates footer.
      await tester.ensureVisible(find.byKey(const Key('contents-toggle')));
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('toc-t0005')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 1);
      expect(state.activeTocEntryId, 't0005');
      expect(
        tester
            .widget<Text>(find.byKey(const Key('reader-footer-chapter')))
            .data,
        'Chapter Two',
      );

      // In-book search jumps in continuous mode and highlights the match.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Search in book'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('in-book-search-field')),
        'Charlie0',
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-search-result-0')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-search-close')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.searchHighlight, isNotNull);
      expect(state.chapterIndex, 2);

      // Reading ruler toggle shows transient band over continuous reading.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('reading-ruler-switch')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reading-ruler-switch')));
      await tester.pumpAndSettle();
      await tester.tapAt(const Offset(4, 4));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reading-ruler-band')), findsOneWidget);
      expect(
        find.ancestor(
          of: find.byKey(const Key('reading-ruler-band')),
          matching: find.byType(IgnorePointer),
        ),
        findsWidgets,
      );

      // Restart restores continuous mode, ruler and reading position.
      final savedAfter = await harness.repository.getReadingPosition(hash);
      await unmountPageVoiceApp(tester);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(430, 840),
        platform: TargetPlatform.android,
      );
      expect(find.byKey(const Key('continuous-reader')), findsOneWidget);
      expect(find.byKey(const Key('reading-ruler-band')), findsOneWidget);
      await tester.pump(const Duration(milliseconds: 120));
      final restarted = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      ).read(readerControllerProvider(hash));
      expect(restarted.settings.layoutMode, ReaderLayoutMode.continuous);
      expect(restarted.settings.readingRuler, isTrue);
      expect(restarted.chapterIndex, 2);
      expect(restarted.bookPercent, greaterThan(0.5));
      expect(restarted.activeTocEntryId, isNotNull);
      final savedRestarted = await harness.repository.getReadingPosition(hash);
      expect(savedRestarted!.paragraphId, savedAfter!.paragraphId);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'continuous mode works with original page view, narration auto-follow, and manual scroll handoff',
    (tester) async {
      final fake = FakeSystemSpeechBackend();
      harness = await TestHarness.create(systemSpeechBackend: fake);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          voiceId: 'voice-one',
          speed: 1.0,
        ).encode(),
      );
      await harness.repository.saveReaderSettingsJson(
        ReaderSettings.defaults
            .copyWith(layoutMode: ReaderLayoutMode.continuous)
            .encode(),
      );
      const hash = 'depth-narration';
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 6),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(430, 840),
        platform: TargetPlatform.android,
        extraOverrides: [
          originalPageContentBuilderProvider.overrideWithValue(
            (context, pdfPath, targetPage, palette) =>
                Center(child: Text('PDF page $targetPage')),
          ),
        ],
      );
      expect(find.byKey(const Key('continuous-reader')), findsOneWidget);

      // Original page view adapts and returns to continuous reading.
      await tester.tap(find.byKey(const Key('original-page-toggle')));
      await tester.pumpAndSettle();
      expect(find.textContaining('PDF page'), findsOneWidget);
      expect(find.byKey(const Key('reading-view-button')), findsOneWidget);
      await tester.tap(find.byKey(const Key('reading-view-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('continuous-reader')), findsOneWidget);

      // Start narration; auto-follow jumps to the active sentence.
      await tester.tap(find.byKey(const Key('play-pause-button')));
      for (
        var i = 0;
        i < 200 && harness.engine.state.status != NarrationStatus.playing;
        i++
      ) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      await tester.pump(const Duration(milliseconds: 60));
      expect(harness.engine.state.status, NarrationStatus.playing);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      var state = container.read(readerControllerProvider(hash));
      expect(state.narrationHighlight, isNotNull);
      expect(state.autoFollow, isTrue);
      expect(state.jumpParagraphId, state.narrationHighlight!.paragraphId);

      // Manual scroll during narration yields auto-follow and shows the chip.
      await tester.drag(
        find.byKey(const Key('continuous-reader')),
        const Offset(0, -400),
      );
      await tester.pump(const Duration(milliseconds: 50));
      state = container.read(readerControllerProvider(hash));
      expect(state.autoFollow, isFalse);
      expect(find.byKey(const Key('follow-narration-chip')), findsOneWidget);
      await tester.tap(find.byKey(const Key('follow-narration-chip')));
      await tester.pumpAndSettle();
      expect(container.read(readerControllerProvider(hash)).autoFollow, isTrue);
      await harness.engine.stop();
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'reading ruler stays default off, works with pointer and touch, and does not block page turns',
    (tester) async {
      const hash = 'depth-ruler';
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 5),
      );
      // Web/wide pointer target.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(1100, 800),
        platform: TargetPlatform.macOS,
      );
      expect(find.byKey(const Key('reading-ruler-band')), findsNothing);
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('reading-ruler-switch')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reading-ruler-switch')));
      await tester.pumpAndSettle();
      await tester.tapAt(const Offset(4, 4));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reading-ruler-band')), findsOneWidget);
      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"readingRuler":true'));
      final state0 = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      ).read(readerControllerProvider(hash));
      final pageBefore = state0.pageIndex;
      final gesture = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await gesture.addPointer(location: const Offset(500, 400));
      await gesture.moveTo(const Offset(520, 360));
      await gesture.removePointer();
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
      await tester.pumpAndSettle();
      expect(
        ProviderScope.containerOf(tester.element(find.byType(ReaderScreen)))
            .read(readerControllerProvider(hash))
            .pageIndex,
        greaterThan(pageBefore),
      );
      await unmountPageVoiceApp(tester);

      // Touch target: band present, tap to move, swipe still turns pages.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 820),
        platform: TargetPlatform.android,
      );
      expect(find.byKey(const Key('reading-ruler-band')), findsOneWidget);
      final touch = await tester.startGesture(const Offset(210, 420));
      await touch.moveBy(const Offset(0, 30));
      await touch.up();
      await tester.pump();
      final before = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      ).read(readerControllerProvider(hash));
      final beforeIndex = before.pageIndex;
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(-360, 0),
      );
      await tester.pumpAndSettle();
      final after = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      ).read(readerControllerProvider(hash));
      expect(after.pageIndex, greaterThan(beforeIndex));
      await unmountPageVoiceApp(tester);
    },
  );
}
