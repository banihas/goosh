import 'dart:convert';
import 'dart:math' as math;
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

class FixtureImage {
  const FixtureImage({
    required this.x,
    required this.y,
    required this.width,
    required this.height,
    this.pixelWidth = 64,
    this.pixelHeight = 48,
    this.channel = 0,
  });

  /// Placement in PDF page coordinates (origin bottom-left, in points).
  final double x;
  final double y;
  final double width;
  final double height;

  /// Intrinsic image dimensions in pixels.
  final int pixelWidth;
  final int pixelHeight;

  /// Selects a deterministic RGB pattern.
  final int channel;
}

class FixtureRect {
  const FixtureRect({
    required this.x,
    required this.y,
    required this.width,
    required this.height,
    this.gray = 0.4,
  });

  final double x;
  final double y;
  final double width;
  final double height;
  final double gray;
}

class FixturePage {
  const FixturePage({
    this.lines = const [],
    this.drawImage = false,
    this.images = const [],
    this.rects = const [],
    this.rotation = 0,
  });

  final List<FixtureLine> lines;

  /// When true, paints filled rectangles (a text-less "image" page). If
  /// [lines] is also non-empty, the page contains both.
  final bool drawImage;

  /// Embedded raster image XObjects placed on this page.
  final List<FixtureImage> images;

  /// Additional vector-drawn rectangles (for vector figure fixtures).
  final List<FixtureRect> rects;

  /// Clockwise page rotation in degrees (0, 90, 180, 270).
  final int rotation;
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

  // Allocate image XObjects after pages/content objects.
  final imageObjNums = <int>[];
  final imageByPage = <int, List<int>>{};
  var imageCursor = 6 + pageCount * 2;
  for (var i = 0; i < pageCount; i++) {
    final indices = <int>[];
    for (var j = 0; j < fixture.pages[i].images.length; j++) {
      final num = imageCursor++;
      imageObjNums.add(num);
      indices.add(num);
    }
    imageByPage[i] = indices;
  }

  var nextObjNum = imageCursor;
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

