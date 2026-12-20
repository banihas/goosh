import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/annotation_export.dart';
import 'package:pagevoice/features/reader/export_delivery.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';

import 'support/test_harness.dart';

class _FakeExportWriter implements ExportFileWriter {
  String? fileName;
  String? mimeType;
  Uint8List? bytes;

  @override
  Future<String> save({
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
  }) async {
    this.fileName = fileName;
    this.bytes = bytes;
    this.mimeType = mimeType;
    return 'saved://$fileName';
  }
}

Future<void> _waitReady(ProviderContainer container, String hash) async {
  for (var i = 0; i < 300; i++) {
    final state = container.read(readerControllerProvider(hash));
    if (state.ready) return;
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  fail('ReaderController did not become ready');
}

AnnotationExportData _sampleExportData() {
  return AnnotationExportData(
    bookTitle: 'A <script> Title *Stars*',
    bookAuthor: 'A_B & Co',
    exportedAt: DateTime.utc(2026, 12, 20, 12, 30),
    highlights: [
      ExportHighlight(
        id: 'h1',
        chapterTitle: 'Chapter [One]',
        paragraphId: 'p1',
        startOffset: 4,
        endOffset: 18,
        text: 'the *important* <mark> phrase',
        createdAt: DateTime.utc(2026, 12, 20, 10),
      ),
    ],
    notes: [
      ExportNote(
        id: 'n1',
        chapterTitle: 'Chapter [One]',
        paragraphId: 'p1',
        startOffset: 4,
        endOffset: 18,
        context: 'snippet `with` backticks',
        text: 'First line\n- list item\n# heading\n<img src=x>',
        createdAt: DateTime.utc(2026, 12, 20, 10),
        updatedAt: DateTime.utc(2026, 12, 20, 11),
      ),
    ],
    bookmarks: [
      ExportBookmark(
        id: 'b1',
        chapterTitle: 'Chapter Two',
        paragraphId: 'p2',
        charOffset: 3,
        snippet: 'bookmark snippet',
        createdAt: DateTime.utc(2026, 12, 20, 9),
      ),
    ],
    readingPosition: const ExportPosition(
      chapterTitle: 'Chapter One',
      paragraphId: 'p1',
      charOffset: 12,
      percent: 0.42,
    ),
    listeningPosition: const ExportPosition(
      chapterTitle: 'Chapter Two',
      paragraphId: 'p2',
      charOffset: 3,
      percent: 0.6,
    ),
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

  group('annotation export serialization', () {
    test('escapes Markdown/HTML content and preserves headings', () {
      final data = _sampleExportData();
      final markdown = buildAnnotationMarkdown(data);
      expect(markdown, startsWith('# A &lt;script&gt; Title \\*Stars\\*'));
      expect(markdown, contains('_By A\\_B &amp; Co_'));
      expect(markdown, contains('### Chapter \\[One\\]'));
      expect(markdown, contains('## Highlights'));
      expect(markdown, contains('> the \\*important\\* &lt;mark&gt; phrase'));
      expect(markdown, contains('## Notes'));
      expect(markdown, contains('\\- list item'));
      expect(markdown, contains('\\# heading'));
      expect(markdown, contains('&lt;img src=x&gt;'));
      expect(markdown, contains('## Bookmarks'));
      expect(markdown, contains('## Positions'));
      expect(markdown, contains('Reading: Chapter One (42%)'));
      expect(markdown, contains('Listening: Chapter Two (60%)'));
      expect(markdown, isNot(contains('<script>')));
      expect(markdown, isNot(contains('<img src=x>')));
    });

    test('JSON preserves raw values with valid escaping', () {
      final data = _sampleExportData();
      final encoded = buildAnnotationJson(data);
      final decoded = jsonDecode(encoded) as Map<String, dynamic>;
      expect(decoded['format'], 'goosh.annotations');
      expect(decoded['book']['title'], 'A <script> Title *Stars*');
      expect(decoded['highlights'][0]['text'], 'the *important* <mark> phrase');
      expect(
        decoded['notes'][0]['text'],
        'First line\n- list item\n# heading\n<img src=x>',
      );
      expect(decoded['bookmarks'][0]['snippet'], 'bookmark snippet');
      expect(decoded['positions']['reading']['percent'], 0.42);
      expect(decoded['positions']['listening']['percent'], 0.6);
    });

    test('scope flags omit sections and file names are safe', () {
      final data = _sampleExportData();
      final markdown = buildAnnotationMarkdown(
        data,
        includeHighlights: false,
        includeNotes: false,
        includePositions: false,
      );
      expect(markdown, isNot(contains('## Highlights')));
      expect(markdown, isNot(contains('## Notes')));
      expect(markdown, isNot(contains('## Positions')));
      expect(markdown, contains('## Bookmarks'));
      final json = buildAnnotationJson(
        data,
        includeHighlights: false,
        includeNotes: false,
        includeBookmarks: false,
        includePositions: false,
      );
      final decoded = jsonDecode(json) as Map<String, dynamic>;
      expect(decoded.containsKey('highlights'), isFalse);
      expect(decoded.containsKey('notes'), isFalse);
      expect(decoded.containsKey('bookmarks'), isFalse);
      expect(decoded.containsKey('positions'), isFalse);
      expect(exportFileBaseName('  My Book: 1/2 '), 'my-book-1-2');
      expect(exportFileBaseName('***'), 'goosh-annotations');
    });
  });

  test('bookmarks and notes persist across controller restarts', () async {
    const hash = 'annotations-persist';
    final book = simpleBook(
      title: 'Annotation Book',
      chaptersToParagraphs: {
        'Chapter One': [
          'The harbor bell rings at dawn while gulls circle the pier.',
          longParagraph('Alpha', lines: 3),
        ],
      },
    );
    await seedSimpleBook(harness, hash: hash, book: book);
    final paragraphs = await harness.repository.getParagraphs(hash);
    final target = paragraphs.firstWhere(
      (p) => p.content.startsWith('The harbor'),
    );

    var container = ProviderContainer(overrides: harness.overrides());
    container.listen(readerControllerProvider(hash), (_, _) {});
    await _waitReady(container, hash);
    var controller = container.read(readerControllerProvider(hash).notifier);
    controller.updateLayout(const Size(380, 560), twoPage: false);
    final bookmark = await controller.addBookmarkAtCurrentPosition(
      paragraphId: target.id,
      charOffset: 8,
    );
    expect(bookmark, isNotNull);
    final note = await controller.addNote(
      paragraphId: target.id,
      startOffset: 4,
      endOffset: 10,
      text: 'First note',
    );
    expect(note, isNotNull);
    expect(note!.startOffset, 4);
    expect(note.endOffset, 10);
    expect(
      (await controller.updateNote(note, 'Edited note'))!.content,
      'Edited note',
    );
    container.dispose();

    container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider(hash), (_, _) {});
    await _waitReady(container, hash);
    final restored = container.read(readerControllerProvider(hash));
    expect(restored.bookmarks.single.id, bookmark!.id);
    expect(restored.bookmarks.single.charOffset, 8);
    expect(restored.notes.single.content, 'Edited note');
    expect(restored.notes.single.startOffset, 4);
    controller = container.read(readerControllerProvider(hash).notifier);
    await controller.deleteNote(note.id);
    await controller.removeBookmark(bookmark.id);
    expect(await harness.repository.getNotes(hash), isEmpty);
    expect(await harness.repository.getBookmarks(hash), isEmpty);
  });

  testWidgets(
    'bookmarks and notes create/edit/delete/jump in Contents and export Markdown/JSON',
    (tester) async {
      const hash = 'annotations-ui';
      final book = simpleBook(
        title: 'Export Book',
        author: 'Ada Writer',
        chaptersToParagraphs: {
          'Chapter One': [
            'The harbor bell rings at dawn while gulls circle the pier.',
            longParagraph('Alpha', lines: 6),
          ],
          'Chapter Two': [longParagraph('Bravo', lines: 6)],
        },
      );
      await seedSimpleBook(harness, hash: hash, book: book);
      final paragraphs = await harness.repository.getParagraphs(hash);
      final harborParagraph = paragraphs.firstWhere(
        (p) => p.content.startsWith('The harbor'),
      );
      final writer = _FakeExportWriter();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(430, 860),
        platform: TargetPlatform.android,
        extraOverrides: [exportFileWriterProvider.overrideWithValue(writer)],
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final controller = container.read(
        readerControllerProvider(hash).notifier,
      );
      controller.updateLayout(const Size(380, 560), twoPage: false);
      await tester.pumpAndSettle();

      // Create a highlight for export.
      final highlight = await controller.addHighlight(
        paragraphId: harborParagraph.id,
        startOffset: 4,
        endOffset: 10,
      );
      // Deleting a highlight from Contents offers Undo and restores it.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Highlights'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlight!.id}')),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Remove highlight'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlight.id}')),
        findsNothing,
      );
      expect(find.text('Undo'), findsOneWidget);
      await tester.tap(find.text('Undo'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlight.id}')),
        findsOneWidget,
      );
      expect(
        (await harness.repository.getHighlight(highlight.id))!.deletedAt,
        isNull,
      );
      // Add a bookmark and a note through the Contents panel.
      await tester.tap(find.text('Bookmarks'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('add-bookmark-button')));
      await tester.pumpAndSettle();
      var state = container.read(readerControllerProvider(hash));
      expect(state.bookmarks, hasLength(1));
      final bookmark = state.bookmarks.single;
      expect(find.byKey(Key('bookmark-row-${bookmark.id}')), findsOneWidget);

      await tester.tap(find.text('Notes'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('add-note-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('note-editor-field')), findsOneWidget);
      await tester.tap(find.byKey(const Key('note-editor-save')));
      await tester.pumpAndSettle();
      expect(find.text('Write a note before saving.'), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('note-editor-field')),
        'My analysis\nsecond line',
      );
      await tester.tap(find.byKey(const Key('note-editor-save')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.notes, hasLength(1));
      final note = state.notes.single;
      expect(find.byKey(Key('note-row-${note.id}')), findsOneWidget);

      // Edit the note.
      await tester.tap(find.byKey(Key('edit-note-${note.id}')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('note-editor-field')),
        'Updated note text',
      );
      await tester.tap(find.byKey(const Key('note-editor-save')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.notes.single.content, 'Updated note text');

      // Close contents, then export from More menu.
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Export annotations'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('export-preview')), findsOneWidget);
      expect(find.textContaining('Export Book'), findsWidgets);
      final markdownPreview = tester
          .widget<SelectableText>(
            find.descendant(
              of: find.byKey(const Key('export-preview')),
              matching: find.byType(SelectableText),
            ),
          )
          .data!;
      expect(markdownPreview, contains('# Export Book'));
      expect(markdownPreview, contains('## Highlights'));
      expect(markdownPreview, contains('## Notes'));
      expect(markdownPreview, contains('## Bookmarks'));
      expect(markdownPreview, contains('## Positions'));
      expect(markdownPreview, contains('Updated note text'));

      // JSON format and scope toggle update preview; save writes the file.
      await tester.tap(find.byKey(const Key('segment-json')));
      await tester.pumpAndSettle();
      var preview = tester
          .widget<SelectableText>(
            find.descendant(
              of: find.byKey(const Key('export-preview')),
              matching: find.byType(SelectableText),
            ),
          )
          .data!;
      expect(preview, contains('"format": "goosh.annotations"'));
      await tester.tap(find.byKey(const Key('export-include-notes')));
      await tester.pumpAndSettle();
      preview = tester
          .widget<SelectableText>(
            find.descendant(
              of: find.byKey(const Key('export-preview')),
              matching: find.byType(SelectableText),
            ),
          )
          .data!;
      expect(preview, isNot(contains('"notes"')));
      await tester.tap(find.byKey(const Key('export-include-notes')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('export-save-button')));
      await tester.pumpAndSettle();
      expect(writer.fileName, 'export-book-annotations.json');
      expect(writer.mimeType, 'application/json');
      final savedText = utf8.decode(writer.bytes!);
      final decoded = jsonDecode(savedText) as Map<String, dynamic>;
      expect(decoded['book']['title'], 'Export Book');
      expect(decoded['notes'][0]['text'], 'Updated note text');
      expect(
        find.textContaining('Saved export-book-annotations.json'),
        findsOneWidget,
      );

      // Clipboard copy captures the same serialized content.
      String? copiedText;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copiedText = (call.arguments as Map)['text'] as String?;
          }
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await tester.tap(find.byKey(const Key('export-copy-button')));
      await tester.pumpAndSettle();
      expect(copiedText, savedText);
      expect(find.text('Annotations copied to clipboard.'), findsOneWidget);
      await tester.tap(find.byKey(const Key('export-close-button')));
      await tester.pumpAndSettle();

      // Delete the note and bookmark from Contents.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Notes'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(Key('delete-note-${note.id}')));
      await tester.pumpAndSettle();
      expect(find.byKey(Key('note-row-${note.id}')), findsNothing);
      await tester.tap(find.text('Bookmarks'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(Key('remove-bookmark-${bookmark.id}')));
      await tester.pumpAndSettle();
      expect(find.byKey(Key('bookmark-row-${bookmark.id}')), findsNothing);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();

      // Bookmarks/notes from a previous session survive restart when kept.
      await controller.addBookmarkAtCurrentPosition();
      await controller.addNote(text: 'Persisted note');
      await unmountPageVoiceApp(tester);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(430, 860),
        platform: TargetPlatform.android,
      );
      final restartedContainer = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final restartedBookmarks = restartedContainer
          .read(readerControllerProvider(hash))
          .bookmarks;
      expect(restartedBookmarks, isNotEmpty);
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Bookmarks'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(Key('bookmark-row-${restartedBookmarks.last.id}')),
        findsOneWidget,
      );
      await tester.tap(find.text('Notes'));
      await tester.pumpAndSettle();
      expect(find.text('Persisted note'), findsWidgets);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'bookmarks, notes and export sheets fit narrow 320 px at 200% text scale',
    (tester) async {
      const hash = 'annotations-a11y';
      final book = simpleBook(
        title: 'Accessible Annotations',
        chaptersToParagraphs: {
          'Chapter One': [
            'The harbor bell rings at dawn while gulls circle the pier.',
          ],
        },
      );
      await seedSimpleBook(harness, hash: hash, book: book);
      final paragraphs = await harness.repository.getParagraphs(hash);
      final target = paragraphs.firstWhere(
        (p) => p.content.startsWith('The harbor'),
      );
      await harness.repository.addBookmark(
        bookId: hash,
        chapterId: target.chapterId,
        paragraphId: target.id,
        charOffset: 4,
      );
      await harness.repository.addNote(
        bookId: hash,
        chapterId: target.chapterId,
        paragraphId: target.id,
        startOffset: 4,
        endOffset: 10,
        content: 'A device-local note',
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.text('Bookmarks'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Bookmarks'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.text('Notes'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Notes'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Export annotations'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('export-preview')), findsOneWidget);
      expect(find.byKey(const Key('export-save-button')), findsOneWidget);
      await tester.tap(find.byKey(const Key('export-close-button')));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    },
  );
}
