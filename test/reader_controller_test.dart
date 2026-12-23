import 'dart:ui' show Size;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/test_harness.dart';

Future<void> _waitReady(ProviderContainer container, String hash) async {
  for (var i = 0; i < 200; i++) {
    final state = container.read(readerControllerProvider(hash));
    if (state.ready || (!state.loading && state.error != null)) return;
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  fail('ReaderController did not become ready');
}

Future<void> _flush() => Future<void>.delayed(const Duration(milliseconds: 20));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  ExtractionResult readerBook() {
    return simpleBook(
      title: 'Reader Book',
      chaptersToParagraphs: {
        'Chapter One': [
          longParagraph('Alpha', lines: 14),
          longParagraph('Bravo', lines: 14),
        ],
        'Chapter Two': [
          longParagraph('Charlie', lines: 12),
          longParagraph('Delta', lines: 12),
        ],
      },
    );
  }

  test('resumes exact saved anchor and falls back when missing', () async {
    final book = readerBook();
    await seedSimpleBook(harness, hash: 'book-resume', book: book);
    final paragraphs = await harness.repository.getParagraphs('book-resume');
    final chapterTwoParagraphs = paragraphs
        .where((p) => p.chapterId == 'c0002')
        .toList();
    final anchorParagraph = chapterTwoParagraphs[2];
    await harness.repository.saveReadingPosition(
      bookId: 'book-resume',
      chapterId: 'c0002',
      paragraphId: anchorParagraph.id,
      charOffset: 15,
      percent: 0.6,
      finished: false,
    );

    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider('book-resume'), (_, _) {});
    await _waitReady(container, 'book-resume');
    final notifier = container.read(
      readerControllerProvider('book-resume').notifier,
    );
    notifier.updateLayout(const Size(420, 640), twoPage: false);
    final state = container.read(readerControllerProvider('book-resume'));

    expect(state.ready, isTrue);
    expect(state.chapterIndex, 1);
    expect(state.currentChapter?.title, 'Chapter Two');
    expect(state.pages, isNotEmpty);
    // The resumed page contains the saved anchor.
    final slices = state.currentSlices;
    final anchorSlice = slices.firstWhere(
      (s) =>
          s.paragraphId == anchorParagraph.id &&
          s.startOffset <= 15 &&
          s.endOffset > 15,
      orElse: () => throw StateError('anchor not on resumed page'),
    );
    expect(anchorSlice.paragraphId, anchorParagraph.id);

    // Unknown paragraph falls back to the first paragraph of the saved chapter.
    await harness.repository.saveReadingPosition(
      bookId: 'book-resume',
      chapterId: 'c0002',
      paragraphId: 'p-missing',
      charOffset: 999999,
      percent: 0.6,
      finished: false,
    );
    final container2 = ProviderContainer(overrides: harness.overrides());
    addTearDown(container2.dispose);
    container2.listen(readerControllerProvider('book-resume'), (_, _) {});
    await _waitReady(container2, 'book-resume');
    container2
        .read(readerControllerProvider('book-resume').notifier)
        .updateLayout(const Size(420, 640), twoPage: false);
    final fallback = container2.read(readerControllerProvider('book-resume'));
    expect(fallback.chapterIndex, 1);
    expect(fallback.currentSlices.first.paragraphId, startsWith('p'));
  });

  test('page settle persists position, percent and finished flag', () async {
    final book = readerBook();
    await seedSimpleBook(harness, hash: 'book-persist', book: book);
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider('book-persist'), (_, _) {});
    await _waitReady(container, 'book-persist');
    final notifier = container.read(
      readerControllerProvider('book-persist').notifier,
    );
    notifier.updateLayout(const Size(420, 640), twoPage: false);
    await _flush();
    var state = container.read(readerControllerProvider('book-persist'));
    expect(state.pageCount, greaterThan(2));
    final bookmarkBefore = state.narrationBookmark!;

    notifier.onPageSettled(1);
    await _flush();
    state = container.read(readerControllerProvider('book-persist'));
    final position = await harness.repository.getReadingPosition(
      'book-persist',
    );
    expect(position, isNotNull);
    expect(position!.dirty, isTrue);
    // Reading progress follows the page; the listening anchor is separate.
    expect(state.narrationBookmark, bookmarkBefore);
    expect(position.paragraphId, state.currentSlices.first.paragraphId);
    expect(position.charOffset, state.currentSlices.first.startOffset);
    expect(
      state.currentSlices.any(
        (s) =>
            s.paragraphId == position.paragraphId &&
            position.charOffset >= s.startOffset &&
            position.charOffset < s.endOffset,
      ),
      isTrue,
    );
    final listening = await harness.repository.getListeningPosition(
      'book-persist',
    );
    expect(listening, isNotNull);
    expect(listening!.paragraphId, bookmarkBefore.paragraphId);
    expect(listening.charOffset, bookmarkBefore.startOffset);
    expect(position.finished, isFalse);
    expect(position.percent, greaterThan(0));
    final persistedBook = await harness.repository.getBook('book-persist');
    expect(persistedBook!.dirty, isTrue);

    // Reaching the last paragraph of the final chapter marks the book finished.
    await notifier.jumpToTocEntry(state.tocEntries.last);
    await _flush();
    state = container.read(readerControllerProvider('book-persist'));
    expect(state.chapterIndex, state.chapters.length - 1);
    notifier.onPageSettled(state.pageCount - 1);
    await _flush();
    final finished = await harness.repository.getReadingPosition(
      'book-persist',
    );
    expect(finished!.finished, isTrue);
    expect(finished.percent, 1.0);
  });

  test('two-page spread advances by two pages and keeps pair anchor', () async {
    final book = readerBook();
    await seedSimpleBook(harness, hash: 'book-spread', book: book);
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider('book-spread'), (_, _) {});
    await _waitReady(container, 'book-spread');
    final notifier = container.read(
      readerControllerProvider('book-spread').notifier,
    );
    // Wide enough for a two-page spread's single page slot.
    notifier.updateLayout(const Size(560, 640), twoPage: true);
    var state = container.read(readerControllerProvider('book-spread'));
    expect(state.twoPage, isTrue);
    expect(state.pageCount, greaterThan(3));
    expect(state.pageIndex, 0);

    notifier.onPageSettled(1);
    await _flush();
    state = container.read(readerControllerProvider('book-spread'));
    expect(state.pageIndex, 2);
    notifier.nextPage();
    state = container.read(readerControllerProvider('book-spread'));
    expect(state.pageIndex, 4);
    notifier.previousPage();
    state = container.read(readerControllerProvider('book-spread'));
    expect(state.pageIndex, 2);
    notifier.previousPage();
    state = container.read(readerControllerProvider('book-spread'));
    expect(state.pageIndex, 0);
  });

  test(
    'settings changes repaginate and preserve anchor, persisting JSON',
    () async {
      final book = readerBook();
      await seedSimpleBook(harness, hash: 'book-settings', book: book);
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      container.listen(readerControllerProvider('book-settings'), (_, _) {});
      await _waitReady(container, 'book-settings');
      final notifier = container.read(
        readerControllerProvider('book-settings').notifier,
      );
      notifier.updateLayout(const Size(420, 640), twoPage: false);
      notifier.onPageSettled(1);
      await _flush();
      final before = container.read(readerControllerProvider('book-settings'));
      final anchor = before.currentSlices.first;
      final pagesBefore = before.pageCount;

      await notifier.updateSettings(
        before.settings.copyWith(
          fontFamily: kUiFontFamily,
          fontSize: 23,
          lineHeight: 1.8,
          theme: ReaderThemeKind.rosePineDawn,
        ),
      );
      await _flush();
      final after = container.read(readerControllerProvider('book-settings'));
      expect(after.settings.fontSize, 23);
      expect(after.settings.fontFamily, kUiFontFamily);
      expect(after.settings.theme, ReaderThemeKind.rosePineDawn);
      expect(after.pageCount, greaterThan(0));
      expect(after.pageCount, isNot(lessThan(1)));
      expect(pagesBefore, greaterThan(0));
      // Anchor paragraph/offset is restored to the current page.
      final anchorPage = after.pages.indexWhere(
        (slices) => slices.any(
          (s) =>
              s.paragraphId == anchor.paragraphId &&
              anchor.startOffset >= s.startOffset &&
              anchor.startOffset < s.endOffset,
        ),
      );
      expect(anchorPage, greaterThanOrEqualTo(0));
      expect(after.pageIndex, anchorPage);
      expect(
        after.currentSlices.any(
          (s) =>
              s.paragraphId == anchor.paragraphId &&
              anchor.startOffset >= s.startOffset &&
              anchor.startOffset < s.endOffset,
        ),
        isTrue,
      );

      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"fontSize":23.0'));
      expect(row.readerJson, contains('"theme":"rose-pine-dawn"'));
      expect(row.dirty, isTrue);
    },
  );

  test(
    'TOC and highlight jumps, highlight add/remove and original toggle',
    () async {
      final book = readerBook();
      await seedSimpleBook(harness, hash: 'book-jumps', book: book);
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      container.listen(readerControllerProvider('book-jumps'), (_, _) {});
      await _waitReady(container, 'book-jumps');
      final notifier = container.read(
        readerControllerProvider('book-jumps').notifier,
      );
      notifier.updateLayout(const Size(420, 640), twoPage: false);
      await _flush();

      final state = container.read(readerControllerProvider('book-jumps'));
      expect(state.tocEntries, hasLength(2));
      await notifier.jumpToTocEntry(state.tocEntries[1]);
      await _flush();
      var afterJump = container.read(readerControllerProvider('book-jumps'));
      expect(afterJump.chapterIndex, 1);
      expect(afterJump.currentChapter?.title, 'Chapter Two');
      expect(afterJump.currentSlices.first.paragraphId, startsWith('p'));

      final firstSlice = afterJump.currentSlices.first;
      final highlight = await notifier.addHighlight(
        paragraphId: firstSlice.paragraphId,
        startOffset: firstSlice.startOffset,
        endOffset: firstSlice.startOffset + 5,
      );
      expect(highlight, isNotNull);
      afterJump = container.read(readerControllerProvider('book-jumps'));
      expect(afterJump.highlights, hasLength(1));
      expect(
        notifier.snippetForHighlight(afterJump.highlights.first).length,
        lessThanOrEqualTo(5),
      );
      final stored = await harness.repository.getHighlight(highlight!.id);
      expect(stored, isNotNull);
      expect(stored!.dirty, isTrue);
      expect(stored.deletedAt, isNull);

      // Jump to a highlight located in the first chapter.
      final allParagraphs = await harness.repository.getParagraphs(
        'book-jumps',
      );
      final chapterOneParagraph = allParagraphs.firstWhere(
        (p) => p.chapterId == 'c0001' && p.kind == 'body',
      );
      final otherHighlight = Highlight(
        id: 'hl-other',
        bookId: 'book-jumps',
        chapterId: 'c0001',
        paragraphId: chapterOneParagraph.id,
        startOffset: 2,
        endOffset: 5,
        color: 'yellow',
        createdAt: DateTime.now().toUtc(),
        updatedAt: DateTime.now().toUtc(),
        deletedAt: null,
        dirty: false,
      );
      await notifier.jumpToHighlight(otherHighlight);
      await _flush();
      afterJump = container.read(readerControllerProvider('book-jumps'));
      expect(afterJump.chapterIndex, 0);

      await notifier.removeHighlight(highlight.id);
      await _flush();
      afterJump = container.read(readerControllerProvider('book-jumps'));
      expect(afterJump.highlights, isEmpty);
      final tombstone = await harness.repository.getHighlight(highlight.id);
      expect(tombstone!.deletedAt, isNotNull);
      expect(tombstone.dirty, isTrue);

      expect(afterJump.originalPageVisible, isFalse);
      notifier.toggleOriginalPage();
      expect(
        container
            .read(readerControllerProvider('book-jumps'))
            .originalPageVisible,
        isTrue,
      );
    },
  );

  test('missing local PDF or deleted book surfaces a clear error', () async {
    await seedBook(
      harness,
      hash: 'book-cloud',
      title: 'Cloud Only',
      chapters: const [],
      paragraphs: const [],
      metadataOnly: true,
    );
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider('book-cloud'), (_, _) {});
    for (var i = 0; i < 100; i++) {
      final state = container.read(readerControllerProvider('book-cloud'));
      if (!state.loading) break;
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    final state = container.read(readerControllerProvider('book-cloud'));
    expect(state.ready, isFalse);
    expect(state.error, contains("isn't on this device"));
  });

  test('ReaderSettings JSON round trip clamps out-of-range values', () {
    final settings = ReaderSettings.fromJson({
      'fontFamily': 'Comic Sans',
      'fontSize': 99,
      'lineHeight': 0.1,
      'theme': 'night',
    });
    expect(settings.fontFamily, 'Literata');
    expect(settings.fontSize, ReaderSettings.maxFontSize);
    expect(settings.lineHeight, ReaderSettings.minLineHeight);
    // Legacy Night migrates to Rosé Pine; Paper/Sepia to Rosé Pine Dawn.
    expect(settings.theme, ReaderThemeKind.rosePine);
    expect(
      ReaderSettings.fromJson({'theme': 'paper'}).theme,
      ReaderThemeKind.rosePineDawn,
    );
    expect(
      ReaderSettings.fromJson({'theme': 'sepia'}).theme,
      ReaderThemeKind.rosePineDawn,
    );
    expect(
      ReaderSettings.fromJson({'theme': 'rose-pine-moon'}).theme,
      ReaderThemeKind.rosePineMoon,
    );
    expect(ReaderSettings.decode(settings.encode()), settings);
    expect(ReaderSettings.decode('not json'), ReaderSettings.defaults);
  });

  test('layout preferences round trip and stay local-only for sync', () {
    final defaultsJson = ReaderSettings.defaults.encode();
    expect(defaultsJson, isNot(contains('pageLayout')));
    expect(defaultsJson, isNot(contains('orientation')));
    expect(defaultsJson, isNot(contains('fixedToc')));
    expect(defaultsJson, isNot(contains('pageNavButtons')));
    expect(ReaderSettings.defaults.pageNavButtons, isTrue);

    const settings = ReaderSettings(
      fontFamily: kUiFontFamily,
      fontSize: 20,
      lineHeight: 1.6,
      theme: ReaderThemeKind.rosePineDawn,
      pageLayout: ReaderPageLayout.twoPage,
      orientation: ReaderOrientation.vertical,
      fixedToc: true,
      pageNavButtons: false,
    );
    final encoded = settings.encode();
    expect(encoded, contains('"pageLayout":"twoPage"'));
    expect(encoded, contains('"orientation":"vertical"'));
    expect(encoded, contains('"fixedToc":true'));
    expect(encoded, contains('"pageNavButtons":false'));
    expect(ReaderSettings.decode(encoded), settings);

    final invalid = ReaderSettings.fromJson({
      ...settings.toJson(),
      'pageLayout': 'invalid',
      'orientation': 'diagonal',
      'fixedToc': 'yes',
      'pageNavButtons': 'no',
    });
    expect(invalid.pageLayout, ReaderPageLayout.auto);
    expect(invalid.orientation, ReaderOrientation.horizontal);
    expect(invalid.fixedToc, isFalse);
    expect(invalid.pageNavButtons, isTrue);

    // Default JSON is untouched; local-only keys are stripped on push.
    expect(stripLocalOnlyReaderSettings(defaultsJson), defaultsJson);
    final stripped = stripLocalOnlyReaderSettings(encoded);
    expect(stripped, isNot(contains('pageLayout')));
    expect(stripped, isNot(contains('orientation')));
    expect(stripped, isNot(contains('fixedToc')));
    expect(stripped, isNot(contains('pageNavButtons')));
    expect(ReaderSettings.decode(stripped).fontFamily, kUiFontFamily);
    // Legacy persisted Inter settings decode to the new UI face.
    expect(
      ReaderSettings.fromJson({'fontFamily': 'Inter'}).fontFamily,
      kUiFontFamily,
    );
    expect(ReaderSettings.decode(stripped).pageNavButtons, isTrue);

    // Pulling remote synced settings keeps this device's local layout prefs.
    final merged = mergeLocalReaderSettings(
      remoteJson: const ReaderSettings()
          .copyWith(fontSize: 22, theme: ReaderThemeKind.rosePine)
          .encode(),
      localJson: encoded,
    );
    final mergedDecoded = ReaderSettings.decode(merged);
    expect(mergedDecoded.fontSize, 22);
    expect(mergedDecoded.theme, ReaderThemeKind.rosePine);
    expect(mergedDecoded.pageLayout, ReaderPageLayout.twoPage);
    expect(mergedDecoded.orientation, ReaderOrientation.vertical);
    expect(mergedDecoded.fixedToc, isTrue);
    expect(mergedDecoded.pageNavButtons, isFalse);
  });

  test(
    'controller persists layout, orientation and fixed TOC settings',
    () async {
      final book = readerBook();
      await seedSimpleBook(harness, hash: 'book-layout-settings', book: book);
      final container = ProviderContainer(overrides: harness.overrides());
      addTearDown(container.dispose);
      container.listen(
        readerControllerProvider('book-layout-settings'),
        (_, _) {},
      );
      await _waitReady(container, 'book-layout-settings');
      final notifier = container.read(
        readerControllerProvider('book-layout-settings').notifier,
      );
      notifier.updateLayout(const Size(420, 640), twoPage: false);
      await _flush();
      var state = container.read(
        readerControllerProvider('book-layout-settings'),
      );
      await notifier.updateSettings(
        state.settings.copyWith(
          pageLayout: ReaderPageLayout.single,
          orientation: ReaderOrientation.vertical,
          fixedToc: true,
          pageNavButtons: false,
        ),
      );
      await _flush();
      state = container.read(readerControllerProvider('book-layout-settings'));
      expect(state.settings.pageLayout, ReaderPageLayout.single);
      expect(state.settings.orientation, ReaderOrientation.vertical);
      expect(state.settings.fixedToc, isTrue);
      expect(state.settings.pageNavButtons, isFalse);

      final row = await harness.repository.getSettings();
      final decoded = ReaderSettings.decode(row.readerJson);
      expect(decoded.pageLayout, ReaderPageLayout.single);
      expect(decoded.orientation, ReaderOrientation.vertical);
      expect(decoded.fixedToc, isTrue);
      expect(decoded.pageNavButtons, isFalse);
      expect(row.dirty, isTrue);
    },
  );
}
