import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/tts/listening_ribbon.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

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

Future<void> _waitFor(bool Function() condition, {String reason = ''}) async {
  final deadline = DateTime.now().add(const Duration(seconds: 3));
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

Future<void> _flush() => Future<void>.delayed(const Duration(milliseconds: 25));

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

Future<void> _configureSystemTts(TestHarness harness) {
  return harness.repository.saveTtsSettingsJson(
    const TtsSettings(
      providerId: kSystemTtsProviderId,
      voiceId: 'voice-one',
      speed: 1.0,
    ).encode(),
  );
}

Future<({ProviderContainer container, ReaderController controller})> _openBook(
  TestHarness harness,
  String hash,
  ExtractionResult book,
) async {
  await seedSimpleBook(harness, hash: hash, book: book);
  final container = ProviderContainer(overrides: harness.overrides());
  addTearDown(container.dispose);
  container.listen(readerControllerProvider(hash), (_, _) {});
  await _waitReady(container, hash);
  final controller = container.read(readerControllerProvider(hash).notifier);
  controller.updateLayout(const Size(420, 640), twoPage: false);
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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late FakeSystemSpeechBackend fake;

  setUp(() async {
    fake = FakeSystemSpeechBackend();
    harness = await TestHarness.create(systemSpeechBackend: fake);
  });
  tearDown(() async {
    await harness.dispose();
  });

  test('legacy reading bookmark seeds the initial listening position without losing reading progress', () async {
    const hash = 'listen-migrate';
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
    controller.updateLayout(const Size(420, 640), twoPage: false);
    await _flush();
    final state = container.read(readerControllerProvider(hash));
    final bookmark = state.narrationBookmark!;
    expect(bookmark.paragraphId, target.id);
    expect(bookmark.startOffset, _sentenceIndex(target, 1));
    expect(state.listeningSentenceCount, greaterThan(0));

    final reading = await harness.repository.getReadingPosition(hash);
    expect(reading, isNotNull);
    expect(reading!.paragraphId, target.id);
    expect(reading.charOffset, rawOffset);
    expect(reading.percent, 0.9);
    final listening = await harness.repository.getListeningPosition(hash);
    expect(listening, isNotNull);
    expect(listening!.paragraphId, target.id);
    expect(listening.chapterId, target.chapterId);
    expect(listening.charOffset, bookmark.startOffset);
    expect(listening.percent, greaterThan(0.8));
  });

  test('reading ahead and listening ahead stay separate and both restore on reopen', () async {
    const hash = 'listen-separate';
    final opened = await _openBook(
      harness,
      hash,
      multiSectionBook(linesPerParagraph: 7),
    );
    final container = opened.container;
    final controller = opened.controller;
    await _configureSystemTts(harness);
    final paragraphs = await harness.repository.getParagraphs(hash);
    final target = _paragraph(paragraphs, 'p000016');
    final sentenceOne = _sentenceIndex(target, 1);
    final sentenceTwo = _sentenceIndex(target, 2);

    // Reading ahead persists reading progress; listening bookmark stays.
    final initialBookmark = container
        .read(readerControllerProvider(hash))
        .narrationBookmark!;
    controller.nextPage();
    await _flush();
    final readingAfterPageTurn = (await harness.repository.getReadingPosition(
      hash,
    ))!;
    expect(
      container.read(readerControllerProvider(hash)).narrationBookmark,
      initialBookmark,
    );
    var listening = await harness.repository.getListeningPosition(hash);
    expect(listening, isNotNull);
    expect(listening!.paragraphId, initialBookmark.paragraphId);
    expect(listening.charOffset, initialBookmark.startOffset);

    // Listening ahead at another paragraph does not overwrite reading.
    await controller.setListeningStart(target.id, sentenceOne);
    await _flush();
    final readingAfterListenSelect = (await harness.repository
        .getReadingPosition(hash))!;
    expect(
      readingAfterListenSelect.paragraphId,
      readingAfterPageTurn.paragraphId,
    );
    expect(
      readingAfterListenSelect.charOffset,
      readingAfterPageTurn.charOffset,
    );
    listening = await harness.repository.getListeningPosition(hash);
    expect(listening!.paragraphId, target.id);
    expect(listening.charOffset, sentenceOne);

    // Narration progress updates only the listening position.
    await controller.listenFromHere(target.id, sentenceOne);
    await _waitFor(
      () =>
          harness.engine.state.status == NarrationStatus.playing &&
          fake.speaks.isNotEmpty,
      reason: 'system narration started',
    );
    final localSegment = harness.engine.state.currentSegment!;
    expect(localSegment.paragraphId, target.id);
    final relativeSecondSentence = sentenceTwo - sentenceOne;
    fake.emitBoundary(relativeSecondSentence, relativeSecondSentence + 5);
    await _waitFor(
      () =>
          container
              .read(readerControllerProvider(hash))
              .narrationBookmark
              ?.startOffset ==
          sentenceTwo,
      reason: 'listening bookmark advanced with sentence',
    );
    await _flush();
    listening = await harness.repository.getListeningPosition(hash);
    expect(listening!.paragraphId, target.id);
    expect(listening.charOffset, sentenceTwo);
    final readingAfterNarration = (await harness.repository.getReadingPosition(
      hash,
    ))!;
    expect(readingAfterNarration.paragraphId, readingAfterPageTurn.paragraphId);
    expect(readingAfterNarration.charOffset, readingAfterPageTurn.charOffset);

    // Pause persists the listening position; stop keeps the anchor.
    await harness.engine.pause();
    await _flush();
    expect(harness.engine.state.status, NarrationStatus.paused);
    await harness.engine.stop();
    await _flush();

    // Reopen with fresh providers: reading position still resumes its page
    // and the listening anchor restores at the last listened sentence.
    final reopened = ProviderContainer(overrides: harness.overrides());
    addTearDown(reopened.dispose);
    reopened.listen(readerControllerProvider(hash), (_, _) {});
    await _waitReady(reopened, hash);
    reopened
        .read(readerControllerProvider(hash).notifier)
        .updateLayout(const Size(420, 640), twoPage: false);
    await _flush();
    final state = reopened.read(readerControllerProvider(hash));
    expect(state.narrationBookmark!.paragraphId, target.id);
    expect(state.narrationBookmark!.startOffset, sentenceTwo);
    expect(
      state.currentSlices.first.paragraphId,
      readingAfterPageTurn.paragraphId,
    );
    expect(
      state.currentSlices.first.startOffset,
      readingAfterPageTurn.charOffset,
    );
  });

  testWidgets(
    'Home shows dual Continue rows only when positions diverge and each resumes its own position',
    (tester) async {
      await _configureSystemTts(harness);
      final book = simpleBook(
        title: 'Diverged Book',
        chaptersToParagraphs: {
          'Chapter One': ['Reading paragraph one. Reading paragraph two.'],
          'Chapter Two': [
            'Listening paragraph one. Listening paragraph two.',
            'Listening paragraph three.',
          ],
        },
      );
      await seedSimpleBook(harness, hash: 'book-dual', book: book);
      final paragraphs = await harness.repository.getParagraphs('book-dual');
      final readingParagraph = paragraphs.firstWhere(
        (p) => p.chapterId == 'c0001' && p.kind == 'body',
      );
      final listeningParagraph = paragraphs.firstWhere(
        (p) => p.chapterId == 'c0002' && p.kind == 'body',
      );
      await harness.repository.saveReadingPosition(
        bookId: 'book-dual',
        chapterId: 'c0001',
        paragraphId: readingParagraph.id,
        charOffset: 0,
        percent: 0.42,
        finished: false,
      );
      await harness.repository.saveListeningPosition(
        bookId: 'book-dual',
        chapterId: 'c0002',
        paragraphId: listeningParagraph.id,
        charOffset: 0,
        percent: 0.1,
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(1280, 900),
        platform: TargetPlatform.macOS,
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('continue-reading-row')), findsOneWidget);
      expect(find.byKey(const Key('continue-listening-row')), findsOneWidget);
      expect(find.byKey(const Key('continue-resume-action')), findsNothing);
      expect(find.byType(RibbonNotchIcon), findsOneWidget);
      final readingText = tester
          .widget<Text>(find.byKey(const Key('continue-reading-label')))
          .data!;
      final listeningText = tester
          .widget<Text>(find.byKey(const Key('continue-listening-label')))
          .data!;
      expect(readingText, startsWith('Reading: Chapter One, 42%'));
      expect(listeningText, startsWith('Listening: Chapter Two, 10%'));

      // Resume listening reveals the listening anchor and starts playback
      // without overwriting the diverged reading position.
      await tester.tap(find.byKey(const Key('continue-resume-listening')));
      await _pumpUntil(
        tester,
        () => find.byType(ReaderScreen).evaluate().isNotEmpty,
        reason: 'reader opened from listening row',
      );
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'listening resumed narration',
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      await _pumpUntil(
        tester,
        () =>
            container
                .read(readerControllerProvider('book-dual'))
                .chapterIndex ==
            1,
        reason: 'reader revealed listening chapter',
      );
      final readingAfter = await harness.repository.getReadingPosition(
        'book-dual',
      );
      expect(readingAfter!.chapterId, 'c0001');
      expect(readingAfter.paragraphId, readingParagraph.id);
      expect(readingAfter.percent, 0.42);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'Home keeps the single colophon card when reading and listening coincide and reading resumes its page',
    (tester) async {
      final book = simpleBook(
        title: 'Coincident Book',
        chaptersToParagraphs: {
          'Chapter One': [
            'Coincident paragraph one. Coincident paragraph two.',
          ],
          'Chapter Two': ['Later paragraph.'],
        },
      );
      await seedSimpleBook(harness, hash: 'book-same', book: book);
      final paragraphs = await harness.repository.getParagraphs('book-same');
      final firstBody = paragraphs.firstWhere(
        (p) => p.chapterId == 'c0001' && p.kind == 'body',
      );
      await harness.repository.saveReadingPosition(
        bookId: 'book-same',
        chapterId: 'c0001',
        paragraphId: firstBody.id,
        charOffset: 0,
        percent: 0.35,
        finished: false,
      );
      await harness.repository.saveListeningPosition(
        bookId: 'book-same',
        chapterId: 'c0001',
        paragraphId: firstBody.id,
        charOffset: 0,
        percent: 0.34,
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(1280, 900),
        platform: TargetPlatform.macOS,
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('continue-resume-action')), findsOneWidget);
      expect(find.byKey(const Key('continue-reading-row')), findsNothing);
      expect(find.byKey(const Key('continue-listening-row')), findsNothing);
      expect(find.text('CONTINUE READING'), findsOneWidget);

      await tester.tap(find.byKey(const Key('continue-resume-action')));
      await tester.pumpAndSettle();
      expect(find.byType(ReaderScreen), findsOneWidget);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final state = container.read(readerControllerProvider('book-same'));
      expect(state.chapterIndex, 0);
      expect(
        state.currentSlices.any((slice) => slice.paragraphId == firstBody.id),
        isTrue,
      );
      expect(harness.engine.state.status, NarrationStatus.idle);
      await unmountPageVoiceApp(tester);
    },
  );
}