  final objects = List<Object?>.filled(nextObjNum, null);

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
    final xobjectIndices = imageByPage[i] ?? const <int>[];
    final xobjectResource = xobjectIndices.isEmpty
        ? ''
        : ' /XObject << ${[
            for (var j = 0; j < xobjectIndices.length; j++)
              '/Im$j ${xobjectIndices[j]} 0 R',
          ].join(' ')} >>';
    final rotate = page.rotation % 360 == 0 ? '' : ' /Rotate ${page.rotation % 360}';
    objects[pageObjNum(i)] =
        '<< /Type /Page /Parent $pagesNum 0 R /MediaBox [0 0 612 792]$rotate '
        '/Resources << /Font << /F1 $fontRegularNum 0 R /F2 $fontBoldNum 0 R >>$xobjectResource >> '
        '/Contents ${contentObjNum(i)} 0 R >>';
    final stream = StringBuffer();
    if (page.drawImage) {
      stream.write('0.82 0.82 0.85 rg 52 120 508 552 re f\n');
      stream.write('0.55 0.58 0.64 rg 150 280 312 232 re f\n');
    }
    for (final rect in page.rects) {
      stream.write(
        '${rect.gray.toStringAsFixed(2)} ${rect.gray.toStringAsFixed(2)} '
        '${rect.gray.toStringAsFixed(2)} rg '
        '${rect.x} ${rect.y} ${rect.width} ${rect.height} re f\n',
      );
    }
    for (var j = 0; j < page.images.length; j++) {
      final image = page.images[j];
      stream.write(
        'q ${image.width} 0 0 ${image.height} ${image.x} ${image.y} cm /Im$j Do Q\n',
      );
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

  // Embedded image XObjects.
  var cursor = 6 + pageCount * 2;
  for (final page in fixture.pages) {
    for (final image in page.images) {
      final width = image.pixelWidth;
      final height = image.pixelHeight;
      final pixels = <int>[];
      for (var y = 0; y < height; y++) {
        for (var x = 0; x < width; x++) {
          final r = ((x * 255) ~/ math.max(1, width - 1) + image.channel * 40) % 256;
          final g = ((y * 255) ~/ math.max(1, height - 1) + image.channel * 90) % 256;
          final b = (64 + ((x + y) * 7 + image.channel * 60) % 180) % 256;
          pixels
            ..add(r)
            ..add(g)
            ..add(b);
        }
      }
      final header = latin1.encode(
        '<< /Type /XObject /Subtype /Image /Width $width /Height $height '
        '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n',
      );
      final footer = latin1.encode('\nendstream');
      objects[cursor] = <int>[...header, ...pixels, ...footer];
      cursor++;
    }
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
    final body = objects[num] ?? '<< >>';
    if (body is String) {
      writeAscii(body);
    } else if (body is List<int>) {
      out.add(body);
    }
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

/// Deterministic figure fixture: embedded raster image(s) with a caption,
/// adjacent image fragments to merge, plus decorative full-page, tiny-icon and
/// repeated logo images that extraction must filter out.
PdfFixture embeddedFigureFixture() {
  List<FixtureLine> pageLines(String pageLabel, String caption) {
    return [
      FixtureLine(
        text: 'Chapter $pageLabel',
        x: 60,
        y: 720,
        fontSize: 22,
        bold: true,
      ),
      ..._bodyLines([
        'This page contains real embedded raster figures with a caption. $pageLabel',
        'Decorative images such as icons, backgrounds and repeated logos stay hidden.',
        'Paragraph text before the figure keeps the reading order deterministic.',
        'Another sentence above the figure establishes stable block boundaries.',
      ], startY: 680),
      FixtureLine(text: caption, x: 150, y: 330, fontSize: 11),
      ..._bodyLines([
        'Text below the caption continues after the inline figure block.',
        'The caption remains its own paragraph in every reflowed chapter view.',
        'Figure height participates in pagination so pages never overflow badly.',
        'Narration offsets remain anchored to original paragraph text spans.',
        'The final sentence adds enough selectable text for extraction thresholds.',
      ], startY: 285),
    ];
  }

  return PdfFixture(
    title: 'Embedded Figure Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: pageLines(
          'One',
          'Figure 1: Harbor map with adjacent raster fragments.',
        ),
        images: const [
          // Decorative page background (filtered).
          FixtureImage(
            x: 0,
            y: 0,
            width: 612,
            height: 792,
            pixelWidth: 160,
            pixelHeight: 200,
            channel: 3,
          ),
          // Tiny icon/bullet (filtered).
          FixtureImage(
            x: 40,
            y: 750,
            width: 12,
            height: 12,
            pixelWidth: 8,
            pixelHeight: 8,
            channel: 2,
          ),
          // Repeated header logo (filtered across pages).
          FixtureImage(
            x: 40,
            y: 735,
            width: 40,
            height: 40,
            pixelWidth: 32,
            pixelHeight: 32,
            channel: 4,
          ),
          // Two adjacent fragments of Figure 1 (merged into one figure).
          FixtureImage(
            x: 150,
            y: 390,
            width: 140,
            height: 190,
            pixelWidth: 112,
            pixelHeight: 152,
            channel: 0,
          ),
          FixtureImage(
            x: 295,
            y: 390,
            width: 155,
            height: 190,
            pixelWidth: 124,
            pixelHeight: 152,
            channel: 1,
          ),
        ],
      ),
      FixturePage(
        lines: pageLines(
          'Two',
          'Figure 2: Second page figure caption.',
        ),
        images: const [
          FixtureImage(
            x: 40,
            y: 735,
            width: 40,
            height: 40,
            pixelWidth: 32,
            pixelHeight: 32,
            channel: 4,
          ),
          FixtureImage(
            x: 180,
            y: 390,
            width: 250,
            height: 180,
            pixelWidth: 200,
            pixelHeight: 144,
            channel: 2,
          ),
        ],
      ),
    ],
  );
}

