import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/import/file_picker_service.dart';
import 'package:pagevoice/data/pdf_source.dart';
import 'package:pagevoice/features/import/import_service.dart';

import 'support/test_harness.dart';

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

  Future<ExtractionResult> seedLibrary() async {
    final reading = simpleBook(
      title: 'Reading Book',
      chaptersToParagraphs: {
        'Chapter One': [longParagraph('Alpha', lines: 8)],
        'Chapter Two': [longParagraph('Beta', lines: 6)],
      },
    );
    await seedSimpleBook(harness, hash: 'book-reading', book: reading);
    final readingParagraphs = await harness.repository.getParagraphs(
      'book-reading',
    );
    await harness.repository.saveReadingPosition(
      bookId: 'book-reading',
      chapterId: 'c0001',
      paragraphId: readingParagraphs[1].id,
      charOffset: 4,
      percent: 0.42,
      finished: false,
    );

    final finished = simpleBook(
      title: 'Finished Book',
      chaptersToParagraphs: {
        'The End': [longParagraph('Omega', lines: 5)],
      },
    );
    await seedSimpleBook(harness, hash: 'book-finished', book: finished);
    final finishedParagraphs = await harness.repository.getParagraphs(
      'book-finished',
    );
    await harness.repository.saveReadingPosition(
      bookId: 'book-finished',
      chapterId: 'c0001',
      paragraphId: finishedParagraphs.last.id,
      charOffset: 0,
      percent: 1,
      finished: true,
    );

    await seedBook(
      harness,
      hash: 'book-cloud',
      title: 'Cloud Book',
      author: 'Cloud Author',
      chapters: const [],
      paragraphs: const [],
      metadataOnly: true,
    );
    return reading;
  }

  testWidgets('macOS sidebar, continue card, library and settings screen', (
    tester,
  ) async {
    await seedLibrary();
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1360, 900),
      platform: TargetPlatform.macOS,
    );

    // Wide sidebar is an opaque spine with Home, Library, Settings only and
    // no duplicate Import CTA.
    expect(find.text('Goosh'), findsOneWidget);
    for (final label in ['Home', 'Library', 'Settings']) {
      expect(find.byKey(Key('sidebar-$label')), findsOneWidget);
    }
    expect(find.byKey(const Key('sidebar-Finished')), findsNothing);
    expect(find.text('Finished'), findsNothing);
    expect(find.byKey(const Key('sidebar-import-action')), findsNothing);
    expect(find.byKey(const Key('sidebar-spine')), findsOneWidget);

    // Colophon Continue card for the most recently opened unfinished book.
    expect(find.text('CONTINUE READING'), findsOneWidget);
    expect(find.text('Reading Book'), findsWidgets);
    expect(find.text('Test Author'), findsWidgets);
    expect(find.text('42%'), findsOneWidget);
    expect(find.text('Resume reading'), findsOneWidget);
    // Recent row includes the finished and metadata-only cloud books.
    expect(find.text('Finished Book'), findsWidgets);
    expect(find.text('Cloud Book'), findsWidgets);

    // Resume opens the reader.
    await tester.tap(find.text('Resume reading'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
    expect(find.text('Reading Book'), findsWidgets);
    expect(find.text('Chapter One'), findsWidgets);

    // Back returns to the shell; navigate to Library via sidebar.
    await tester.tap(find.byKey(const Key('reader-back-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sidebar-Library')));
    await tester.pumpAndSettle();
    expect(find.text('3 books'), findsOneWidget);
    // Each tile renders its title below the cover and again as bookplate art.
    expect(find.text('Reading Book'), findsWidgets);
    expect(find.text('Finished Book'), findsWidgets);
    expect(find.text('Cloud Book'), findsWidgets);
    // Metadata-only cloud tile shows an Import PDF action.
    expect(find.text('Import PDF'), findsWidgets);

    // Finished section and labels are gone; completed books still show
    // progress and remain in the library.
    expect(find.text('Finished'), findsNothing);
    expect(find.text('100% read'), findsOneWidget);

    // Settings destination.
    await tester.tap(find.byKey(const Key('sidebar-Settings')));
    await tester.pumpAndSettle();
    expect(find.text('Settings'), findsWidgets);
    expect(find.byKey(const Key('settings-speech-tile')), findsOneWidget);
    expect(find.byKey(const Key('settings-sync-tile')), findsOneWidget);
    // Sync isn't configured in local-only test config.
    expect(find.textContaining('Sync isn’t configured'), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('Android shell uses app bar, bottom nav and overflow settings', (
    tester,
  ) async {
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(420, 820),
      platform: TargetPlatform.android,
    );
    expect(find.byKey(const Key('appbar-import-action')), findsOneWidget);
    expect(find.text('Home'), findsOneWidget);
    expect(find.text('Library'), findsOneWidget);
    expect(find.text('Welcome to Goosh'), findsOneWidget);
    // Drag-and-drop hint is macOS-only.
    expect(find.textContaining('drag a PDF'), findsNothing);

    await tester.tap(find.text('Library'));
    await tester.pumpAndSettle();
    expect(find.text('Your library is empty'), findsOneWidget);
    // Sample-first welcome has one primary action; the app bar holds the
    // single contextual import action instead of a duplicate page CTA.
    expect(find.byKey(const Key('try-sample-pdf-empty')), findsOneWidget);
    expect(find.byKey(const Key('empty-import-action')), findsNothing);
    expect(find.byKey(const Key('import-support-hint')), findsOneWidget);

    await tester.tap(find.byKey(const Key('appbar-overflow')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Settings'));
    await tester.pumpAndSettle();
    expect(find.text('Speech'), findsOneWidget);
    expect(find.text('Sync & Account'), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('shell destinations swap immediately with no stale overlap', (
    tester,
  ) async {
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(420, 820),
      platform: TargetPlatform.android,
    );
    expect(find.text('Welcome to Goosh'), findsOneWidget);
    expect(find.byKey(const Key('try-sample-pdf-empty')), findsOneWidget);

    // Mobile bottom navigation: the old screen is gone on the next frame, not
    // just after an animated transition completes.
    await tester.tap(find.text('Library'));
    await tester.pump();
    expect(find.text('Welcome to Goosh'), findsNothing);
    expect(find.text('Your library is empty'), findsOneWidget);
    expect(find.byKey(const Key('try-sample-pdf-empty')), findsOneWidget);

    await tester.tap(find.text('Home'));
    await tester.pump();
    expect(find.text('Your library is empty'), findsNothing);
    expect(find.text('Welcome to Goosh'), findsOneWidget);
    await unmountPageVoiceApp(tester);

    // Wide sidebar: Home/Library/Settings swap instantaneously with no
    // cross-fade, slide, or retained outgoing destination.
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    expect(find.text('Welcome to Goosh'), findsOneWidget);
    expect(find.byKey(const Key('sidebar-try-sample')), findsOneWidget);
    await tester.tap(find.byKey(const Key('sidebar-Library')));
    await tester.pump();
    expect(find.text('Welcome to Goosh'), findsNothing);
    expect(find.text('Your library is empty'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sidebar-Settings')));
    await tester.pump();
    expect(find.text('Your library is empty'), findsNothing);
    expect(find.byKey(const Key('settings-speech-tile')), findsOneWidget);
    await tester.tap(find.byKey(const Key('sidebar-Home')));
    await tester.pump();
    expect(find.byKey(const Key('settings-speech-tile')), findsNothing);
    expect(find.text('Welcome to Goosh'), findsOneWidget);
    expect(find.byKey(const Key('sidebar-Finished')), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('remove from this device and delete everywhere confirmations', (
    tester,
  ) async {
    final book = simpleBook(
      title: 'Disposable Book',
      chaptersToParagraphs: {
        'Only Chapter': [longParagraph('Gamma', lines: 5)],
      },
    );
    await seedSimpleBook(harness, hash: 'book-dispose', book: book);
    final paragraphs = await harness.repository.getParagraphs('book-dispose');
    await harness.repository.saveReadingPosition(
      bookId: 'book-dispose',
      chapterId: 'c0001',
      paragraphId: paragraphs.first.id,
      charOffset: 0,
      percent: 0.2,
      finished: false,
    );
    expect(await harness.store.hasPdf('book-dispose'), isTrue);

    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/library',
      size: const Size(420, 820),
      platform: TargetPlatform.android,
    );
    expect(find.text('Disposable Book'), findsWidgets);

    // Remove from this device.
    await tester.tap(find.byTooltip('Book actions'));
    await tester.pumpAndSettle();
    expect(find.text('Remove from this device'), findsOneWidget);
    await tester.tap(find.text('Remove from this device'));
    await tester.pumpAndSettle();
    expect(find.text('Remove from this device?'), findsOneWidget);
    await tester.tap(find.text('Remove'));
    await tester.pumpAndSettle();

    final afterRemove = await harness.repository.getBook('book-dispose');
    expect(afterRemove, isNotNull);
    expect(afterRemove!.localPdfPath, isNull);
    expect(await harness.store.hasPdf('book-dispose'), isFalse);
    expect(await harness.repository.getParagraphs('book-dispose'), isEmpty);
    final preservedPosition = await harness.repository.getReadingPosition(
      'book-dispose',
    );
    expect(preservedPosition, isNotNull);
    expect(preservedPosition!.percent, 0.2);
    // Tile becomes metadata-only with an Import PDF action; the mobile app bar
    // holds the single global import action instead of a second header CTA.
    expect(find.text('Import PDF'), findsOneWidget);

    // Delete everywhere requires confirmation; cancelling keeps the book.
    await tester.tap(find.byTooltip('Book actions'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete everywhere'));
    await tester.pumpAndSettle();
    expect(find.text('Delete everywhere?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(
      (await harness.repository.getBook('book-dispose'))!.deletedAt,
      isNull,
    );

    // Confirmed delete marks the tombstone and clears local progress.
    await tester.tap(find.byTooltip('Book actions'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete everywhere'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Delete everywhere'));
    await tester.pumpAndSettle();
    final deleted = await harness.repository.getBook('book-dispose');
    expect(deleted, isNotNull);
    expect(deleted!.deletedAt, isNotNull);
    expect(deleted.dirty, isTrue);
    expect(deleted.localPdfPath, isNull);
    expect(await harness.repository.getReadingPosition('book-dispose'), isNull);
    expect(find.text('Disposable Book'), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('import dialog shows stage progress and scanned error dialog', (
    tester,
  ) async {
    final fake = _ControllableImportService(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 760),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(fake),
        pdfFilePickerProvider.overrideWithValue(_FakePicker()),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    await tester.pump();
    await tester.pump();
    expect(find.text('Importing PDF'), findsOneWidget);
    expect(find.text('Copying'), findsOneWidget);
    expect(find.text('Reading pages'), findsOneWidget);
    expect(find.text('Building chapters'), findsOneWidget);
    expect(find.text('Done'), findsOneWidget);
    expect(find.text('Page 2 of 5'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    expect(find.byKey(const Key('import-cancel')), findsOneWidget);
    expect(
      find.textContaining('Text-based PDFs import directly'),
      findsWidgets,
    );

    fake.completeError(const ScannedPdfException());
    await tester.pumpAndSettle();
    expect(find.text('Scanned PDF not supported'), findsOneWidget);
    expect(find.textContaining('scanned or image-only'), findsOneWidget);
    // Recovery actions replace the old OK-only dead end while the staged
    // diagnostics remain visible.
    expect(find.text('Copying'), findsOneWidget);
    expect(find.text('Reading pages'), findsOneWidget);
    expect(find.byKey(const Key('import-choose-another')), findsOneWidget);
    expect(find.byKey(const Key('import-back')), findsOneWidget);
    expect(find.byKey(const Key('import-retry')), findsOneWidget);
    await tester.tap(find.byKey(const Key('import-back')));
    await tester.pumpAndSettle();
    expect(find.text('Importing PDF'), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('import dialog password-protected error dialog', (tester) async {
    final fake = _ControllableImportService(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 760),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(fake),
        pdfFilePickerProvider.overrideWithValue(_FakePicker()),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    await tester.pump();
    await tester.pump();
    fake.completeError(const PasswordProtectedPdfException());
    await tester.pumpAndSettle();
    expect(find.text('Password-protected PDF'), findsOneWidget);
    expect(
      tester.widget<Text>(find.byKey(const Key('import-error-message'))).data,
      contains('password-protected'),
    );
    expect(find.byKey(const Key('import-choose-another')), findsOneWidget);
    await tester.tap(find.byKey(const Key('import-choose-another')));
    await tester.pumpAndSettle();
    // Choosing another file reopens the picker; the fake picker returns null,
    // closing the flow cleanly.
    expect(find.text('Importing PDF'), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('import dialog Escape and back cancel the import with cleanup', (
    tester,
  ) async {
    final fake = _HangingImportService(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 760),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(fake),
        pdfFilePickerProvider.overrideWithValue(_FakePicker()),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    await tester.pump();
    await tester.pump();
    expect(find.text('Importing PDF'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Importing PDF'), findsNothing);
    expect(find.text('Import cancelled.'), findsOneWidget);
    await tester.runAsync(() => fake.cancelled.future);
    expect(fake.observedCancellation, isTrue);
    await unmountPageVoiceApp(tester);

    final backFake = _HangingImportService(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 760),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(backFake),
        pdfFilePickerProvider.overrideWithValue(_FakePicker()),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    await tester.pump();
    await tester.pump();
    expect(find.text('Importing PDF'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Importing PDF'), findsNothing);
    expect(find.text('Import cancelled.'), findsOneWidget);
    await tester.runAsync(() => backFake.cancelled.future);
    expect(backFake.observedCancellation, isTrue);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'import dialog Cancel closes immediately and service cleanup runs',
    (tester) async {
      final fake = _HangingImportService(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(1000, 760),
        platform: TargetPlatform.macOS,
        extraOverrides: [
          importServiceProvider.overrideWithValue(fake),
          pdfFilePickerProvider.overrideWithValue(_FakePicker()),
        ],
      );
      await tester.tap(find.text('Import PDF').first);
      await tester.pump();
      await tester.pump();
      expect(find.text('Importing PDF'), findsOneWidget);
      await tester.tap(find.byKey(const Key('import-cancel')));
      await tester.pumpAndSettle();
      expect(find.text('Importing PDF'), findsNothing);
      expect(find.text('Import cancelled.'), findsOneWidget);
      await tester.runAsync(() => fake.cancelled.future);
      expect(fake.observedCancellation, isTrue);
      await unmountPageVoiceApp(tester);
    },
  );
}

class _FakePicker implements PdfFilePicker {
  int _calls = 0;

  @override
  Future<PickedPdfFile?> pickPdf() async {
    _calls++;
    if (_calls > 1) return null;
    return const PickedPdfFile(name: 'fake.pdf', path: '/tmp/fake.pdf');
  }
}

class _ControllableImportService extends ImportService {
  _ControllableImportService(TestHarness harness)
    : super(
        repository: harness.repository,
        store: harness.store,
        extractor: harness.extractor,
      );

  final Completer<ImportResult> _completer = Completer<ImportResult>();

  void completeError(Object error) {
    _completer.completeError(error);
  }

  @override
  Future<ImportResult> importSource(
    PickedPdfFile source, {
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) async {
    onProgress?.call(
      const ImportProgress(stage: 'Copying', bytesCopied: 100, totalBytes: 200),
    );
    onProgress?.call(
      const ImportProgress(stage: 'Reading pages', page: 2, pageCount: 5),
    );
    return _completer.future;
  }
}

class _HangingImportService extends ImportService {
  _HangingImportService(TestHarness harness)
    : super(
        repository: harness.repository,
        store: harness.store,
        extractor: harness.extractor,
      );

  final Completer<void> cancelled = Completer<void>();
  bool observedCancellation = false;

  @override
  Future<ImportResult> importSource(
    PickedPdfFile source, {
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) async {
    onProgress?.call(
      const ImportProgress(stage: 'Reading pages', page: 1, pageCount: 9),
    );
    while (cancelToken == null || !cancelToken.isCancelled) {
      await Future<void>.delayed(const Duration(milliseconds: 2));
    }
    observedCancellation = true;
    if (!cancelled.isCompleted) cancelled.complete();
    throw const ImportCancelledException();
  }
}
