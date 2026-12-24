import { describe, expect, it } from 'vitest';
import type { Paragraph, StoredChapter } from '../types';
import { buildStudyContext, formatStudyContextForPrompt } from '../lib/study/context';
import { chunkStudyContext } from '../lib/study/chunks';
import { extractChapterObjectives } from '../lib/study/objectives';
import { buildStudyGenerationMessages } from '../lib/study/generation';
import { BROWSER_STUDY_CODING_LANGUAGES } from '../lib/study/coding/languages';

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

function objectiveChapter(): StoredChapter {
  return chapter('c1', 'Chapter 1: Arguments', 0, [
    para('c1', 'p1', 'Learning Objectives', 'heading'),
    para(
      'c1',
      'p2',
      '• Identify the structure of a logical argument.\n• Evaluate evidence for a claim.\n• Apply the distinction between validity and truth.',
      'listItem',
    ),
    para('c1', 'p3', 'Arguments appear in essays, editorials, and everyday conversation.'),
    para('c1', 'p4', 'A claim is supported by reasons and evidence.'),
    para('c1', 'p5', 'Key Takeaways', 'heading'),
    para(
      'c1',
      'p6',
      '- Reasons justify a claim.\n- Evidence must be relevant and sufficient.',
      'listItem',
    ),
  ]);
}

describe('author-stated objectives and key takeaways', () => {
  it('extracts learning objectives and key-takeaway bullets deterministically', () => {
    const objectives = extractChapterObjectives(objectiveChapter());
    expect(objectives.map((item) => item.text)).toEqual([
      'Identify the structure of a logical argument.',
      'Evaluate evidence for a claim.',
      'Apply the distinction between validity and truth.',
      'Reasons justify a claim.',
      'Evidence must be relevant and sufficient.',
    ]);
    expect(objectives.every((item) => item.chapterId === 'c1')).toBe(true);
  });

  it('extracts "After reading this chapter" leads, "What you will learn", and "In this chapter" goals', () => {
    const intro = chapter('c1', 'Chapter 1: Functions', 0, [
      para(
        'c1',
        'p1',
        'After reading this chapter, you will be able to: define a function; trace a call stack.',
      ),
      para('c1', 'p2', 'A function bundles reusable steps under one name.'),
    ]);
    expect(extractChapterObjectives(intro).map((item) => item.text)).toEqual([
      'define a function',
      'trace a call stack.',
    ]);

    const learn = chapter('c2', 'Chapter 2: Loops', 1, [
      para('c2', 'p1', 'What you will learn', 'heading'),
      para('c2', 'p2', 'After studying this chapter you will be able to:', 'body'),
      para('c2', 'p3', 'Write a counted loop. Avoid infinite loops.', 'listItem'),
    ]);
    expect(extractChapterObjectives(learn).map((item) => item.text)).toEqual([
      'Write a counted loop.',
      'Avoid infinite loops.',
    ]);

    const inChapter = chapter('c3', 'Chapter 3: Design', 2, [
      para('c3', 'p1', 'In this chapter', 'heading'),
      para('c3', 'p2', 'You will learn how to evaluate a design trade-off.'),
    ]);
    expect(extractChapterObjectives(inChapter)[0].text).toContain(
      'evaluate a design trade-off',
    );
  });

  it('carries objectives into chapter, up-to-here, and chunked prompts with coverage instructions', () => {
    const narrative = chapter('c2', 'Chapter 2: Evidence', 1, [
      para('c2', 'p1', 'In this chapter', 'heading'),
      para('c2', 'p2', 'You will learn to weigh evidence and identify assumptions.'),
      para(
        'c2',
        'p3',
        'Evidence comes in many forms. '.repeat(120),
      ),
      para(
        'c2',
        'p4',
        'Assumptions connect reasons to claims. '.repeat(120),
      ),
    ]);
    const context = buildStudyContext({
      chapters: [objectiveChapter(), narrative],
      targetChapterId: 'c2',
      scope: 'upToChapter',
    });
    expect(context.objectives.map((item) => item.text)).toContain(
      'Identify the structure of a logical argument.',
    );
    expect(
      context.objectives.some((item) =>
        item.text.includes('weigh evidence and identify assumptions'),
      ),
    ).toBe(true);
    const formatted = formatStudyContextForPrompt(context);
    expect(formatted).toContain('Author-stated objectives and key takeaways:');
    expect(formatted).toContain('Identify the structure of a logical argument.');
    expect(formatted).toContain('cover each listed objective proportionally');

    const prompt = buildStudyGenerationMessages(context, 8, {
      includeCoding: false,
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
    })[1].content;
    expect(prompt).toContain('Author-stated objectives and key takeaways:');
    expect(prompt).toContain('Identify the structure of a logical argument.');
    expect(prompt).toContain('Evaluate evidence for a claim.');
    expect(prompt).toContain('cover each listed objective proportionally');
    expect(prompt).toContain('at least one question per objective');
    expect(prompt).toContain('Adapt the questions to the content');
    expect(prompt).toContain('narrative, historical, conceptual');

    const chunks = chunkStudyContext(context, 1_500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.context.objectives.length).toBeGreaterThan(0);
      const chunkPrompt = buildStudyGenerationMessages(chunk.context, 1, {
        includeCoding: false,
        availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
      })[1].content;
      expect(chunkPrompt).toContain('Author-stated objectives and key takeaways:');
      for (const objective of chunk.context.objectives) {
        expect(chunkPrompt).toContain(objective.text);
      }
    }
  });
});