/// Multi-chapter fixture with a Python code block, inline variables/commands,
/// prose negatives and a nested outline for TOC/layout verification.
PdfFixture pythonCodeFixture() {
  List<FixtureLine> codeLines(double startY) {
    final lines = <FixtureLine>[
      FixtureLine(text: 'import os', x: 60, y: startY, fontSize: 10),
      FixtureLine(
        text: 'from pathlib import Path',
        x: 60,
        y: startY - 14,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'def total(items):',
        x: 60,
        y: startY - 28,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'result = 0',
        x: 84,
        y: startY - 42,
        fontSize: 10,
      ),
      FixtureLine(
        text: '# add each value',
        x: 84,
        y: startY - 56,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'for item in items:',
        x: 84,
        y: startY - 70,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'result += item',
        x: 108,
        y: startY - 84,
        fontSize: 10,
      ),
      FixtureLine(
        text: 'return result',
        x: 84,
        y: startY - 98,
        fontSize: 10,
      ),
    ];
    return lines;
  }

  return PdfFixture(
    title: 'Python Field Guide',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter One',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines([
            'Set total_count to 5 before calling compute_value(items) or run git status in the terminal.',
            'A well-known PDF guide at https://example.com/docs explains plain words, HTTP status and 12345 numbers.',
            'The camelCase name userName and os.path.join path appear inside this ordinary paragraph.',
            'This fixture paragraph keeps enough ordinary prose to exercise the reader layout safely.',
            'The following section introduces a deterministic Python code sample for extraction.',
          ], startY: 660),
          const FixtureLine(
            text: 'Section Alpha',
            x: 60,
            y: 540,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines([
            'Section Alpha contains prose above the code block and ordinary sentences below it.',
            'Use python script.py to run the sample after preparing the local environment.',
            'Another sentence stays plain prose without identifiers or operators in the way.',
          ], startY: 500),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Subsection A1',
            x: 60,
            y: 720,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines([
            'Subsection A1 begins with a calm explanation before the code example appears.',
            'The example defines a small function that totals every item in a list.',
          ], startY: 670),
          ...codeLines(600),
          ..._bodyLines([
            'After the code block the paragraph returns to ordinary narrative prose.',
            'The value result remains an identifier mentioned in plain text here.',
            'Deterministic extraction keeps every offset stable across repeated runs.',
          ], startY: 470),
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
          ..._bodyLines([
            'Chapter Two opens with several ordinary sentences that span the page.',
            'The reader can move forward from the final page of a section into this chapter.',
            'Navigation across chapter boundaries updates the footer and active contents entry.',
            'Keyboard, swipe and wheel navigation all follow the same deterministic path.',
            'The second chapter has multiple pages so boundary crossings can be tested.',
          ], startY: 660),
          const FixtureLine(
            text: 'Section Beta',
            x: 60,
            y: 540,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines([
            'Section Beta continues with clear prose and no code classification.',
            'A short sentence ends the first page of Chapter Two in a stable way.',
          ], startY: 500),
        ],
      ),
      FixturePage(
        lines: [
          ..._bodyLines([
            'The second page of Chapter Two continues the explanation with steady prose.',
            'These lines add enough text for pagination to produce multiple virtual pages.',
            'A well-known PDF layout keeps margins consistent across every generated page.',
            'Every sentence has punctuation and the next sentence begins with a capital letter.',
            'The final paragraph of this chapter ends cleanly before the next chapter starts.',
          ], startY: 700),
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
          ..._bodyLines([
            'Chapter Three is the last chapter in this multi-level outline fixture.',
            'It includes another section so next and previous navigation can cross both.',
            'Reaching the end of the whole book should be a clean no-op for next page.',
            'Returning to the start of the whole book should be a clean no-op as well.',
            'The fixture ends with ordinary prose and no hidden figures or tables.',
          ], startY: 660),
          const FixtureLine(
            text: 'Section Gamma',
            x: 60,
            y: 540,
            fontSize: 16,
            bold: true,
          ),
          ..._bodyLines([
            'Section Gamma closes the fixture with a final paragraph of calm prose.',
            'Every section has a distinct title so the active contents entry is unambiguous.',
          ], startY: 500),
        ],
      ),
    ],
    outline: const [
      FixtureOutline(
        title: 'Chapter One',
        pageNumber: 1,
        children: [
          FixtureOutline(
            title: 'Section Alpha',
            pageNumber: 1,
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
        pageNumber: 5,
        children: [FixtureOutline(title: 'Section Gamma', pageNumber: 5)],
      ),
    ],
  );
}

