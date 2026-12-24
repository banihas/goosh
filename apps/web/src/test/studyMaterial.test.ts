import { describe, expect, it } from 'vitest';
import type { Paragraph, StoredChapter } from '../types';
import {
  isStudyableChapter,
  isStudyableParagraph,
} from '../lib/study/material';
import { buildStudyContext } from '../lib/study/context';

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

describe('study material eligibility', () => {
  it('excludes front matter, back matter, and non-instructional placeholders', () => {
    const excluded: Array<[string, Paragraph[]]> = [
      ['Front matter', [para('c', 'p1', 'Title and publication details.')]],
      ['Cover', [para('c', 'p1', 'The Document Title by Ada Reader.')]],
      ['Title Page', [para('c', 'p1', 'The Document Title.')]],
      ['Copyright', [para('c', 'p1', 'ISBN 978-1-23456-789-0. All rights reserved.')]],
      ['Copyright © 2026 Example Press', [para('c', 'p1', 'All rights reserved.')]],
      ['Table of Contents', [para('c', 'p1', 'Chapter 1 ..... 1\nChapter 2 ..... 15')]],
      ['Contents', [para('c', 'p1', '1. Introduction .... 1\n2. Methods .... 9')]],
      ['Dedication', [para('c', 'p1', 'For everyone who reads.')]],
      ['Acknowledgments', [para('c', 'p1', 'Thanks to the reviewers.')]],
      ['Preface', [para('c', 'p1', 'This book explains the subject.')]],
      ['Preface to the Second Edition', [para('c', 'p1', 'This edition updates the first.')]],
      ['Foreword', [para('c', 'p1', 'A note introducing the book.')]],
      ['About the Author', [para('c', 'p1', 'Ada Reader writes about systems.')]],
      ['Index', [para('c', 'p1', 'Recursion, 12; Trees, 44')]],
      ['Bibliography', [para('c', 'p1', 'Smith, J. (2020). A Document. Press.')]],
      ['References', [para('c', 'p1', 'Smith, J. (2020). A Document. Press.')]],
      ['Colophon', [para('c', 'p1', 'Set in Literata and printed in Canada.')]],
      ['Blank Page', [para('c', 'p1', '')]],
      ['1.1 Preface', [para('c', 'p1', 'This preface explains the book.')]],
    ];
    for (const [title, paragraphs] of excluded) {
      expect(
        isStudyableChapter(chapter('c', title, 0, paragraphs)),
        `${title} should not be studyable`,
      ).toBe(false);
    }

    expect(
      isStudyableChapter(
        chapter('c', 'Image Only', 0, [para('c', 'p1', '[Image]')]),
      ),
    ).toBe(false);
    expect(
      isStudyableChapter(
        chapter('c', 'Blank Page', 0, [
          para('c', 'p1', 'Page 1', 'pagePlaceholder'),
        ]),
      ),
    ).toBe(false);
    expect(
      isStudyableChapter(
        chapter('c', 'Chapter 1', 0, [para('c', 'p1', 'Chapter 1', 'heading')]),
      ),
    ).toBe(false);
    expect(
      isStudyableChapter(
        chapter('c', 'Opening Matter', 0, [
          para('c', 'p1', 'Chapter 1 ...... 1\nChapter 2 ...... 20\nChapter 3 ...... 40'),
        ]),
      ),
    ).toBe(false);
  });

  it('keeps genuine instructional chapters, introductions, summaries, and appendices studyable', () => {
    const included = [
      ['Introduction', 'This introduction frames the core ideas.'],
      ['Chapter 1: Introduction', 'This chapter introduces the main argument.'],
      ['1. Introduction', 'The introduction lays out the problem.'],
      ['Chapter 2: Getting Started', 'The chapter walks through the first steps.'],
      ['Summary', 'The chapter reviewed the key ideas and their implications.'],
      ['Chapter 8: Summary', 'A concise recap of the argument.'],
      ['Appendix A: Statistical Tables', 'The appendix tabulates the results.'],
      ['Epilogue', 'The author reflects on the argument.'],
      ['Glossary', 'Terms and definitions used throughout the book.'],
    ] as const;
    for (const [title, text] of included) {
      expect(
        isStudyableChapter(chapter('c', title, 0, [para('c', 'p1', text)])),
        `${title} should be studyable`,
      ).toBe(true);
    }
  });

  it('skips front-matter paragraphs and sections inside studyable chapters', () => {
    const ch = chapter('c', 'Chapter 1: Getting Started', 0, [
      para('c', 'p1', '© 2026 Example Press. ISBN 978-1-23456-789-0. All rights reserved.'),
      para('c', 'p2', 'The first substantive idea explains the topic.', 'heading'),
      para('c', 'p3', 'A clear body paragraph that teaches the idea.'),
      para('c', 'p4', 'Contents', 'heading'),
      para('c', 'p5', 'Section one .... 1\nSection two .... 5'),
      para('c', 'p6', 'The second substantive idea builds on the first.'),
    ]);
    expect(isStudyableParagraph(para('c', 'x', 'ISBN 978-1-23456-789-0. All rights reserved.'))).toBe(false);
    expect(isStudyableParagraph(para('c', 'x', 'Chapter 1 .... 1\nChapter 2 .... 2'))).toBe(false);
    expect(isStudyableParagraph(ch.paragraphs[2])).toBe(true);

    const context = buildStudyContext({
      chapters: [ch],
      targetChapterId: 'c',
      scope: 'chapter',
    });
    expect(context.items.map((item) => item.sourceId)).toEqual(['p2', 'p3', 'p6']);
    expect(context.items.map((item) => item.text).join('\n')).not.toContain('ISBN');
    expect(context.items.map((item) => item.text).join('\n')).not.toContain('....');
  });

  it('refuses non-studyable targets and strips front matter from Everything up to here', () => {
    const chapters = [
      chapter('c0', 'Preface', 0, [para('c0', 'c0p1', 'Front matter framing.')]),
      chapter('c1', 'Copyright', 1, [para('c1', 'c1p1', '© 2026 Example Press.')]),
      chapter('c2', 'Table of Contents', 2, [
        para('c2', 'c2p1', 'Chapter 1 .... 1\nChapter 2 .... 10'),
      ]),
      chapter('c3', 'Chapter 1: Foundations', 3, [
        para('c3', 'c3p1', 'Foundations teach the central idea.'),
        para('c3', 'c3p2', 'A second paragraph extends the idea.'),
      ]),
      chapter('c4', 'Chapter 2: Applications', 4, [
        para('c4', 'c4p1', 'Applications show how to use the idea.'),
      ]),
    ];
    expect(() =>
      buildStudyContext({
        chapters,
        targetChapterId: 'c0',
        scope: 'chapter',
      }),
    ).toThrow(/not studyable/i);

    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c4',
      scope: 'upToChapter',
    });
    expect(context.chapters.map((item) => item.title)).toEqual([
      'Chapter 1: Foundations',
      'Chapter 2: Applications',
    ]);
    expect(context.includedChapterIds).toEqual(['c3', 'c4']);
    expect(context.omittedChapterIds).toEqual([]);
    expect(context.items.map((item) => item.sourceId)).toEqual([
      'c3p1',
      'c3p2',
      'c4p1',
    ]);
    const formatted = JSON.stringify(context.items);
    expect(formatted).not.toContain('Front matter');
    expect(formatted).not.toContain('Preface');
    expect(formatted).not.toContain('©');
  });
});
