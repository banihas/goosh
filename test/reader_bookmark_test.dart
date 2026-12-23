import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_system_speech_backend.dart';
import 'support/reader_fixtures.dart';
import 'support/test_harness.dart';

Future<void> _waitReady(ProviderContainer container, String hash) async {
  for (var i = 0; i < 300; i++) {
    final state = container.read(readerControllerProvider(hash));
    if (state.ready || (!state.loading && state.error != null)) return;
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  fail('ReaderController did not become ready');
}

Future<void> _flush() => Future<void>.delayed(const Duration(milliseconds: 20));

Future<({ProviderContainer container, ReaderController controller})> _openBook(
  TestHarness harness,
  String hash,
  ExtractionResult book, {
  Size viewport = const Size(360, 560),
  bool twoPage = false,
}) async {
  await seedSimpleBook(harness, hash: hash, book: book);
  final container = ProviderContainer(overrides: harness.overrides());
  addTearDown(container.dispose);
  container.listen(readerControllerProvider(hash), (_, _) {});
  await _waitReady(container, hash);
  final controller = container.read(readerControllerProvider(hash).notifier);
  controller.updateLayout(viewport, twoPage: twoPage);
  await _flush();
  return (container: container, controller: controller);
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

bool _hasSliceAt(ReaderState state, String paragraphId, int offset) {
  return state.currentSlices.any(
    (slice) =>
        slice.paragraphId == paragraphId &&
        offset >= slice.startOffset &&
        (offset < slice.endOffset || offset == slice.startOffset),
  );
}

Paragraph _paragraph(List<Paragraph> paragraphs, String id) =>
    paragraphs.firstWhere((p) => p.id == id);

int _sentenceIndex(Paragraph paragraph, int sentenceNumber) {
  final text = paragraph.content;
  final needle = text.indexOf('sentence number $sentenceNumber ');
  expect(needle, greaterThanOrEqualTo(0));
  final previousPeriod = text.lastIndexOf('.', needle - 1);
  if (previousPeriod < 0) return 0;
  var start = previousPeriod + 1;
  while (start < needle && text[start] == ' ') {
    start++;
  }
  return start;
}

int _sentenceEndOf(Paragraph paragraph, int sentenceNumber) {
  final start = _sentenceIndex(paragraph, sentenceNumber);
  final end = paragraph.content.indexOf('.', start);
  expect(end, greaterThan(start));
  return end + 1;
}

Future<void> _configureSystemTts(TestHarness harness) {
  return harness.repository.saveTtsSettingsJson(
    const TtsSettings(
      providerId: kSystemTtsProviderId,
      voiceId: 'voice-one',
      speed: 1.0,
    ).encode(),
  );
}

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

  test('new book bookmark defaults to first visible sentence and page turns keep position aligned', () async {
    const hash = 'bm-default';
    final opened = await _openBook(
      harness,
      hash,
      multiSectionBook(linesPerParagraph: 6),
    );
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    expect(state.narrationBookmark, isNotNull);
    expect(
      state.narrationBookmark!.paragraphId,
      state.currentSlices.first.paragraphId,
    );
    expect(state.narrationBookmark!.startOffset, 0);
    expect(state.narrationBookmark!.endOffset, greaterThan(0));

    final initialBookmark = state.narrationBookmark!;
    controller.nextPage();
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.pageIndex, 1);
    // Reading ahead persists reading progress but does not move the
    // separately persisted listening anchor.
    expect(state.narrationBookmark, initialBookmark);
    final saved = await harness.repository.getReadingPosition(hash);
    expect(saved, isNotNull);
    expect(saved!.paragraphId, state.currentSlices.first.paragraphId);
    expect(saved.charOffset, state.currentSlices.first.startOffset);
    final listening = await harness.repository.getListeningPosition(hash);
    expect(listening, isNotNull);
    expect(listening!.paragraphId, initialBookmark.paragraphId);
    expect(listening.charOffset, initialBookmark.startOffset);

    controller.previousPage();
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.pageIndex, 0);
    expect(
      _hasSliceAt(
        state,
        state.narrationBookmark!.paragraphId,
        state.narrationBookmark!.startOffset,
      ),
      isTrue,
    );
  });

  test('set listening start snaps to sentence start, updates position, and restores across reopen', () async {
    const hash = 'bm-select';
    final opened = await _openBook(
      harness,
      hash,
      multiSectionBook(linesPerParagraph: 8),
    );
    final container = opened.container;
    final controller = opened.controller;
    final paragraphs = await harness.repository.getParagraphs(hash);
    final target = _paragraph(paragraphs, 'p000016');
    final sentenceOffset = _sentenceIndex(target, 1);

    final bookmark = await controller.setListeningStart(
      target.id,
      sentenceOffset,
    );
    expect(bookmark, isNotNull);
    expect(bookmark!.paragraphId, target.id);
    expect(bookmark.startOffset, sentenceOffset);
    expect(bookmark.endOffset, greaterThan(bookmark.startOffset));
    expect(
      _hasSliceAt(
        container.read(readerControllerProvider(hash)),
        bookmark.paragraphId,
        bookmark.startOffset,
      ),
      isTrue,
    );
    var saved = await harness.repository.getListeningPosition(hash);
    expect(saved, isNotNull);
    expect(saved!.paragraphId, target.id);
    expect(saved.charOffset, bookmark.startOffset);
    // Explicit listening selection does not overwrite reading progress.
    expect(await harness.repository.getReadingPosition(hash), isNull);

    // Moving to another sentence inside the same paragraph updates the
    // bookmark to that exact sentence start.
    final nextSentence = _sentenceIndex(target, 2);
    final moved = await controller.setListeningStart(target.id, nextSentence);
    expect(moved!.startOffset, nextSentence);
    expect(moved.endOffset, greaterThan(nextSentence));

    // Explicitly selecting the paragraph start moves the bookmark to offset 0.
    final paragraphStart = await controller.setListeningStart(target.id, 0);
    expect(paragraphStart, isNotNull);
    expect(paragraphStart!.startOffset, 0);
    await _flush();
    saved = await harness.repository.getListeningPosition(hash);
    expect(saved!.paragraphId, target.id);
    expect(saved.charOffset, 0);
    expect(
      container
          .read(readerControllerProvider(hash))
          .narrationBookmark!
          .startOffset,
      0,
    );
  });

  test('legacy saved position mid-sentence restores sentence bookmark and lands on its page', () async {
    const hash = 'bm-legacy';
    final book = multiSectionBook(linesPerParagraph: 8);
    await seedSimpleBook(harness, hash: hash, book: book);
    final paragraphs = await harness.repository.getParagraphs(hash);
    final target = _paragraph(paragraphs, 'p000016');
    final rawOffset = _sentenceIndex(target, 1) + 5;
    await harness.repository.saveReadingPosition(
      bookId: hash,
      chapterId: target.chapterId,
      paragraphId: target.id,
      charOffset: rawOffset,
      percent: 0.9,
      finished: false,
    );
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider(hash), (_, _) {});
    await _waitReady(container, hash);
    final controller = container.read(readerControllerProvider(hash).notifier);
    controller.updateLayout(const Size(360, 560), twoPage: false);
    await _flush();
    final state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 2);
    final bookmark = state.narrationBookmark!;
    expect(bookmark.paragraphId, target.id);
    expect(bookmark.startOffset, _sentenceIndex(target, 1));
    expect(bookmark.endOffset, greaterThan(bookmark.startOffset));
    expect(
      _hasSliceAt(state, bookmark.paragraphId, bookmark.startOffset),
      isTrue,
    );
  });

  testWidgets(
    'reader shows bookmark marker, restores it after reopen, and Play starts at the saved sentence',
    (tester) async {
      final fake = FakeSystemSpeechBackend();
      harness = await TestHarness.create(systemSpeechBackend: fake);
      const hash = 'bm-widget';
      await _configureSystemTts(harness);
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 8),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final controller = container.read(
        readerControllerProvider(hash).notifier,
      );
      final paragraphs = await tester.runAsync(
        () => harness.repository.getParagraphs(hash),
      );
      final initial = container.read(readerControllerProvider(hash));
      expect(initial.narrationBookmark, isNotNull);
      expect(
        tester
            .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
            .where(
              (widget) =>
                  widget.slice.paragraphId ==
                      initial.narrationBookmark!.paragraphId &&
                  widget.bookmarkStart ==
                      initial.narrationBookmark!.startOffset &&
                  widget.bookmarkEnd == initial.narrationBookmark!.endOffset,
            ),
        isNotEmpty,
      );
      final target = _paragraph(paragraphs!, 'p000016');
      final sentenceOffset = _sentenceIndex(target, 2);
      final sentenceEnd = target.content.indexOf('.', sentenceOffset) + 1;
      final bookmark = await controller.setListeningStart(
        target.id,
        sentenceOffset,
      );
      expect(bookmark, isNotNull);
      await tester.pumpAndSettle();
      expect(bookmark!.startOffset, sentenceOffset);
      expect(bookmark.endOffset, sentenceEnd);
      final stateAfterSelect = container.read(readerControllerProvider(hash));
      expect(stateAfterSelect.narrationBookmark, bookmark);
      expect(
        _hasSliceAt(stateAfterSelect, target.id, bookmark.startOffset),
        isTrue,
      );

      // Marker is rendered on the exact starting sentence before playback.
      final sliceWidgets = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .toList();
      final markedBefore = sliceWidgets.where(
        (widget) =>
            widget.slice.paragraphId == target.id &&
            widget.bookmarkStart == bookmark.startOffset &&
            widget.bookmarkEnd == bookmark.endOffset,
      );
      expect(
        markedBefore,
        isNotEmpty,
        reason:
            'widgets=${sliceWidgets.map((w) => '${w.slice.paragraphId}:${w.bookmarkStart}-${w.bookmarkEnd}:${w.slice.startOffset}-${w.slice.endOffset}').toList()} '
            'state=${stateAfterSelect.chapterIndex}/${stateAfterSelect.pageIndex}',
      );

      await unmountPageVoiceApp(tester);

      // Reopen the app: saved bookmark restores, lands on its page, marker
      // still visible, and Play begins at that sentence instead of page top.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      final container2 = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final restored = container2.read(readerControllerProvider(hash));
      expect(restored.narrationBookmark, bookmark);
      expect(restored.chapterIndex, 2);
      expect(
        _hasSliceAt(restored, bookmark.paragraphId, bookmark.startOffset),
        isTrue,
      );
      final markedRestored = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.slice.paragraphId == target.id &&
                widget.bookmarkStart == bookmark.startOffset &&
                widget.bookmarkEnd == bookmark.endOffset,
          );
      expect(markedRestored, isNotEmpty);

      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'play started at bookmark',
      );
      expect(
        fake.speaks.first.text.startsWith(
          target.content.substring(bookmark.startOffset, bookmark.endOffset),
        ),
        isTrue,
        reason: 'spoken text should start at the bookmarked sentence',
      );
      expect(harness.engine.state.currentSegment?.paragraphId, target.id);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'Listen from here and selection callbacks update bookmark and restart an active session',
    (tester) async {
      final fake = FakeSystemSpeechBackend();
      harness = await TestHarness.create(systemSpeechBackend: fake);
      const hash = 'bm-active';
      await _configureSystemTts(harness);
      await seedSimpleBook(
        harness,
        hash: hash,
        book: multiSectionBook(linesPerParagraph: 6),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final readerController = container.read(
        readerControllerProvider(hash).notifier,
      );
      final paragraphs = (await tester.runAsync(
        () => harness.repository.getParagraphs(hash),
      ))!;
      final target = _paragraph(paragraphs, 'p000008');
      final sentenceOffset = _sentenceIndex(target, 1);
      final sentenceEnd = target.content.indexOf('.', sentenceOffset) + 1;

      // Start playback from the initial bookmark.
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'initial narration playing',
      );

      // Visible slices expose the selection actions and marker callbacks.
      final visible = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where((widget) => widget.slice.text.isNotEmpty)
          .toList();
      expect(visible, isNotEmpty);
      expect(visible.first.onSetListeningStart, isNotNull);
      expect(visible.first.onListenFromHere, isNotNull);
      expect(visible.first.onStartFromParagraph, isNotNull);

      // Calling Listen from here on an active session restarts at that exact
      // sentence and updates the bookmark/marker, not corrupting the queue.
      await readerController.listenFromHere(target.id, sentenceOffset);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId == target.id &&
            fake.speaks.isNotEmpty,
        reason: 'restarted at chosen sentence',
      );
      final state = container.read(readerControllerProvider(hash));
      expect(state.narrationBookmark!.paragraphId, target.id);
      expect(state.narrationBookmark!.startOffset, sentenceOffset);
      expect(state.autoFollow, isTrue);
      expect(
        fake.speaks.last.text.startsWith(
          target.content.substring(sentenceOffset, sentenceEnd),
        ),
        isTrue,
      );

      // Set listening start moves the bookmark without speaking and stops the
      // active session so the next Play uses the new location.
      final other = _paragraph(paragraphs, 'p000014');
      final otherOffset = _sentenceIndex(other, 2);
      final speaksBefore = fake.speaks.length;
      final ok = await readerController.setListeningStart(
        other.id,
        otherOffset,
      );
      expect(ok, isNotNull);
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.idle,
        reason: 'active session stopped after moving start',
      );
      expect(fake.speaks.length, speaksBefore);
      final moved = container.read(readerControllerProvider(hash));
      expect(moved.narrationBookmark!.paragraphId, other.id);
      expect(moved.narrationBookmark!.startOffset, otherOffset);
      expect(_hasSliceAt(moved, other.id, otherOffset), isTrue);

      // Start from paragraph begins at the paragraph start and updates the
      // bookmark accordingly.
      final started = await readerController.startFromParagraph(other.id);
      expect(started, isTrue);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId == other.id,
        reason: 'started from paragraph',
      );
      final fromParagraphState = container.read(readerControllerProvider(hash));
      expect(fromParagraphState.narrationBookmark!.paragraphId, other.id);
      expect(fromParagraphState.narrationBookmark!.startOffset, 0);
      expect(
        fake.speaks.last.text.startsWith(
          other.content.substring(0, _sentenceEndOf(other, 0)),
        ),
        isTrue,
      );
      await unmountPageVoiceApp(tester);
    },
  );

  test('trimTtsSegmentToOffset starts playback at the bookmark sentence', () {
    const segment = TtsSegment(
      id: 'p1:0-11',
      paragraphId: 'p1',
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      sourcePage: 1,
      startOffset: 0,
      endOffset: 11,
      text: 'Hello world',
    );
    final trimmed = trimTtsSegmentToOffset(segment, 5)!;
    expect(trimmed.text, 'world');
    expect(trimmed.startOffset, 6);
    expect(trimmed.endOffset, 11);
    expect(trimmed.originalRangesForFiltered(0, 5), [(start: 6, end: 11)]);
    expect(trimTtsSegmentToOffset(segment, 0), isNull);

    const filtered = TtsSegment(
      id: 'p1:0-11',
      paragraphId: 'p1',
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      sourcePage: 1,
      startOffset: 0,
      endOffset: 11,
      text: 'Hello world',
      offsetSpans: [
        TtsOffsetSpan(
          filteredStart: 0,
          filteredEnd: 11,
          originalStart: 0,
          originalEnd: 11,
        ),
      ],
    );
    final trimmedFiltered = trimTtsSegmentToOffset(filtered, 5)!;
    expect(trimmedFiltered.text, 'world');
    expect(trimmedFiltered.startOffset, 6);
    expect(trimmedFiltered.originalRangesForFiltered(0, 5), [
      (start: 6, end: 11),
    ]);
  });

  testWidgets(
    'ReaderSliceText renders a bookmark cue distinct from highlights',
    (tester) async {
      const palette = PageVoiceTheme.readerRosePineDawn;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ReaderSliceText(
              slice: const PageSlice(
                paragraphId: 'p1',
                text: 'Hello world',
                startOffset: 0,
                endOffset: 11,
                blockKind: ParagraphKind.body,
                sourcePage: 1,
              ),
              style: const TextStyle(fontFamily: 'Literata', fontSize: 18),
              palette: palette,
              highlights: [
                Highlight(
                  id: 'h1',
                  bookId: 'b1',
                  chapterId: 'c1',
                  paragraphId: 'p1',
                  startOffset: 6,
                  endOffset: 11,
                  color: 'yellow',
                  createdAt: DateTime(2026),
                  updatedAt: DateTime(2026),
                  deletedAt: null,
                  dirty: false,
                ),
              ],
              bookmarkStart: 0,
              bookmarkEnd: 5,
              narrationStart: 6,
              narrationEnd: 11,
              onHighlight: (_, _) {},
              onRemoveHighlights: (_, _) {},
            ),
          ),
        ),
      );
      final selectable = tester.widget<SelectableText>(
        find.byType(SelectableText),
      );
      final spans = (selectable.textSpan as TextSpan).children!
          .cast<TextSpan>()
          .toList();
      expect(spans.map((s) => s.text).toList(), ['Hello', ' ', 'world']);
      final bookmarkStyle = spans[0].style!;
      final narrationStyle = spans[2].style!;
      expect(bookmarkStyle.decoration, TextDecoration.underline);
      expect(bookmarkStyle.decorationStyle, TextDecorationStyle.dashed);
      expect(bookmarkStyle.decorationColor, palette.accent);
      expect(bookmarkStyle.backgroundColor, isNot(palette.highlight));
      expect(
        bookmarkStyle.backgroundColor,
        isNot(palette.accent.withValues(alpha: 0.26)),
      );
      expect(
        narrationStyle.backgroundColor,
        palette.accent.withValues(alpha: 0.26),
      );
      expect(narrationStyle.decoration, isNull);
    },
  );
}
