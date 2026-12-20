import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/reader/toc_active.dart';

TocEntry _entry(
  String id,
  String title, {
  required String chapterId,
  required String paragraphId,
  int depth = 0,
  int orderIndex = 0,
  String? parentId,
}) {
  return TocEntry(
    bookId: 'book',
    id: id,
    parentId: parentId,
    title: title,
    depth: depth,
    orderIndex: orderIndex,
    targetChapterId: chapterId,
    targetParagraphId: paragraphId,
  );
}

void main() {
  const paragraphOrder = <String, int>{
    'p0': 0, // Chapter One heading
    'p1': 1,
    'p2': 2, // Section A heading
    'p3': 3,
    'p4': 4, // Subsection A1 heading
    'p5': 5,
    'p6': 6, // Section B heading
    'p7': 7, // Chapter Two heading
    'p8': 8,
    'p9': 9, // Section C heading
    'p10': 10,
  };
  const paragraphChapter = <String, String>{
    'p0': 'c1',
    'p1': 'c1',
    'p2': 'c1',
    'p3': 'c1',
    'p4': 'c1',
    'p5': 'c1',
    'p6': 'c1',
    'p7': 'c2',
    'p8': 'c2',
    'p9': 'c2',
    'p10': 'c2',
  };

  final nestedToc = [
    _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
    _entry(
      't2',
      'Section A',
      chapterId: 'c1',
      paragraphId: 'p2',
      depth: 1,
      orderIndex: 1,
      parentId: 't1',
    ),
    _entry(
      't3',
      'Subsection A1',
      chapterId: 'c1',
      paragraphId: 'p4',
      depth: 2,
      orderIndex: 2,
      parentId: 't2',
    ),
    _entry(
      't4',
      'Section B',
      chapterId: 'c1',
      paragraphId: 'p6',
      depth: 1,
      orderIndex: 3,
      parentId: 't1',
    ),
    _entry('t5', 'Chapter Two', chapterId: 'c2', paragraphId: 'p7', orderIndex: 4),
    _entry(
      't6',
      'Section C',
      chapterId: 'c2',
      paragraphId: 'p9',
      depth: 1,
      orderIndex: 5,
      parentId: 't5',
    ),
  ];

  String? resolve(String? anchor, {String? chapterId = 'c1', List<TocEntry>? toc}) {
    return resolveActiveTocEntryId(
      tocEntries: toc ?? nestedToc,
      currentChapterId: chapterId,
      paragraphOrderById: paragraphOrder,
      paragraphChapterById: paragraphChapter,
      anchorParagraphId: anchor,
    );
  }

  test('resolves the single deepest entry at or before the anchor', () {
    expect(resolve('p0'), 't1'); // chapter start
    expect(resolve('p1'), 't1'); // before first subsection
    expect(resolve('p2'), 't2'); // section heading
    expect(resolve('p3'), 't2'); // inside section
    expect(resolve('p4'), 't3'); // subsection heading
    expect(resolve('p5'), 't3'); // inside subsection
    expect(resolve('p6'), 't4'); // next sibling section
    expect(resolve('p7', chapterId: 'c2'), 't5');
    expect(resolve('p8', chapterId: 'c2'), 't5');
    expect(resolve('p9', chapterId: 'c2'), 't6');
    expect(resolve('p10', chapterId: 'c2'), 't6');
  });

  test('handles shared target paragraphs by choosing the deepest entry', () {
    final shared = [
      _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
      _entry(
        't2',
        'Section A',
        chapterId: 'c1',
        paragraphId: 'p2',
        depth: 1,
        orderIndex: 1,
        parentId: 't1',
      ),
      _entry(
        't3',
        'Subsection A0',
        chapterId: 'c1',
        paragraphId: 'p2',
        depth: 2,
        orderIndex: 2,
        parentId: 't2',
      ),
      _entry(
        't4',
        'Section B',
        chapterId: 'c1',
        paragraphId: 'p3',
        depth: 1,
        orderIndex: 3,
        parentId: 't1',
      ),
    ];
    // Chapters/sections sharing p2: deepest subsection wins.
    expect(resolve('p2', toc: shared), 't3');
    // Later entries at the same target win when depth ties.
    final siblingTie = [
      _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
      _entry(
        't2',
        'Section A',
        chapterId: 'c1',
        paragraphId: 'p2',
        depth: 1,
        orderIndex: 1,
        parentId: 't1',
      ),
      _entry(
        't3',
        'Section A2',
        chapterId: 'c1',
        paragraphId: 'p2',
        depth: 1,
        orderIndex: 2,
        parentId: 't1',
      ),
    ];
    expect(resolve('p3', toc: siblingTie), 't3');
  });

  test('handles page-only Document entries', () {
    final pageEntries = [
      _entry('t1', 'Page 1', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
      _entry('t2', 'Page 2', chapterId: 'c1', paragraphId: 'p2', orderIndex: 1),
      _entry('t3', 'Page 3', chapterId: 'c1', paragraphId: 'p4', orderIndex: 2),
    ];
    expect(resolve('p0', toc: pageEntries), 't1');
    expect(resolve('p1', toc: pageEntries), 't1');
    expect(resolve('p2', toc: pageEntries), 't2');
    expect(resolve('p3', toc: pageEntries), 't2');
    expect(resolve('p4', toc: pageEntries), 't3');
    expect(resolve('p10', toc: pageEntries), 't3');
  });

  test('handles missing targets and chapters without subsections', () {
    final chapterOnly = [
      _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
    ];
    expect(resolve('p5', toc: chapterOnly), 't1');

    final withMissing = [
      _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
      _entry(
        't2',
        'Missing Section',
        chapterId: 'c1',
        paragraphId: 'missing',
        depth: 1,
        orderIndex: 1,
        parentId: 't1',
      ),
      _entry(
        't3',
        'Section A',
        chapterId: 'c1',
        paragraphId: 'p2',
        depth: 1,
        orderIndex: 2,
        parentId: 't1',
      ),
    ];
    expect(resolve('p3', toc: withMissing), 't3');

    final allMissing = [
      _entry(
        't2',
        'Missing Section',
        chapterId: 'c1',
        paragraphId: 'missing',
        depth: 1,
        orderIndex: 1,
      ),
    ];
    expect(resolve('p1', toc: allMissing), 't2');
    expect(resolve('p1', toc: const []), isNull);
  });

  test('returns null for chapters without entries and ignores other chapters', () {
    expect(resolve('p1', chapterId: 'c3'), isNull);
    // Entry targeting a paragraph that actually lives in c2 is filtered out
    // of c1's resolution.
    final mismatched = [
      _entry('t1', 'Chapter One', chapterId: 'c1', paragraphId: 'p0', orderIndex: 0),
      _entry(
        't2',
        'Wrong Chapter Section',
        chapterId: 'c1',
        paragraphId: 'p8',
        depth: 1,
        orderIndex: 1,
        parentId: 't1',
      ),
    ];
    expect(resolve('p5', toc: mismatched), 't1');
  });
}
