import 'dart:convert';
import 'dart:typed_data';

/// Deterministic PDF fixture generator used by extraction tests and
/// integration tests. It emits simple Type1 Helvetica PDFs with optional
/// outlines, metadata, images (text-less pages), running headers/footers and
/// two-column layouts.
class FixtureLine {
  const FixtureLine({
    required this.text,
    required this.x,
    required this.y,
    this.fontSize = 11,
    this.bold = false,
  });

  final String text;
  final double x;
  final double y;
  final double fontSize;
  final bool bold;
}

class FixturePage {
  const FixturePage({this.lines = const [], this.drawImage = false});

  final List<FixtureLine> lines;

  /// When true, paints a filled rectangle (a text-less "image" page). If
  /// [lines] is also non-empty, the page contains both.
  final bool drawImage;
}

class FixtureOutline {
  const FixtureOutline({
    required this.title,
    required this.pageNumber,
    this.children = const [],
  });

  final String title;
  final int pageNumber;
  final List<FixtureOutline> children;
}

class PdfFixture {
  const PdfFixture({
    required this.pages,
    this.title,
    this.author,
    this.outline = const [],
  });

  final String? title;
  final String? author;
  final List<FixturePage> pages;
  final List<FixtureOutline> outline;

  Uint8List build() => buildFixturePdf(this);
}

String _escapePdfLiteral(String text) {
  final buffer = StringBuffer();
  for (final rune in text.runes) {
    if (rune == 0x5C) {
      buffer.write(r'\\');
    } else if (rune == 0x28) {
      buffer.write(r'\(');
    } else if (rune == 0x29) {
      buffer.write(r'\)');
    } else if (rune >= 0x20 && rune < 0x7F) {
      buffer.writeCharCode(rune);
    } else if (rune == 0x2014) {
      buffer.write('-');
    } else if (rune == 0x2013) {
      buffer.write('-');
    } else if (rune == 0x201C || rune == 0x201D) {
      buffer.write('"');
    } else if (rune == 0x2019) {
      buffer.write("'");
    } else {
      buffer.write('?');
    }
  }
  return buffer.toString();
}

class _OutlineObj {
  _OutlineObj(this.number, this.node, this.parentNumber);

  final int number;
  final FixtureOutline node;
  final int parentNumber;
  int? firstChild;
  int? lastChild;
  int? nextSibling;
  int? prevSibling;
  int descendantCount = 0;
  final List<_OutlineObj> children = [];
}

