import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';

import 'fixtures/pdf_fixtures.dart';

late Directory _tempRoot;
late Directory _pdfiumCache;

Future<String> _writeFixture(PdfFixture fixture, String name) async {
  final dir = await Directory(
    p.join(_tempRoot.path, name.replaceAll(RegExp(r'[^a-zA-Z0-9]'), '_')),
  ).create(recursive: true);
  final file = File(p.join(dir.path, name));
  await file.writeAsBytes(fixture.build(), flush: true);
  return file.path;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    _tempRoot = await Directory.systemTemp.createTemp('pagevoice_extract_test_');
    _pdfiumCache = await Directory(
      p.join(_tempRoot.path, 'pdfium_cache'),
    ).create(recursive: true);
    await pdfrxInitialize(tmpPath: _pdfiumCache.path);
  });

  tearDownAll(() async {
    try {
      await _tempRoot.delete(recursive: true);
    } catch (_) {}
  });

  test('nested outline fixture maps chapters, nested TOC and metadata', () async {
    final path = await _writeFixture(
      outlineThreeChaptersFixture(),
      'outline_three_chapters.pdf',
    );
    final progress = <ExtractionProgress>[];
    final result = await PdfExtractor().extract(
      path,
      sourceFileName: 'outline_three_chapters.pdf',
      onProgress: progress.add,
    );

    expect(result.title, 'Fixture Outline Book');
    expect(result.author, 'Fixture Author');
    expect(result.pageCount, 4);

    expect(
      result.chapters.map((c) => c.title).toList(),
      ['Front matter', 'Chapter One', 'Chapter Two', 'Chapter Three'],
    );
    expect(result.chapters.map((c) => c.id).toList(), [
      'c0001',
      'c0002',
      'c0003',
      'c0004',
    ]);
    expect(result.chapters.map((c) => c.orderIndex).toList(), [0, 1, 2, 3]);
    expect(result.chapters.map((c) => c.startPage).toList(), [1, 2, 3, 4]);

    // Deterministic paragraph IDs in reading order.
    for (var i = 0; i < result.paragraphs.length; i++) {
      final paragraph = result.paragraphs[i];
      expect(paragraph.id, 'p${(i + 1).toString().padLeft(6, '0')}');
      expect(paragraph.orderIndex, i);
    }

    // Front matter is extracted before Chapter One.
    final frontMatter = result.paragraphs
        .where((p) => p.chapterId == 'c0001')
        .toList();
    expect(frontMatter, isNotEmpty);
    expect(frontMatter.any((p) => p.text.contains('Front matter')), isTrue);

    final chapterOne = result.paragraphs
        .where((p) => p.chapterId == 'c0002')
        .toList();
    expect(chapterOne.first.text, 'Chapter One');
    expect(chapterOne.first.kind, ParagraphKind.heading);
    expect(chapterOne.first.sourcePage, 2);

    MapEntry<String, String> findParagraph(String text) {
      final paragraph = result.paragraphs.firstWhere((p) => p.text == text);
      return MapEntry(paragraph.id, paragraph.chapterId);
    }

    // Nested TOC entries in pre-order with parent links and heading targets.
    expect(
      result.tocEntries.map((e) => e.title).toList(),
      [
        'Chapter One',
        'Section Alpha',
        'Subsection A1',
        'Chapter Two',
        'Section Beta',
        'Chapter Three',
        'Section Gamma',
      ],
    );
    expect(
      result.tocEntries.map((e) => e.id).toList(),
      ['t0001', 't0002', 't0003', 't0004', 't0005', 't0006', 't0007'],
    );
    expect(result.tocEntries.map((e) => e.depth).toList(), [
      0,
      1,
      2,
      0,
      1,
      0,
      1,
    ]);
    expect(result.tocEntries.map((e) => e.parentId).toList(), [
      null,
      't0001',
      't0002',
      null,
      't0004',
      null,
      't0006',
    ]);
    for (var i = 0; i < result.tocEntries.length; i++) {
      expect(result.tocEntries[i].orderIndex, i);
    }

    final expectedTargets = <String, List<String>>{
      'Chapter One': ['Chapter One', 'c0002'],
      'Section Alpha': ['Section Alpha', 'c0002'],
      'Subsection A1': ['Subsection A1', 'c0002'],
      'Chapter Two': ['Chapter Two', 'c0003'],
      'Section Beta': ['Section Beta', 'c0003'],
      'Chapter Three': ['Chapter Three', 'c0004'],
      'Section Gamma': ['Section Gamma', 'c0004'],
    };
    for (final entry in result.tocEntries) {
      final expected = expectedTargets[entry.title]!;
      final target = findParagraph(expected[0]);
      expect(entry.targetParagraphId, target.key, reason: entry.title);
      expect(entry.targetChapterId, expected[1], reason: entry.title);
    }

    // Cover is a 600px-tall JPEG.
    expect(result.coverJpeg, isNotNull);
    expect(result.coverJpeg!.sublist(0, 3), [0xFF, 0xD8, 0xFF]);
    final decoded = img.decodeJpg(result.coverJpeg!);
    expect(decoded, isNotNull);
    expect(decoded!.height, 600);

    // Progress reports page-by-page reading and chapter building.
    expect(
      progress.any((pr) => pr.stage == 'Reading pages' && pr.page == 4),
      isTrue,
    );
    expect(progress.any((pr) => pr.stage == 'Building chapters'), isTrue);

    // Deterministic across runs.
    final second = await PdfExtractor().extract(
      path,
      sourceFileName: 'outline_three_chapters.pdf',
    );
    expect(
      second.paragraphs.map((p) => '${p.id}|${p.chapterId}|${p.text}').toList(),
      result.paragraphs.map((p) => '${p.id}|${p.chapterId}|${p.text}').toList(),
    );
    expect(
      second.tocEntries
          .map((e) => '${e.id}|${e.targetParagraphId}|${e.title}')
          .toList(),
      result.tocEntries
          .map((e) => '${e.id}|${e.targetParagraphId}|${e.title}')
          .toList(),
    );
  });

  test('outline-less fixture detects headings as chapters', () async {
    final path = await _writeFixture(
      noOutlineHeadingsFixture(),
      'text_no_outline.pdf',
    );
    final result = await PdfExtractor().extract(
      path,
      sourceFileName: 'text_no_outline.pdf',
    );

    expect(result.title, 'Heading Fallback Fixture');
    expect(
      result.chapters.map((c) => c.title).toList(),
      ['Beginning', 'Middle', 'End'],
    );
    expect(result.chapters.map((c) => c.id).toList(), ['c0001', 'c0002', 'c0003']);
    expect(result.chapters.map((c) => c.startPage).toList(), [1, 2, 3]);
    expect(result.tocEntries.map((e) => e.title).toList(), [
      'Beginning',
      'Middle',
      'End',
    ]);
    for (final entry in result.tocEntries) {
      final paragraph = result.paragraphs.firstWhere(
        (p) => p.id == entry.targetParagraphId,
      );
      expect(paragraph.text, entry.title);
      expect(paragraph.kind, ParagraphKind.heading);
      expect(entry.targetChapterId, paragraph.chapterId);
      expect(entry.depth, 0);
      expect(entry.parentId, isNull);
    }
  });

  test('plain text without outline or headings gets Document and page TOC', () async {
    final path = await _writeFixture(
      plainTextNoOutlineFixture(),
      'plain_text_no_outline.pdf',
    );
    final result = await PdfExtractor().extract(
      path,
      sourceFileName: 'plain_text_no_outline.pdf',
    );

    expect(result.chapters, hasLength(1));
    expect(result.chapters.single.title, 'Document');
    expect(result.chapters.single.id, 'c0001');
    expect(result.tocEntries, hasLength(3));
    expect(
      result.tocEntries.map((e) => e.title).toList(),
      ['Page 1', 'Page 2', 'Page 3'],
    );
    for (var i = 0; i < 3; i++) {
      final entry = result.tocEntries[i];
      final target = result.paragraphs.firstWhere(
        (p) => p.id == entry.targetParagraphId,
      );
      expect(target.sourcePage, i + 1);
      expect(entry.targetChapterId, 'c0001');
      expect(entry.depth, 0);
    }
    // First paragraph of each page is the TOC target.
    final pageStarts = <int, String>{};
    for (final paragraph in result.paragraphs) {
      pageStarts.putIfAbsent(paragraph.sourcePage, () => paragraph.id);
    }
    expect(result.tocEntries.map((e) => e.targetParagraphId).toList(), [
      pageStarts[1],
      pageStarts[2],
      pageStarts[3],
    ]);
    expect(
      result.paragraphs.every((p) => p.kind == ParagraphKind.body),
      isTrue,
    );
  });

  test('two-column fixture reads columns left-to-right', () async {
    final path = await _writeFixture(twoColumnFixture(), 'two_column.pdf');
    final result = await PdfExtractor().extract(
      path,
      sourceFileName: 'two_column.pdf',
    );
    expect(result.chapters.single.title, 'Document');
    expect(result.paragraphs.length, 48); // 24 lines x 2 pages
    expect(result.paragraphs[0].text, 'Left column line one begins.');
    expect(result.paragraphs[11].text, 'Left column line twelve stops.');
    expect(result.paragraphs[12].text, 'Right column line one begins.');
    expect(result.paragraphs[23].text, 'Right column line twelve stops.');
    expect(result.paragraphs[24].text, 'Left column line one begins.');
    expect(result.paragraphs[24].sourcePage, 2);
    expect(result.paragraphs[36].text, 'Right column line one begins.');
    expect(
      result.paragraphs.where((p) => p.sourcePage == 1).every(
        (p) => p.text.startsWith('Left') || p.text.startsWith('Right'),
      ),
      isTrue,
    );
  });

  test('image-only PDF is rejected as scanned', () async {
    final path = await _writeFixture(imageOnlyFixture(), 'image_only.pdf');
    await expectLater(
      PdfExtractor().extract(path, sourceFileName: 'image_only.pdf'),
      throwsA(isA<ScannedPdfException>()),
    );
  });

  test('too-little-text PDF is rejected with insufficient text error', () async {
    final path = await _writeFixture(
      insufficientTextFixture(),
      'insufficient_text.pdf',
    );
    await expectLater(
      PdfExtractor().extract(path, sourceFileName: 'insufficient_text.pdf'),
      throwsA(isA<InsufficientTextPdfException>()),
    );
  });

  test('running headers and footers are removed on five+ page documents', () async {
    final path = await _writeFixture(
      runningHeadersFixture(),
      'running_headers.pdf',
    );
    final result = await PdfExtractor().extract(
      path,
      sourceFileName: 'running_headers.pdf',
      // Rendering a cover is covered by another test.
      // ignore: avoid_redundant_argument_values
    );
    final texts = result.paragraphs.map((p) => p.text).toList();
    expect(
      texts.any((t) => t.contains('PageVoice Fixture Header')),
      isFalse,
    );
    expect(texts.any((t) => RegExp(r'^Page \d+$').hasMatch(t)), isFalse);
    expect(result.paragraphs.length, 36); // 6 body paragraphs x 6 pages
    expect(result.pageCount, 6);
    expect(result.chapters.single.title, 'Document');
    expect(result.tocEntries.map((e) => e.title).toList(), [
      'Page 1',
      'Page 2',
      'Page 3',
      'Page 4',
      'Page 5',
      'Page 6',
    ]);
  });

  test('text-less pages in mixed PDFs become pagePlaceholder paragraphs', () async {
    final path = await _writeFixture(
      mixedImagePageFixture(),
      'mixed_image_page.pdf',
    );
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'mixed_image_page.pdf',
    );
    expect(result.pageCount, 3);
    final placeholders = result.paragraphs
        .where((p) => p.kind == ParagraphKind.pagePlaceholder)
        .toList();
    expect(placeholders, hasLength(1));
    expect(placeholders.single.text, 'Page 2');
    expect(placeholders.single.sourcePage, 2);
    // TOC has one entry per text page (page 2 is a placeholder page).
    expect(result.tocEntries.map((e) => e.title).toList(), ['Page 1', 'Page 3']);
    final page2Placeholder = placeholders.single;
    expect(
      result.tocEntries.any((e) => e.targetParagraphId == page2Placeholder.id),
      isFalse,
    );
  });

  test('metadata falls back to filename and Unknown author', () async {
    final base = plainTextNoOutlineFixture();
    final fixture = PdfFixture(pages: base.pages, outline: base.outline);
    final path = await _writeFixture(fixture, 'My Fallback Title.pdf');
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'My Fallback Title.pdf',
    );
    expect(result.title, 'My Fallback Title');
    expect(result.author, 'Unknown author');
  });

  test('password protected and unreadable PDFs map to specific errors', () async {
    final passwordExtractor = PdfExtractor(
      openDocument: (_) async => throw const PdfPasswordException('locked'),
    );
    await expectLater(
      passwordExtractor.extract('/tmp/irrelevant.pdf', sourceFileName: 'a.pdf'),
      throwsA(isA<PasswordProtectedPdfException>()),
    );

    final brokenExtractor = PdfExtractor(
      openDocument: (_) async => throw Exception('corrupt'),
    );
    await expectLater(
      brokenExtractor.extract('/tmp/irrelevant.pdf', sourceFileName: 'a.pdf'),
      throwsA(isA<PdfExtractionFailedException>()),
    );
  });
}