/// Two-page fixture where the same Python code block continues across the page
/// break (the previous page ends indented and the next begins indented).
PdfFixture crossPageCodeFixture() {
  return PdfFixture(
    title: 'Cross Page Code Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          ..._bodyLines([
            'This page introduces a Python function whose code continues on the next page.',
            'Ordinary prose appears above the code block so the block starts cleanly.',
            'The sample consists of multiple lines with deterministic indentation.',
            'This sentence ends the prose portion before the code lines begin below.',
          ], startY: 700),
          const FixtureLine(text: 'def compute(values):', x: 60, y: 560, fontSize: 10),
          const FixtureLine(text: 'total = 0', x: 84, y: 546, fontSize: 10),
          const FixtureLine(
            text: '# loop over every value',
            x: 84,
            y: 532,
            fontSize: 10,
          ),
          const FixtureLine(
            text: 'for value in values:',
            x: 84,
            y: 518,
            fontSize: 10,
          ),
          const FixtureLine(
            text: 'if value > 0:',
            x: 108,
            y: 130,
            fontSize: 10,
          ),
        ],
      ),
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'total += value',
            x: 132,
            y: 720,
            fontSize: 10,
          ),
          const FixtureLine(
            text: 'return total',
            x: 84,
            y: 706,
            fontSize: 10,
          ),
          ..._bodyLines([
            'After the continuing code block the page returns to ordinary narrative prose.',
            'This paragraph should remain a separate body block after the merged code block.',
            'The merged code block preserves every line break and its indentation.',
            'Offsets remain contiguous so highlights and narration continue to map cleanly.',
          ], startY: 650),
        ],
      ),
    ],
  );
}

/// Vector-drawn figure region (no embedded raster image) with a caption anchor.
PdfFixture vectorFigureFixture() {
  return PdfFixture(
    title: 'Vector Figure Fixture',
    author: 'Fixture Author',
    pages: [
      FixturePage(
        lines: [
          const FixtureLine(
            text: 'Chapter Vector',
            x: 60,
            y: 720,
            fontSize: 22,
            bold: true,
          ),
          ..._bodyLines([
            'This page draws a chart with vector rectangles instead of a raster image.',
            'A caption anchor sits beneath the graphical region and guides rendering.',
            'The layout leaves a significant empty region above the caption line.',
            'Extraction should clip and render that page region as an inline figure.',
            'Text below the caption resumes the chapter after the figure block ends.',
          ], startY: 680),
          const FixtureLine(
            text: 'Chart 1: Vector chart rendered from a clipped page region.',
            x: 140,
            y: 300,
          ),
          ..._bodyLines([
            'Following paragraph text continues below the vector figure caption.',
            'All of this text remains selectable in the reflowed chapter view.',
            'The vector region must not duplicate any page text in the output.',
            'Deterministic tests verify ordering, caption association and kinds.',
            'Enough words keep the fixture comfortably above import thresholds.',
          ], startY: 260),
        ],
        rects: const [
          FixtureRect(x: 120, y: 350, width: 360, height: 200, gray: 0.35),
          FixtureRect(x: 170, y: 400, width: 90, height: 100, gray: 0.65),
          FixtureRect(x: 300, y: 390, width: 110, height: 120, gray: 0.55),
        ],
      ),
    ],
  );
}
