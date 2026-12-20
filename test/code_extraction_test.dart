import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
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
    _tempRoot = await Directory.systemTemp.createTemp(
      'pagevoice_code_extract_test_',
    );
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

  test('extracts Python code blocks, inline runs and prose negatives', () async {
    final path = await _writeFixture(pythonCodeFixture(), 'python_code.pdf');
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'python_code.pdf',
    );

    expect(result.chapters.map((c) => c.title).toList(), [
      'Chapter One',
      'Chapter Two',
      'Chapter Three',
    ]);
    expect(result.tocEntries.map((e) => e.title).toList(), [
      'Chapter One',
      'Section Alpha',
      'Subsection A1',
      'Chapter Two',
      'Section Beta',
      'Chapter Three',
      'Section Gamma',
    ]);

    final codeParagraphs = result.paragraphs
        .where((p) => p.kind == ParagraphKind.code)
        .toList();
    expect(codeParagraphs, hasLength(1));
    final code = codeParagraphs.single;
    final codeLines = code.text.split('\n');
    expect(codeLines, contains('import os'));
    expect(codeLines, contains('from pathlib import Path'));
    expect(codeLines, contains('def total(items):'));
    expect(codeLines, contains('    result = 0'));
    expect(codeLines, contains('    # add each value'));
    expect(codeLines, contains('    for item in items:'));
    expect(codeLines.any((line) => line.startsWith('        result += item')),
        isTrue);
    expect(codeLines, contains('    return result'));
    expect(code.text, isNot(contains('Subsection A1 begins')));

    Map<String, String> layoutTextByParagraph = {
      for (final paragraph in result.paragraphs) paragraph.id: paragraph.text,
    };
    final layoutById = {
      for (final layout in result.paragraphLayouts)
        layout.paragraphId: layout.layout,
    };

    String inlineSnippet(String paragraphId) {
      final text = layoutTextByParagraph[paragraphId]!;
      final runs = layoutById[paragraphId]?.inlineCodeRuns ?? const [];
      return [
        for (final run in runs) text.substring(run.start, run.end),
      ].join(' | ');
    }

    final allInlineSnippets = [
      for (final paragraph in result.paragraphs)
        if (paragraph.kind != ParagraphKind.code) inlineSnippet(paragraph.id),
    ].join(' | ');
    expect(allInlineSnippets, isNot(contains('total_count')));
    expect(allInlineSnippets, isNot(contains('compute_value(items)')));
    expect(allInlineSnippets, contains('git status'));
    expect(allInlineSnippets, contains('python script.py'));

    final variables = result.paragraphs.firstWhere(
      (p) => p.text.contains('camelCase name userName'),
    );
    final variableRuns = inlineSnippet(variables.id);
    expect(variableRuns, isNot(contains('userName')));
    expect(variableRuns, contains('os.path.join'));

    final negatives = result.paragraphs.firstWhere(
      (p) => p.text.contains('well-known PDF guide'),
    );
    expect(negatives.kind, ParagraphKind.body);
    // URLs are calm monospace links; ordinary prose identifiers stay plain.
    expect(inlineSnippet(negatives.id), 'https://example.com/docs');
    expect(inlineSnippet(negatives.id), isNot(contains('well-known')));
    expect(code.text, isNot(contains('well-known')));
    expect(
      result.paragraphs
          .where((p) => p.kind == ParagraphKind.code)
          .any((p) => p.text.contains('HTTP status')),
      isFalse,
    );
    expect(layoutById[code.id]?.inlineCodeRuns ?? const [], isEmpty);
  });

  test('merges a code block that continues across a page break', () async {
    final path = await _writeFixture(
      crossPageCodeFixture(),
      'cross_page_code.pdf',
    );
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'cross_page_code.pdf',
    );

    final codeParagraphs = result.paragraphs
        .where((p) => p.kind == ParagraphKind.code)
        .toList();
    expect(codeParagraphs, hasLength(1));
    final code = codeParagraphs.single;
    final lines = code.text.split('\n');
    expect(lines, contains('def compute(values):'));
    expect(lines, contains('    total = 0'));
    expect(lines, contains('    # loop over every value'));
    expect(lines, contains('    for value in values:'));
    expect(lines, contains('        if value > 0:'));
    expect(lines.any((line) => line.startsWith('            total += value')),
        isTrue);
    expect(lines, contains('    return total'));
    expect(lines.length, 7);

    final after = result.paragraphs.firstWhere(
      (p) => p.text.contains('After the continuing code block'),
    );
    expect(after.kind, ParagraphKind.body);
    expect(after.orderIndex, greaterThan(code.orderIndex));
  });

  test('code block metadata and extraction version are deterministic', () async {
    final path = await _writeFixture(pythonCodeFixture(), 'python_code2.pdf');
    final first = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'python_code2.pdf',
    );
    final second = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'python_code2.pdf',
    );
    expect(kExtractionVersion, 4);
    expect(
      first.paragraphs.map((p) => '${p.id}|${p.kind.wireName}|${p.text}').toList(),
      second.paragraphs
          .map((p) => '${p.id}|${p.kind.wireName}|${p.text}')
          .toList(),
    );
    expect(
      first.paragraphLayouts
          .map((l) => '${l.paragraphId}|${l.layout.inlineCodeRuns.length}')
          .toList(),
      second.paragraphLayouts
          .map((l) => '${l.paragraphId}|${l.layout.inlineCodeRuns.length}')
          .toList(),
    );
  });
}
