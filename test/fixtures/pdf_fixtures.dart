import 'dart:convert';
import 'dart:io' show ZLibEncoder;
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
    this.rgbPixels,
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

  /// Optional raw RGB24 pixel data (row-major, 3 bytes per pixel). When set,
  /// the fixture embeds this exact image (Flate-compressed) instead of the
  /// deterministic pattern.
  final List<int>? rgbPixels;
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
    } else if (rune >= 0xA0 && rune <= 0xFF) {
      // WinAnsiEncoding matches Latin-1 in this range (for example superscripts).
      buffer.write('\\${rune.toRadixString(8).padLeft(3, '0')}');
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
      final List<int> pixels;
      final String filter;
      if (image.rgbPixels != null) {
        pixels = ZLibEncoder().convert(image.rgbPixels!);
        filter = ' /Filter /FlateDecode';
      } else {
        final raw = <int>[];
        for (var y = 0; y < height; y++) {
          for (var x = 0; x < width; x++) {
            final r =
                ((x * 255) ~/ math.max(1, width - 1) + image.channel * 40) % 256;
            final g =
                ((y * 255) ~/ math.max(1, height - 1) + image.channel * 90) % 256;
            final b = (64 + ((x + y) * 7 + image.channel * 60) % 180) % 256;
            raw
              ..add(r)
              ..add(g)
              ..add(b);
          }
        }
        pixels = raw;
        filter = '';
      }
      final header = latin1.encode(
        '<< /Type /XObject /Subtype /Image /Width $width /Height $height '
        '/ColorSpace /DeviceRGB /BitsPerComponent 8$filter '
        '/Length ${pixels.length} >>\nstream\n',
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

/// Authored, bundled sample PDF used for first-run onboarding and manual
/// testing. It includes metadata, a nested outline, running headers/footers,
/// rich prose, code, a table/formula, links/brackets/superscripts, and an
/// embedded figure with a caption.
PdfFixture samplePdfFixture() {
  const header = 'The Goosh Field Guide';
  const sampleSentences = [
    'The harbor opens at dawn while small boats drift toward the outer pier.',
    'A quiet reader can follow each paragraph without losing the main thread.',
    'Goosh reflows the document into calm pages that fit the screen.',
    'Reading positions and highlights stay anchored to the original text.',
    'The narration controls can follow along with the sentence being spoken.',
    'You can pause at any point and return to the same place later.',
    'Try selecting a sentence to choose where listening should begin.',
    'The sample is small enough to import quickly but rich enough to explore.',
    'Every chapter contains clear headings so the table of contents stays useful.',
    'When you reach the final page, the reading progress reflects the whole book.',
  ];

  List<FixtureLine> prose({
    required List<String> lines,
    double startY = 700,
    double step = 18,
    double x = 60,
    double fontSize = 11,
  }) {
    return [
      for (var i = 0; i < lines.length; i++)
        FixtureLine(
          text: lines[i],
          x: x,
          y: startY - i * step,
          fontSize: fontSize,
        ),
    ];
  }

  FixturePage runningPage(
    int number,
    List<FixtureLine> body, {
    List<FixtureImage> images = const [],
  }) {
    return FixturePage(
      lines: [
        const FixtureLine(
          text: header,
          x: 60,
          y: 760,
          fontSize: 10,
        ),
        FixtureLine(
          text: 'Page $number',
          x: 280,
          y: 30,
          fontSize: 10,
        ),
        ...body,
      ],
      images: images,
    );
  }

  final introProse = <String>[
    'This sample PDF is bundled with Goosh so new readers can test the app.',
    'It is a short field guide about reading, highlighting, and listening.',
    ...sampleSentences,
    'The document uses ordinary prose, a nested outline, and a few examples.',
    'Use the contents panel to jump between chapters and subsections.',
    'Use the appearance controls to change type size, spacing, and theme.',
    'Use the text selection menu to highlight a passage or set a listening start.',
    'Use the page navigation buttons or swipe between pages at any time.',
    'Open the original page view whenever you want to compare the PDF layout.',
    'The next chapters introduce code, tables, formulas, and an embedded figure.',
    'A short closing chapter explains how Goosh remembers where you stopped.',
  ];

  final chapterOneProse = <String>[
    ...sampleSentences,
    'The first chapter is deliberately long enough to span more than one page.',
    'On a narrow screen the text reflows into several virtual pages.',
    'On a wide screen two pages may sit side by side like an open book.',
    'Changing the type size repaginates the chapter while keeping your position.',
    'The footer shows the chapter, the current subsection, and your progress.',
    'The header keeps the book title close while you move between chapters.',
    'Each subsection starts with a clear heading and a fresh paragraph of prose.',
  ];

  const codeBlock = [
    ('def reading_minutes(pages, pace=1.0):', 60.0),
    ('total = 0', 84.0),
    ('for page in pages:', 84.0),
    ('total += page', 108.0),
    ('return total / pace', 84.0),
  ];

  final pages = <FixturePage>[
    runningPage(1, [
      const FixtureLine(
        text: 'The Goosh Field Guide',
        x: 60,
        y: 700,
        fontSize: 24,
        bold: true,
      ),
      const FixtureLine(
        text: 'A Sample PDF for Reading and Listening',
        x: 60,
        y: 670,
        fontSize: 14,
      ),
      const FixtureLine(
        text: 'Goosh Sample Author',
        x: 60,
        y: 644,
        fontSize: 12,
      ),
      const FixtureLine(
        text: 'Introduction',
        x: 60,
        y: 594,
        fontSize: 16,
        bold: true,
      ),
      ...prose(lines: introProse, startY: 556),
    ]),
    runningPage(2, [
      const FixtureLine(
        text: 'Chapter 1: Reading on a Screen',
        x: 60,
        y: 714,
        fontSize: 22,
        bold: true,
      ),
      ...prose(lines: chapterOneProse.sublist(0, 9), startY: 672),
      const FixtureLine(
        text: 'Finding Your Place',
        x: 60,
        y: 468,
        fontSize: 16,
        bold: true,
      ),
      ...prose(lines: chapterOneProse.sublist(9), startY: 430),
    ]),
    runningPage(3, [
      const FixtureLine(
        text: 'Code, Brackets, and Links',
        x: 60,
        y: 714,
        fontSize: 16,
        bold: true,
      ),
      ...prose(
        lines: const [
          'Call prepare_notes() before you run python sample.py in a terminal.',
          'See the project page at https://example.com/pagevoice (open in a tab).',
          'Square brackets [1] and curly braces {key} mark short examples.',
          'Energy and mass satisfy E = mc², and three squared is 3² = 9.',
          'The helper returns a list of tuples such as [(page, minutes)].',
          'These sentences mix ordinary words with inline code and symbols.',
        ],
        startY: 674,
      ),
      const FixtureLine(
        text: 'The example below estimates listening time for a list of pages.',
        x: 60,
        y: 554,
        fontSize: 11,
      ),
      for (var i = 0; i < codeBlock.length; i++)
        FixtureLine(
          text: codeBlock[i].$1,
          x: codeBlock[i].$2,
          y: 530 - i * 14,
          fontSize: 10,
        ),
      ...prose(
        lines: const [
          'After the code block the guide returns to ordinary narrative prose.',
          r'Run the shell command by typing "$ python sample.py --pages 12" in a terminal.',
          'The result is a decimal number of minutes rounded for display.',
          'Code blocks use indentation that extraction can recognize as a unit.',
          'Inline code appears between prose words without disturbing reading order.',
          'Every example sentence remains selectable just like the rest of the page.',
          'A reader can highlight a snippet or set it as the listening start.',
          'This paragraph continues for a few more lines to exercise pagination.',
          'The following chapter moves on to tables, formulas, and figures.',
        ],
        startY: 440,
      ),
    ]),
    runningPage(4, [
      const FixtureLine(
        text: 'Chapter 2: Tables, Formulas, and Figures',
        x: 60,
        y: 714,
        fontSize: 22,
        bold: true,
      ),
      ...prose(lines: chapterOneProse.sublist(2, 10), startY: 672),
      const FixtureLine(
        text: 'Reading a Table',
        x: 60,
        y: 508,
        fontSize: 16,
        bold: true,
      ),
      ...prose(
        lines: const [
          'A simple table summarizes how long each chapter takes to read aloud.',
          'The columns list the chapter, the number of pages, and the minutes.',
        ],
        startY: 470,
      ),
      ...prose(
        lines: const [
          'Table 1. Chapter pacing measurements from a sample read-through.',
          'Chapter            Pages     Minutes     Words per minute',
          'One                  12         6                   210',
          'Two                  10         5                   205',
          'Three                 8         4                   215',
        ],
        startY: 424,
        step: 17,
        fontSize: 10,
      ),
      ...prose(
        lines: const [
          'Formula 1. Average pace = total minutes / total pages.',
          'For the table above the average pace is 5.0 minutes per chapter.',
          'Inline symbols such as x² + y² = z² can be read aloud or copied.',
          'The caption lines above remain ordinary selectable paragraphs.',
          'Text extraction keeps rows in reading order from top to bottom.',
          'After the table the chapter continues with one final figure page.',
          'A careful reader can highlight the formula or table caption directly.',
          'The next page shows an embedded image and its descriptive caption.',
          'Keep going to see how the figure is numbered inside the chapter.',
          'Each block of prose contains complete sentences for narration.',
          'Spacing between blocks stays comfortable on narrow phone screens.',
        ],
        startY: 330,
      ),
    ]),
    runningPage(5, [
      const FixtureLine(
        text: 'Figures and Captions',
        x: 60,
        y: 714,
        fontSize: 16,
        bold: true,
      ),
      ...prose(lines: chapterOneProse.sublist(4, 9), startY: 674),
      const FixtureLine(
        text: 'Figure 1. A generated gradient image used to test captions.',
        x: 150,
        y: 356,
        fontSize: 11,
      ),
      ...prose(
        lines: const [
          'The embedded figure above sits between two paragraphs of prose.',
          'In the reflowed reading view it appears just before its caption.',
          'The original page view still shows the image in its exact PDF position.',
          'Resize the window and the figure keeps its proportions without covering text.',
          'Captions remain selectable and participate in narration just like paragraphs.',
          'When a figure is taller than the page its height is capped gracefully.',
          'Text below the caption continues the chapter in a steady reading order.',
          'A reader can turn pages across this figure without losing their place.',
          'The figure is generated deterministically so tests remain repeatable.',
          'Colors vary across a simple gradient to make the image easy to recognize.',
          'The caption text is written by hand so extraction checks stay meaningful.',
          'Our field guide ends this chapter with a final paragraph of prose.',
          'The next chapter explains how narration follows your reading position.',
        ],
        startY: 316,
      ),
    ], images: const [
      FixtureImage(
        x: 150,
        y: 390,
        width: 312,
        height: 190,
        pixelWidth: 156,
        pixelHeight: 95,
        channel: 1,
      ),
    ]),
    runningPage(6, [
      const FixtureLine(
        text: 'Chapter 3: Listening to Your Book',
        x: 60,
        y: 714,
        fontSize: 22,
        bold: true,
      ),
      ...prose(lines: chapterOneProse.sublist(0, 10), startY: 672),
      const FixtureLine(
        text: 'Speech That Fits Your Device',
        x: 60,
        y: 472,
        fontSize: 16,
        bold: true,
      ),
      ...prose(
        lines: const [
          'Choose device speech in Settings to listen without an API key.',
          'In Chrome the browser provides its built-in SpeechSynthesis voices.',
          'On Android the system TextToSpeech engine reads the passage aloud.',
          'AI providers remain available when you want studio-quality voices.',
          'Press Play and narration begins at your current reading position.',
          'The active sentence is highlighted while speech moves down the page.',
          'Pause at any time and resume from the same sentence boundary.',
          'The mini-player stays visible while you move around the app.',
        ],
        startY: 434,
      ),
    ]),
    runningPage(7, [
      const FixtureLine(
        text: 'Where You Left Off',
        x: 60,
        y: 714,
        fontSize: 16,
        bold: true,
      ),
      ...prose(
        lines: const [
          ...sampleSentences,
          'Goosh remembers your reading position when you leave the book.',
          'The saved position is a bookmark at the sentence where listening starts.',
          'When you reopen the book it returns to the page containing that sentence.',
          'A visible marker shows the starting sentence before playback begins.',
          'Select another sentence or paragraph to move the listening start.',
          'Listen from here updates the bookmark and starts speaking immediately.',
          'Set listening start moves the bookmark without starting playback yet.',
          'Start from paragraph begins at the first sentence of the chosen paragraph.',
          'During narration the saved position follows each sentence being spoken.',
          'If you pause and return later, playback resumes at the last sentence.',
          'Deleting the sample does not bring it back on every launch.',
          'You can load the sample again from the Open sample PDF action.',
          'This closing page gives the book enough length to paginate comfortably.',
          'Thank you for reading and listening to the Goosh field guide.',
        ],
        startY: 672,
      ),
    ]),
  ];

  return PdfFixture(
    title: 'The Goosh Field Guide',
    author: 'Goosh Sample Author',
    pages: pages,
    outline: const [
      FixtureOutline(title: 'Introduction', pageNumber: 1),
      FixtureOutline(
        title: 'Chapter 1: Reading on a Screen',
        pageNumber: 2,
        children: [
          FixtureOutline(title: 'Finding Your Place', pageNumber: 2),
          FixtureOutline(title: 'Code, Brackets, and Links', pageNumber: 3),
        ],
      ),
      FixtureOutline(
        title: 'Chapter 2: Tables, Formulas, and Figures',
        pageNumber: 4,
        children: [
          FixtureOutline(title: 'Reading a Table', pageNumber: 4),
          FixtureOutline(title: 'Figures and Captions', pageNumber: 5),
        ],
      ),
      FixtureOutline(
        title: 'Chapter 3: Listening to Your Book',
        pageNumber: 6,
        children: [
          FixtureOutline(title: 'Speech That Fits Your Device', pageNumber: 6),
          FixtureOutline(title: 'Where You Left Off', pageNumber: 7),
        ],
      ),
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
