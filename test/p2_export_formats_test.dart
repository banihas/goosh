import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/annotation_export.dart';
import 'package:pagevoice/features/reader/export_delivery.dart';

import 'support/test_harness.dart';

class _FakeShare implements ExportShareService {
  String? subject;
  String? text;

  @override
  Future<void> shareText({
    required String subject,
    required String text,
  }) async {
    this.subject = subject;
    this.text = text;
  }
}

class _Writer implements ExportFileWriter {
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

AnnotationExportData _data() {
  return AnnotationExportData(
    bookTitle: 'A <Unsafe> & "Quoted" Title',
    bookAuthor: 'Ada <script> Author',
    exportedAt: DateTime.utc(2026, 12, 20, 12),
    highlights: [
      ExportHighlight(
        id: 'h1',
        chapterTitle: 'Chapter <One>',
        paragraphId: 'p1',
        startOffset: 0,
        endOffset: 4,
        text: 'Text <mark> & stuff',
        createdAt: DateTime.utc(2026, 12, 20, 10),
      ),
    ],
    notes: [
      ExportNote(
        id: 'n1',
        chapterTitle: 'Chapter <One>',
        paragraphId: 'p1',
        startOffset: 0,
        endOffset: 4,
        context: 'Context <b>',
        text: 'First line\nSecond <script> line',
        createdAt: DateTime.utc(2026, 12, 20, 10),
        updatedAt: DateTime.utc(2026, 12, 20, 11),
      ),
    ],
    bookmarks: [
      ExportBookmark(
        id: 'b1',
        chapterTitle: 'Chapter Two',
        paragraphId: 'p2',
        charOffset: 4,
        snippet: 'Bookmark <i>snippet</i>',
        createdAt: DateTime.utc(2026, 12, 20, 9),
      ),
    ],
    imageHighlights: [
      ExportImageHighlight(
        id: 'i1',
        targetKind: 'page',
        pageNumber: 3,
        left: 0.1,
        top: 0.2,
        width: 0.3,
        height: 0.4,
        note: 'Region <note>',
        createdAt: DateTime.utc(2026, 12, 20, 8),
        updatedAt: DateTime.utc(2026, 12, 20, 8),
      ),
    ],
    readingPosition: const ExportPosition(
      chapterTitle: 'Chapter One',
      paragraphId: 'p1',
      charOffset: 2,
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

  test('plain text and HTML exports escape content and include all sections', () {
    final data = _data();
    final plain = buildAnnotationPlainText(data);
    expect(plain, contains('A <Unsafe> & "Quoted" Title'));
    expect(plain, contains('HIGHLIGHTS'));
    expect(plain, contains('NOTES'));
    expect(plain, contains('BOOKMARKS'));
    expect(plain, contains('IMAGE HIGHLIGHTS'));
    expect(plain, contains('POSITIONS'));
    expect(plain, contains('Reading: Chapter One (42%)'));
    expect(plain, contains('Listening: Chapter Two (60%)'));
    expect(plain, contains('First line'));
    expect(plain, contains('Region <note>'));

    final html = buildAnnotationHtml(data);
    expect(html, startsWith('<!DOCTYPE html>'));
    expect(html, contains('A &lt;Unsafe&gt; &amp; &quot;Quoted&quot; Title'));
    expect(html, contains('Ada &lt;script&gt; Author'));
    expect(html, contains('&lt;mark&gt;'));
    expect(html, contains('&lt;script&gt; line'));
    expect(html, isNot(contains('<Unsafe>')));
    expect(html, isNot(contains('<script>')));
    expect(html, contains('Image highlights'));
    expect(html, contains('Region &lt;note&gt;'));
    expect(html, contains('Reading: Chapter One (42%)'));

    final json = jsonDecode(buildAnnotationJson(data)) as Map<String, dynamic>;
    expect(json['imageHighlights'][0]['rect']['left'], 0.1);
    expect(json['imageHighlights'][0]['note'], 'Region <note>');
    final scoped = buildAnnotationHtml(
      data,
      includeHighlights: false,
      includeNotes: false,
      includeBookmarks: false,
      includeImageHighlights: false,
      includePositions: false,
    );
    expect(scoped, isNot(contains('Chapter &lt;One&gt;')));
    expect(scoped, contains('<h1>'));
  });

  testWidgets('reader export offers plain text/HTML and Settings shares export', (
    tester,
  ) async {
    const hash = 'export-formats';
    final book = simpleBook(
      title: 'Export <Book>',
      author: 'Ada Writer',
      chaptersToParagraphs: {
        'Chapter One': ['The harbor bell rings at dawn.'],
      },
    );
    await seedSimpleBook(harness, hash: hash, book: book);
    final paragraphs = await harness.repository.getParagraphs(hash);
    await harness.repository.addHighlight(
      bookId: hash,
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 9,
    );
    await harness.repository.addNote(
      bookId: hash,
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 9,
      content: 'Export note body',
    );
    final writer = _Writer();
    final share = _FakeShare();
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(430, 900),
      platform: TargetPlatform.android,
      extraOverrides: [
        exportFileWriterProvider.overrideWithValue(writer),
        exportShareServiceProvider.overrideWithValue(share),
      ],
    );
    await tester.tap(find.byKey(const Key('reader-more-menu')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Export annotations'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('export-preview')), findsOneWidget);
    expect(find.byKey(const Key('segment-plain-text')), findsOneWidget);
    expect(find.byKey(const Key('segment-html')), findsOneWidget);
    expect(find.byKey(const Key('export-include-images')), findsOneWidget);

    String previewText() => tester
        .widget<SelectableText>(
          find.descendant(
            of: find.byKey(const Key('export-preview')),
            matching: find.byType(SelectableText),
          ),
        )
        .data!;

    await tester.tap(find.byKey(const Key('segment-plain-text')));
    await tester.pumpAndSettle();
    expect(previewText(), contains('HIGHLIGHTS'));
    expect(previewText(), contains('Export note body'));
    expect(find.byKey(const Key('export-share-button')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('export-share-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('export-share-button')));
    await tester.pumpAndSettle();
    expect(share.subject, contains('Export <Book>'));
    expect(share.text, contains('Export note body'));
    expect(find.text('Share sheet opened.'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('export-save-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('export-save-button')));
    await tester.pumpAndSettle();
    expect(writer.fileName, 'export-book-annotations.txt');
    expect(writer.mimeType, 'text/plain');

    await tester.ensureVisible(find.byKey(const Key('segment-html')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('segment-html')));
    await tester.pumpAndSettle();
    expect(previewText(), startsWith('<!DOCTYPE html>'));
    expect(previewText(), contains('Export &lt;Book&gt;'));
    expect(previewText(), isNot(contains('<Book>')));
    await tester.ensureVisible(find.byKey(const Key('export-save-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('export-save-button')));
    await tester.pumpAndSettle();
    expect(writer.fileName, 'export-book-annotations.html');
    expect(writer.mimeType, 'text/html');
    await tester.tap(find.byKey(const Key('export-close-button')));
    await tester.pumpAndSettle();
    await unmountPageVoiceApp(tester);

    // Settings shares the same export flow without opening the reader.
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings',
      size: const Size(1280, 1000),
      platform: TargetPlatform.macOS,
      extraOverrides: [exportFileWriterProvider.overrideWithValue(writer)],
    );
    await tester.ensureVisible(find.byKey(const Key('settings-export-tile')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-export-tile')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('export-picker-book-$hash')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('export-preview')), findsOneWidget);
    expect(previewText(), contains('Export note body'));
    await tester.tap(find.byKey(const Key('export-close-button')));
    await tester.pumpAndSettle();
    await unmountPageVoiceApp(tester);
  });
}
