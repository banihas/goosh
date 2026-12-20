import 'package:pagevoice/features/extraction/extraction_types.dart';

import 'test_harness.dart';

/// Three chapters with nested subsections whose TOC targets are distinct
/// paragraphs, useful for active-subsection, footer and cross-chapter tests.
ExtractionResult multiSectionBook({int linesPerParagraph = 5}) {
  final chapters = <ExtractedChapter>[
    const ExtractedChapter(
      id: 'c0001',
      title: 'Chapter One',
      orderIndex: 0,
      startPage: 1,
    ),
    const ExtractedChapter(
      id: 'c0002',
      title: 'Chapter Two',
      orderIndex: 1,
      startPage: 2,
    ),
    const ExtractedChapter(
      id: 'c0003',
      title: 'Chapter Three',
      orderIndex: 2,
      startPage: 3,
    ),
  ];
  final paragraphs = <ExtractedParagraph>[];
  final toc = <ExtractedTocEntry>[];
  var paragraphOrder = 0;
  var tocOrder = 0;

  String addParagraph(
    String chapterId,
    ParagraphKind kind,
    String text,
    int sourcePage,
  ) {
    final id = 'p${(paragraphOrder + 1).toString().padLeft(6, '0')}';
    paragraphs.add(
      ExtractedParagraph(
        id: id,
        chapterId: chapterId,
        orderIndex: paragraphOrder,
        kind: kind,
        text: text,
        sourcePage: sourcePage,
      ),
    );
    paragraphOrder++;
    return id;
  }

  void addToc(
    String id,
    String title, {
    required String chapterId,
    required String paragraphId,
    int depth = 0,
    String? parentId,
  }) {
    toc.add(
      ExtractedTocEntry(
        id: id,
        parentId: parentId,
        title: title,
        depth: depth,
        orderIndex: tocOrder,
        targetChapterId: chapterId,
        targetParagraphId: paragraphId,
      ),
    );
    tocOrder++;
  }

  // Chapter One
  final ch1Heading = addParagraph(
    'c0001',
    ParagraphKind.heading,
    'Chapter One',
    1,
  );
  addToc('t0001', 'Chapter One', chapterId: 'c0001', paragraphId: ch1Heading);
  addParagraph(
    'c0001',
    ParagraphKind.body,
    longParagraph('Alpha0', lines: linesPerParagraph),
    1,
  );
  final alphaHeading = addParagraph(
    'c0001',
    ParagraphKind.heading,
    'Section Alpha',
    1,
  );
  addToc(
    't0002',
    'Section Alpha',
    chapterId: 'c0001',
    paragraphId: alphaHeading,
    depth: 1,
    parentId: 't0001',
  );
  addParagraph(
    'c0001',
    ParagraphKind.body,
    longParagraph('Alpha1', lines: linesPerParagraph),
    1,
  );
  final a1Heading = addParagraph(
    'c0001',
    ParagraphKind.heading,
    'Subsection A1',
    1,
  );
  addToc(
    't0003',
    'Subsection A1',
    chapterId: 'c0001',
    paragraphId: a1Heading,
    depth: 2,
    parentId: 't0002',
  );
  addParagraph(
    'c0001',
    ParagraphKind.body,
    longParagraph('Alpha2', lines: linesPerParagraph),
    1,
  );
  final betaHeading = addParagraph(
    'c0001',
    ParagraphKind.heading,
    'Section Beta',
    1,
  );
  addToc(
    't0004',
    'Section Beta',
    chapterId: 'c0001',
    paragraphId: betaHeading,
    depth: 1,
    parentId: 't0001',
  );
  addParagraph(
    'c0001',
    ParagraphKind.body,
    longParagraph('Alpha3', lines: linesPerParagraph),
    1,
  );

  // Chapter Two
  final ch2Heading = addParagraph(
    'c0002',
    ParagraphKind.heading,
    'Chapter Two',
    2,
  );
  addToc('t0005', 'Chapter Two', chapterId: 'c0002', paragraphId: ch2Heading);
  addParagraph(
    'c0002',
    ParagraphKind.body,
    longParagraph('Bravo0', lines: linesPerParagraph),
    2,
  );
  final gammaHeading = addParagraph(
    'c0002',
    ParagraphKind.heading,
    'Section Gamma',
    2,
  );
  addToc(
    't0006',
    'Section Gamma',
    chapterId: 'c0002',
    paragraphId: gammaHeading,
    depth: 1,
    parentId: 't0005',
  );
  addParagraph(
    'c0002',
    ParagraphKind.body,
    longParagraph('Bravo1', lines: linesPerParagraph),
    2,
  );

  // Chapter Three
  final ch3Heading = addParagraph(
    'c0003',
    ParagraphKind.heading,
    'Chapter Three',
    3,
  );
  addToc('t0007', 'Chapter Three', chapterId: 'c0003', paragraphId: ch3Heading);
  addParagraph(
    'c0003',
    ParagraphKind.body,
    longParagraph('Charlie0', lines: linesPerParagraph),
    3,
  );
  final deltaHeading = addParagraph(
    'c0003',
    ParagraphKind.heading,
    'Section Delta',
    3,
  );
  addToc(
    't0008',
    'Section Delta',
    chapterId: 'c0003',
    paragraphId: deltaHeading,
    depth: 1,
    parentId: 't0007',
  );
  addParagraph(
    'c0003',
    ParagraphKind.body,
    longParagraph('Charlie1', lines: linesPerParagraph),
    3,
  );

  return ExtractionResult(
    title: 'Multi Section Book',
    author: 'Test Author',
    pageCount: 3,
    chapters: chapters,
    paragraphs: paragraphs,
    tocEntries: toc,
    coverJpeg: null,
  );
}
