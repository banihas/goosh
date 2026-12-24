import { describe, expect, it } from 'vitest';
import type { Paragraph, StoredChapter, TocEntry } from '../types';
import { buildStudyContext } from '../lib/study/context';
import {
  hasPriorStudyMaterial,
  listStudyTargets,
  studySectionRange,
  studySectionTargetKey,
} from '../lib/study/targets';

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind,
    text,
    sourcePage: 1,
  };
}

function chapter(
  id: string,
  title: string,
  orderIndex: number,
  paragraphs: Paragraph[],
): StoredChapter {
  return {
    id,
    documentId: 'b1',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function tocEntry(
  id: string,
  title: string,
  depth: number,
  orderIndex: number,
  chapterId: string,
  paragraphId: string,
): TocEntry {
  return {
    id,
    parentId: null,
    title,
    depth,
    orderIndex,
    targetChapterId: chapterId,
    targetParagraphId: paragraphId,
  };
}

function targetFixture() {
  const chapters = [
    chapter('c0', 'Preface', 0, [
      para('c0', 'c0p1', 'This preface explains how to read the book.'),
    ]),
    chapter('c1', 'Foundations', 1, [
      para('c1', 'c1p0', 'Foundations', 'heading'),
      para('c1', 'c1p1', 'Core foundations frame the main argument.'),
      para('c1', 'c1p2', 'Subsection A', 'heading'),
      para('c1', 'c1p3', 'Subsection A explains the first mechanism.'),
      para('c1', 'c1p4', 'Subsection B', 'heading'),
      para('c1', 'c1p5', 'Subsection B explains the second mechanism.'),
    ]),
    chapter('c2', 'Applications', 2, [
      para('c2', 'c2p0', 'Applications', 'heading'),
      para('c2', 'c2p1', 'Sorting', 'heading'),
      para('c2', 'c2p2', 'Sorting arranges records in a useful order.'),
      para('c2', 'c2p3', 'Searching', 'heading'),
      para('c2', 'c2p4', 'Searching finds a record in the arranged data.'),
    ]),
  ];
  const toc: TocEntry[] = [
    tocEntry('t0', 'Preface', 0, 0, 'c0', 'c0p1'),
    tocEntry('t1', 'Foundations', 0, 1, 'c1', 'c1p1'),
    tocEntry('t2', 'Subsection A', 1, 2, 'c1', 'c1p2'),
    tocEntry('t3', 'Subsection B', 1, 3, 'c1', 'c1p4'),
    tocEntry('t4', 'Applications', 0, 4, 'c2', 'c2p0'),
    tocEntry('t5', 'Sorting', 1, 5, 'c2', 'c2p1'),
    tocEntry('t6', 'Searching', 1, 6, 'c2', 'c2p3'),
  ];
  return { chapters, toc };
}

describe('study targets and section scopes', () => {
  it('lists studyable chapters and their TOC/heading sections without front matter', () => {
    const { chapters, toc } = targetFixture();
    const targets = listStudyTargets(chapters, toc);
    expect(targets.map((target) => target.key)).toEqual([
      'chapter:c1',
      'section:c1:c1p2',
      'section:c1:c1p4',
      'chapter:c2',
      'section:c2:c2p1',
      'section:c2:c2p3',
    ]);
    expect(targets.map((target) => target.title)).toEqual([
      'Foundations',
      'Subsection A',
      'Subsection B',
      'Applications',
      'Sorting',
      'Searching',
    ]);
    expect(targets.some((target) => target.chapterId === 'c0')).toBe(false);
    expect(
      targets.some((target) => target.title === 'Preface'),
    ).toBe(false);
  });

  it('limits a section target to that section through the next sibling', () => {
    const { chapters, toc } = targetFixture();
    const context = buildStudyContext({
      chapters,
      toc,
      targetChapterId: 'c1',
      targetParagraphId: 'c1p2',
      targetTitle: 'Subsection A',
      scope: 'chapter',
    });
    expect(context.targetParagraphId).toBe('c1p2');
    expect(context.targetTitle).toBe('Subsection A');
    expect(context.items.map((item) => item.sourceId)).toEqual([
      'c1p2',
      'c1p3',
    ]);
    expect(context.items.map((item) => item.text).join('\n')).not.toContain(
      'second mechanism',
    );
  });

  it('uses a TOC depth boundary so nested subsections stay in the section', () => {
    const chapterWithNesting = chapter('c1', 'Deep', 0, [
      para('c1', 'p0', 'Deep', 'heading'),
      para('c1', 'p1', 'Deep overview.'),
      para('c1', 'p2', 'Level one', 'heading'),
      para('c1', 'p3', 'Level one text.'),
      para('c1', 'p4', 'Level two', 'heading'),
      para('c1', 'p5', 'Level two text.'),
      para('c1', 'p6', 'Sibling one', 'heading'),
      para('c1', 'p7', 'Sibling one text.'),
    ]);
    const toc: TocEntry[] = [
      tocEntry('t0', 'Deep', 0, 0, 'c1', 'p1'),
      tocEntry('t1', 'Level one', 1, 1, 'c1', 'p2'),
      tocEntry('t2', 'Level two', 2, 2, 'c1', 'p4'),
      tocEntry('t3', 'Sibling one', 1, 3, 'c1', 'p6'),
    ];
    const range = studySectionRange(chapterWithNesting, 'p2', toc);
    expect(range).toEqual({ startIndex: 2, endIndex: 6 });
    const context = buildStudyContext({
      chapters: [chapterWithNesting],
      toc,
      targetChapterId: 'c1',
      targetParagraphId: 'p2',
      scope: 'chapter',
    });
    expect(context.items.map((item) => item.sourceId)).toEqual([
      'p2',
      'p3',
      'p4',
      'p5',
    ]);
  });

  it('includes everything through the chosen target for up-to-here scopes', () => {
    const { chapters, toc } = targetFixture();
    const sectionUpTo = buildStudyContext({
      chapters,
      toc,
      targetChapterId: 'c2',
      targetParagraphId: 'c2p1',
      targetTitle: 'Sorting',
      scope: 'upToChapter',
    });
    expect(sectionUpTo.items.map((item) => item.sourceId)).toEqual([
      'c1p0',
      'c1p1',
      'c1p2',
      'c1p3',
      'c1p4',
      'c1p5',
      'c2p0',
      'c2p1',
      'c2p2',
    ]);
    expect(sectionUpTo.items.map((item) => item.text).join('\n')).not.toContain(
      'Searching',
    );

    const chapterUpTo = buildStudyContext({
      chapters,
      toc,
      targetChapterId: 'c1',
      scope: 'upToChapter',
    });
    expect(chapterUpTo.items.map((item) => item.sourceId)).toContain('c1p5');
    expect(chapterUpTo.items.map((item) => item.sourceId)).not.toContain(
      'c2p2',
    );

    const targets = listStudyTargets(chapters, toc);
    const firstSection = targets.find(
      (target) => target.key === studySectionTargetKey('c1', 'c1p2'),
    );
    expect(firstSection).toBeDefined();
    expect(
      firstSection ? hasPriorStudyMaterial(chapters, firstSection, toc) : false,
    ).toBe(true);
  });
});