Uint8List buildFixturePdf(PdfFixture fixture) {
  final pageCount = fixture.pages.length;
  const catalogNum = 1;
  const pagesNum = 2;
  const fontRegularNum = 3;
  const fontBoldNum = 4;
  const infoNum = 5;
  int pageObjNum(int index) => 6 + index * 2;
  int contentObjNum(int index) => 6 + index * 2 + 1;

  var nextObjNum = 6 + pageCount * 2;
  final hasOutline = fixture.outline.isNotEmpty;
  final int outlinesRootNum;
  final List<_OutlineObj> outlineObjs = [];
  if (hasOutline) {
    outlinesRootNum = nextObjNum++;
    void register(FixtureOutline node, int parentNum, List<_OutlineObj> siblings) {
      final obj = _OutlineObj(nextObjNum++, node, parentNum);
      siblings.add(obj);
      for (final child in node.children) {
        register(child, obj.number, obj.children);
      }
    }

    for (final node in fixture.outline) {
      register(node, outlinesRootNum, outlineObjs);
    }
    int annotate(_OutlineObj obj) {
      var count = 0;
      for (var i = 0; i < obj.children.length; i++) {
        final child = obj.children[i];
        child.prevSibling = i == 0 ? null : obj.children[i - 1].number;
        child.nextSibling = i == obj.children.length - 1
            ? null
            : obj.children[i + 1].number;
        count += 1 + annotate(child);
      }
      if (obj.children.isNotEmpty) {
        obj.firstChild = obj.children.first.number;
        obj.lastChild = obj.children.last.number;
      }
      obj.descendantCount = count;
      return count;
    }

    for (var i = 0; i < outlineObjs.length; i++) {
      final obj = outlineObjs[i];
      obj.prevSibling = i == 0 ? null : outlineObjs[i - 1].number;
      obj.nextSibling = i == outlineObjs.length - 1
          ? null
          : outlineObjs[i + 1].number;
      annotate(obj);
    }
  } else {
    outlinesRootNum = 0;
  }

  final objects = List<String?>.filled(nextObjNum, null);

  // Catalog.
  final catalog = StringBuffer(
    '<< /Type /Catalog /Pages $pagesNum 0 R',
  );
  if (hasOutline) {
    catalog.write(' /Outlines $outlinesRootNum 0 R /PageMode /UseOutlines');
  }
  catalog.write(' >>');
  objects[catalogNum] = catalog.toString();

  // Pages tree.
  objects[pagesNum] =
      '<< /Type /Pages /Kids [${[for (var i = 0; i < pageCount; i++) '${pageObjNum(i)} 0 R'].join(' ')}] /Count $pageCount >>';

  // Fonts.
  objects[fontRegularNum] =
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[fontBoldNum] =
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  // Info metadata.
  final info = StringBuffer('<<');
  if (fixture.title != null) {
    info.write(' /Title (${_escapePdfLiteral(fixture.title!)})');
  }
  if (fixture.author != null) {
    info.write(' /Author (${_escapePdfLiteral(fixture.author!)})');
  }
  info.write(' >>');
  objects[infoNum] = info.toString();

  // Pages + content streams.
  for (var i = 0; i < pageCount; i++) {
    final page = fixture.pages[i];
    objects[pageObjNum(i)] =
        '<< /Type /Page /Parent $pagesNum 0 R /MediaBox [0 0 612 792] '
        '/Resources << /Font << /F1 $fontRegularNum 0 R /F2 $fontBoldNum 0 R >> >> '
        '/Contents ${contentObjNum(i)} 0 R >>';
    final stream = StringBuffer();
    if (page.drawImage) {
      stream.write('0.82 0.82 0.85 rg 52 120 508 552 re f\n');
      stream.write('0.55 0.58 0.64 rg 150 280 312 232 re f\n');
    }
    for (final line in page.lines) {
      final font = line.bold ? '/F2' : '/F1';
      stream.write(
        'BT $font ${line.fontSize} Tf 1 0 0 1 ${line.x} ${line.y} Tm '
        '(${_escapePdfLiteral(line.text)}) Tj ET\n',
      );
    }
    final streamText = stream.toString();
    final streamBytes = utf8.encode(streamText);
    objects[contentObjNum(i)] =
        '<< /Length ${streamBytes.length} >>\nstream\n$streamText\nendstream';
  }

  // Outlines.
  if (hasOutline) {
    final root = StringBuffer('<< /Type /Outlines');
    if (outlineObjs.isNotEmpty) {
      final total = outlineObjs.fold<int>(
        0,
        (sum, obj) => sum + 1 + obj.descendantCount,
      );
      root.write(
        ' /First ${outlineObjs.first.number} 0 R /Last ${outlineObjs.last.number} 0 R /Count $total',
      );
    }
    root.write(' >>');
    objects[outlinesRootNum] = root.toString();

    void emitOutline(_OutlineObj obj) {
      final b = StringBuffer('<< /Title (${_escapePdfLiteral(obj.node.title)})');
      b.write(' /Parent ${obj.parentNumber} 0 R');
      if (obj.prevSibling != null) b.write(' /Prev ${obj.prevSibling} 0 R');
      if (obj.nextSibling != null) b.write(' /Next ${obj.nextSibling} 0 R');
      if (obj.firstChild != null) {
        b.write(' /First ${obj.firstChild} 0 R /Last ${obj.lastChild} 0 R');
        b.write(' /Count ${obj.descendantCount}');
      }
      final pageIdx = obj.node.pageNumber - 1;
      final safePageIdx = pageIdx.clamp(0, pageCount - 1);
      b.write(' /Dest [${pageObjNum(safePageIdx)} 0 R /Fit] >>');
      objects[obj.number] = b.toString();
      for (final child in obj.children) {
        emitOutline(child);
      }
    }

    for (final obj in outlineObjs) {
      emitOutline(obj);
    }
  }

  // Serialize with a classic xref table.
  final out = BytesBuilder(copy: false);
  void writeAscii(String text) => out.add(latin1.encode(text));
  writeAscii('%PDF-1.4\n');
  out.add([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]);
  final offsets = <int>[];
  for (var num = 1; num < nextObjNum; num++) {
    offsets.add(out.length);
    writeAscii('$num 0 obj\n');
    writeAscii(objects[num] ?? '<< >>');
    writeAscii('\nendobj\n');
  }
  final xrefOffset = out.length;
  writeAscii('xref\n0 $nextObjNum\n');
  writeAscii('0000000000 65535 f \n');
  for (final offset in offsets) {
    writeAscii('${offset.toString().padLeft(10, '0')} 00000 n \n');
  }
  writeAscii('trailer\n<< /Size $nextObjNum /Root $catalogNum 0 R');
  if (fixture.title != null || fixture.author != null) {
    writeAscii(' /Info $infoNum 0 R');
  }
  writeAscii(' >>\nstartxref\n$xrefOffset\n%%EOF\n');
  return out.takeBytes();
}

