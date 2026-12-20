import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/extraction/code_detection.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/text_layout.dart';

LayoutFragment _frag(
  String text,
  double left,
  double top, {
  double width = 120,
  double height = 11,
}) {
  return LayoutFragment(
    text: text,
    left: left,
    top: top,
    right: left + width,
    bottom: top + height,
  );
}

LayoutPage _layoutLines(List<(String, double, int)> lines) {
  final fragments = <LayoutFragment>[];
  for (var i = 0; i < lines.length; i++) {
    final (text, x, column) = lines[i];
    fragments.add(_frag(text, x, 60 + i * 16.0));
  }
  return TextLayout.layoutSinglePage(
    PageLayoutInput(
      pageNumber: 1,
      width: 600,
      height: 800,
      fragments: fragments,
    ),
  );
}

void main() {
  group('CodeDetection line evidence', () {
    test('detects Python, shell, config and operator lines', () {
      const codeLines = [
        'import os',
        'from pathlib import Path',
        'def greet(name):',
        '    message = "Hello " + name',
        '    # say hello',
        '    print(message)',
        '    return message',
        'class Greeter:',
        'if count > 0:',
        'for item in items:',
        'total = count + 1',
        r'$ pip install requests',
        'git status',
        '{"name": "value"}',
        'name: value',
        '#include <stdio.h>',
        'def main():',
      ];
      expect(
        CodeDetection.isLikelyCodeLine('int main(void) {'),
        isTrue,
      );
      expect(
        CodeDetection.isLikelyCodeBlock(const [
          CodeLineInfo(text: '#include <stdio.h>'),
          CodeLineInfo(text: 'int main(void) {'),
          CodeLineInfo(text: '  printf("hi");', indented: true),
          CodeLineInfo(text: '}'),
        ]),
        isTrue,
      );
      for (final line in codeLines) {
        expect(
          CodeDetection.isLikelyCodeLine(line, indented: line.startsWith(' ')),
          isTrue,
          reason: line,
        );
      }
    });

    test('keeps ordinary prose, hyphenated words, acronyms, URLs and numbers as prose', () {
      const proseLines = [
        'The reader moves slowly through the quiet harbor each morning.',
        'A well-known PDF document is available at https://example.com/docs.',
        'HTTP and PDF acronyms appear in normal technical prose.',
        'The value x = 5 is important for this example.',
        'Chapter 12 explains the result in detail.',
        'Use the menu to open the next section.',
        '123 456 7890',
        'A simple sentence ends with a period.',
      ];
      for (final line in proseLines) {
        expect(
          CodeDetection.isLikelyCodeLine(line),
          isFalse,
          reason: line,
        );
      }
    });

    test('requires conservative evidence for a code block', () {
      expect(
        CodeDetection.isLikelyCodeBlock(const [
          CodeLineInfo(text: 'def greet(name):'),
          CodeLineInfo(text: 'print(name)', indented: true),
        ]),
        isTrue,
      );
      expect(
        CodeDetection.isLikelyCodeBlock(const [
          CodeLineInfo(text: 'The answer is forty two.'),
          CodeLineInfo(text: 'Another ordinary prose line.'),
        ]),
        isFalse,
      );
      expect(
        CodeDetection.isLikelyCodeBlock(const [
          CodeLineInfo(text: '# just a note'),
          CodeLineInfo(text: '# another note'),
        ]),
        isFalse,
      );
    });
  });

  group('CodeDetection inline runs', () {
    test('keeps code punctuation, expressions, commands, paths and backticks', () {
      const text =
          'Set total_count to five before calling compute_value(items) or '
          'use the command git status and run python script.py. The camelCase '
          'name userName and os.path.join path appear here, with value == 0 '
          'and `npm run build` marked too.';
      final runs = CodeDetection.findInlineCodeRuns(text);
      final spans = [for (final run in runs) text.substring(run.start, run.end)];
      expect(spans, contains('git status'));
      expect(spans, contains('python script.py'));
      expect(spans, contains('os.path.join'));
      expect(spans, contains('value == 0'));
      expect(spans, contains('npm run build'));
      // Plain prose identifiers without code punctuation stay calm.
      expect(spans, isNot(contains('total_count')));
      expect(spans, isNot(contains('compute_value(items)')));
      expect(spans, isNot(contains('camelCase')));
      expect(spans, isNot(contains('userName')));
      // Ranges are ordered, non-overlapping, and within bounds.
      for (var i = 0; i < runs.length; i++) {
        expect(runs[i].start, greaterThanOrEqualTo(0));
        expect(runs[i].end, lessThanOrEqualTo(text.length));
        expect(runs[i].end, greaterThan(runs[i].start));
        if (i > 0) expect(runs[i].start, greaterThanOrEqualTo(runs[i - 1].end));
      }
    });

    test('does not wrap ordinary words, hyphens, acronyms or numbers', () {
      const text =
          'A well-known PDF guide explains plain words, HTTP status and 12345 '
          'numbers with e.g. ordinary abbreviations.';
      final runs = CodeDetection.findInlineCodeRuns(text);
      final spans = [for (final run in runs) text.substring(run.start, run.end)];
      expect(spans, isEmpty);
    });

    test('marks genuine URLs, paths and filenames for monospace', () {
      const text =
          'Read src/main.dart and the guide at https://example.com/foo_bar '
          'or open report.pdf.';
      final runs = CodeDetection.findInlineCodeRuns(text);
      final spans = [for (final run in runs) text.substring(run.start, run.end)];
      expect(spans, contains('src/main.dart'));
      expect(spans, contains('https://example.com/foo_bar'));
      expect(spans, contains('report.pdf'));
    });
  });

  group('TextLayout code blocks', () {
    test('groups contiguous Python lines preserving breaks and indentation', () {
      final page = _layoutLines([
        ('This paragraph introduces the code sample clearly.', 60, 0),
        ('import os', 60, 0),
        ('def total(items):', 60, 0),
        ('result = 0', 84, 0),
        ('# add each value', 84, 0),
        ('for item in items:', 84, 0),
        ('result += item', 108, 0),
        ('return result', 84, 0),
        ('This closing paragraph returns to ordinary prose.', 60, 0),
      ]);
      expect(
        page.blocks.map((b) => b.kind).toList(),
        [ParagraphKind.body, ParagraphKind.code, ParagraphKind.body],
      );
      final code = page.blocks[1];
      final lines = code.text.split('\n');
      expect(lines.first, 'import os');
      expect(lines, contains('def total(items):'));
      expect(lines, contains('    result = 0'));
      expect(lines.any((line) => line.startsWith('        result += item')),
          isTrue);
      expect(lines, contains('    return result'));
      expect(code.lineCount, 7);
      expect(page.blocks[0].text, contains('introduces the code sample'));
      expect(page.blocks[2].text, contains('closing paragraph'));
    });

    test('does not misclassify ordinary prose paragraphs as code', () {
      final page = _layoutLines([
        ('The reader moves slowly through the quiet harbor each morning.', 60, 0),
        ('It follows every sentence with calm spacing and steady rhythm.', 60, 0),
        ('A well-known PDF guide is available at https://example.com/docs.', 60, 0),
        ('The value x = 5 is important for this particular example.', 60, 0),
        ('1984 42 7 100', 60, 0),
      ]);
      expect(page.blocks, isNotEmpty);
      expect(
        page.blocks.every((b) => b.kind == ParagraphKind.body),
        isTrue,
        reason: page.blocks.map((b) => '${b.kind}:${b.text}').join(' | '),
      );
    });
  });
}