// -----------------------------------------------------------------------------
// Fixture documents
// -----------------------------------------------------------------------------

List<FixtureLine> _bodyLines(
  List<String> sentences, {
  double x = 60,
  double startY = 680,
  double step = 18,
  double fontSize = 11,
}) {
  final lines = <FixtureLine>[];
  for (var i = 0; i < sentences.length; i++) {
    lines.add(
      FixtureLine(
        text: sentences[i],
        x: x,
        y: startY - i * step,
        fontSize: fontSize,
      ),
    );
  }
  return lines;
}

const _lorem = [
  'The morning light moved slowly across the quiet harbor and the boats.',
  'A careful reader notices how each paragraph carries the argument forward.',
  'PageVoice reflows the text into calm chapters with a clear reading order.',
  'Long paragraphs are paginated by line metrics rather than rough estimates.',
  'Highlights keep paragraph relative offsets so they survive repagination.',
  'Narration follows the same anchors and keeps the original page in view.',
  'The fixture text is intentionally plain so extraction tests stay stable.',
  'Every sentence ends with punctuation and the next line starts uppercase.',
];

/// Nested outline + three top-level chapters and a front-matter page.
PdfFixture outlineThreeChaptersFixture() {
  return PdfFixture(
    title: 'Fixture Outline Book',
    author: 'Fixture Author',
    pages: [
      const FixturePage(
        lines: [
          FixtureLine(
            text: 'Fixture Outline Book',
            x: 60,
            y: 700,
            fontSize: 24,
            bold: true,
          ),
          FixtureLine(
            text: 'Front matter precedes the first outline destination page.',
            x: 60,
            y: 640,
          ),
          FixtureLine(
            text: 'It becomes its own chapter before Chapter One begins.',
            x: 60,
            y: 622,
          ),
          FixtureLine(
            text: 'Metadata supplies the title and author for this fixture.',
            x: 60,
            y: 604,
          ),
          FixtureLine(
            text: 'Deterministic identifiers keep anchors stable across runs.',
            x: 60,
            y: 586,
          ),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter One',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(0, 3), startY: 660),
          const FixtureLine(
            text: 'Section Alpha',
            x: 60,
            y: 560,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(3, 5), startY: 520),
          const FixtureLine(
            text: 'Subsection A1',
            x: 60,
            y: 440,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(5, 7), startY: 400),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter Two',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(0, 4), startY: 660),
          const FixtureLine(
            text: 'Section Beta',
            x: 60,
            y: 560,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(4, 7), startY: 520),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter Three',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(1, 5), startY: 660),
          const FixtureLine(
            text: 'Section Gamma',
            x: 60,
            y: 560,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(5, 8), startY: 520),
        ],
      ),
    ],
    outline: const [
      FixtureOutline(
        title: 'Chapter One',
        pageNumber: 2,
        children: [
          FixtureOutline(
            title: 'Section Alpha',
            pageNumber: 2,
            children: [FixtureOutline(title: 'Subsection A1', pageNumber: 2)],
          ),
        ],
      ),
      FixtureOutline(
        title: 'Chapter Two',
        pageNumber: 3,
        children: [FixtureOutline(title: 'Section Beta', pageNumber: 3)],
      ),
      FixtureOutline(
        title: 'Chapter Three',
        pageNumber: 4,
        children: [FixtureOutline(title: 'Section Gamma', pageNumber: 4)],
      ),
    ],
  );
}

/// No outline, but large heading lines exist: heading fallback starts chapters.
PdfFixture noOutlineHeadingsFixture() {
  return PdfFixture(
    title: 'Heading Fallback Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Beginning',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(0, 5), startY: 660),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Middle',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(1, 6), startY: 660),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'End',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines(_lorem.sublist(2, 7), startY: 660),
        ],
      ),
    ],
  );
}

/// No outline and no headings: single Document chapter with one TOC entry per
/// text page.
PdfFixture plainTextNoOutlineFixture() {
  return PdfFixture(
    title: 'Plain Text Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(lines: _bodyLines(_lorem.sublist(0, 5), startY: 700)),
      FixturePage(lines: _bodyLines(_lorem.sublist(2, 7), startY: 700)),
      FixturePage(lines: _bodyLines(_lorem.sublist(3, 8), startY: 700)),
    ],
  );
}

/// Two pages of clean two-column text (no fragment crosses the central band).
PdfFixture twoColumnFixture() {
  const leftLines = [
    'Left column line one begins.',
    'Left column line two follows.',
    'Left column line three reads.',
    'Left column line four continues.',
    'Left column line five adds.',
    'Left column line six closes.',
    'Left column line seven starts.',
    'Left column line eight ends.',
    'Left column line nine repeats.',
    'Left column line ten finishes.',
    'Left column line eleven stays.',
    'Left column line twelve stops.',
  ];
  const rightLines = [
    'Right column line one begins.',
    'Right column line two follows.',
    'Right column line three reads.',
    'Right column line four continues.',
    'Right column line five adds.',
    'Right column line six closes.',
    'Right column line seven starts.',
    'Right column line eight ends.',
    'Right column line nine repeats.',
    'Right column line ten finishes.',
    'Right column line eleven stays.',
    'Right column line twelve stops.',
  ];
  FixturePage columnPage() {
    final lines = <FixtureLine>[];
    for (var i = 0; i < leftLines.length; i++) {
      lines.add(FixtureLine(text: leftLines[i], x: 40, y: 720 - i * 20));
    }
    for (var i = 0; i < rightLines.length; i++) {
      lines.add(FixtureLine(text: rightLines[i], x: 400, y: 720 - i * 20));
    }
    return FixturePage(lines: lines);
  }

  return PdfFixture(
    title: 'Two Column Fixture',
    author: 'Fixture Author',
    pages: [columnPage(), columnPage()],
  );
}

/// Text-less pages: must be rejected as scanned/image-only.
PdfFixture imageOnlyFixture() {
  return const PdfFixture(
    title: 'Image Only Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(drawImage: true),
      FixturePage(drawImage: true),
      FixturePage(drawImage: true),
    ],
  );
}

/// Six pages with repeated running header/footer and body text.
PdfFixture runningHeadersFixture() {
  final pages = <FixturePage>[];
  for (var page = 0; page < 6; page++) {
    final lines = <FixtureLine>[
      const FixtureLine(
        text: 'PageVoice Fixture Header',
        x: 60,
        y: 760,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'Page ${page + 1}',
        x: 280,
        y: 30,
        fontSize: 10,
      ),
    ];
    final body = <String>[
      'Running headers repeat on every page and should be removed cleanly.',
      'Footers with different page numbers normalise to the same pattern.',
      'Body text stays inside the central reading area of the page.',
      'Each page carries a handful of sentences so the fixture is accepted.',
      'Paragraph breaks follow punctuation and uppercase sentence starts.',
    ];
    for (var i = 0; i < body.length; i++) {
      lines.add(FixtureLine(text: body[i], x: 60, y: 680 - i * 18));
    }
    lines.add(FixtureLine(
      text: 'Extra line for page ${page + 1} keeps content varied enough.',
      x: 60,
      y: 560,
    ));
    pages.add(FixturePage(lines: lines));
  }
  return PdfFixture(
    title: 'Running Header Fixture',
    author: 'Fixture Author',
    pages: pages,
  );
}

/// Mixed document: page 2 has no text and becomes a pagePlaceholder paragraph.
PdfFixture mixedImagePageFixture() {
  FixturePage textPage(int number) => FixturePage(
    lines: [
      FixtureLine(
        text: 'Text page $number opens with a complete declarative sentence.',
        x: 60,
        y: 680,
      ),
      FixtureLine(
        text: 'The second sentence continues the narrative for this page.',
        x: 60,
        y: 662,
      ),
      FixtureLine(
        text: 'A third sentence keeps the selectable text above thresholds.',
        x: 60,
        y: 644,
      ),
      FixtureLine(
        text: 'Another line adds enough characters for a comfortable import.',
        x: 60,
        y: 626,
      ),
      FixtureLine(
        text: 'The final sentence of the page ends with clear punctuation.',
        x: 60,
        y: 608,
      ),
    ],
  );
  return PdfFixture(
    title: 'Mixed Image Page Fixture',
    author: 'Fixture Author',
    pages: [
      textPage(1),
      const FixturePage(drawImage: true),
      textPage(3),
    ],
  );
}

/// Text below the 500 non-whitespace character threshold.
PdfFixture insufficientTextFixture() {
  return const PdfFixture(
    title: 'Short Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          FixtureLine(text: 'A short page with too little text.', x: 60, y: 700),
        ],
      ),
    ],
  );
}
