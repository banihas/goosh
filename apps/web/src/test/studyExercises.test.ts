import { describe, expect, it, vi } from 'vitest';
import type {
  Paragraph,
  StoredChapter,
  StudyQuestion,
  StudySettings,
} from '../types';
import { buildStudyContext } from '../lib/study/context';
import {
  extractBookExercises,
  extractBookSolutions,
  formatBookExercisesForPrompt,
} from '../lib/study/exercises';
import {
  buildStudyGenerationMessages,
  generateStudyAssessment,
} from '../lib/study/generation';
import { selectBalancedStudyQuestions } from '../lib/study/chunks';

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
  sourcePage = 1,
): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind,
    text,
    sourcePage,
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

function settings(): StudySettings {
  return { providerBaseUrl: 'https://mock.test/v1', model: 'mock-model' };
}

function completionContent(questions: unknown[]): Response {
  return new Response(
    JSON.stringify({
      model: 'mock-model',
      choices: [{ message: { content: JSON.stringify({ questions }) } }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function promptFromInit(init?: RequestInit): string {
  const body = JSON.parse(String(init?.body)) as {
    messages?: Array<{ content?: string }>;
  };
  return body.messages?.[1]?.content ?? '';
}

function exercisesWithoutSolutions() {
  const chapters = [
    chapter('c1', 'Reading Data', 0, [
      para('c1', 'c1p0', 'Reading Data', 'heading'),
      para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
      para('c1', 'c1p2', 'Exercises', 'heading'),
      para(
        'c1',
        'c1p3',
        '1. Explain what a table stores.\n2. Compare rows and columns.',
      ),
    ]),
  ];
  const context = buildStudyContext({
    chapters,
    targetChapterId: 'c1',
    scope: 'chapter',
  });
  return { chapters, context };
}

describe('in-book exercise extraction', () => {
  it('extracts numbered exercises from an Exercises section without solutions', () => {
    const { chapters, context } = exercisesWithoutSolutions();
    const exercises = extractBookExercises(context, chapters);
    expect(exercises).toHaveLength(2);
    expect(exercises.map((exercise) => exercise.number)).toEqual(['1', '2']);
    expect(exercises[0].prompt).toBe('Explain what a table stores.');
    expect(exercises[1].prompt).toBe('Compare rows and columns.');
    expect(exercises[0].chapterId).toBe('c1');
    expect(exercises[0].paragraphId).toBe('c1p3');
    expect(exercises[0].solution).toBeUndefined();
    expect(
      exercises.every((exercise) => /^s\d+$/.test(exercise.contextItemId)),
    ).toBe(true);
    expect(exercises[0].isCode).toBe(false);
  });

  it('matches book solutions by exercise number from a Solutions section', () => {
    const chapters = [
      chapter('c1', 'Reading Data', 0, [
        para('c1', 'c1p0', 'Reading Data', 'heading'),
        para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
        para('c1', 'c1p2', 'Exercises', 'heading'),
        para(
          'c1',
          'c1p3',
          '1. What does a table store?\n2. Why normalize rows?',
        ),
        para('c1', 'c1p4', 'Solutions', 'heading'),
        para(
          'c1',
          'c1p5',
          '1. A table stores records as rows.\n2. Normalizing rows removes repetition.',
        ),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const exercises = extractBookExercises(context);
    expect(exercises).toHaveLength(2);
    expect(exercises[0].solution?.text).toContain(
      'A table stores records as rows.',
    );
    expect(exercises[1].solution?.text).toContain(
      'Normalizing rows removes repetition.',
    );
  });

  it('finds answers in a separate back-matter chapter and attaches them to exercises', () => {
    const chapters = [
      chapter('c1', 'Reading Data', 0, [
        para('c1', 'c1p0', 'Reading Data', 'heading'),
        para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
        para('c1', 'c1p2', 'Review Questions', 'heading'),
        para('c1', 'c1p3', '1. What is a primary key?\n2. What is a foreign key?'),
      ]),
      chapter('c2', 'Answers', 1, [
        para('c2', 'c2p0', 'Answers', 'heading'),
        para('c2', 'c2p1', 'Answer Key', 'heading'),
        para(
          'c2',
          'c2p2',
          '1. A primary key uniquely identifies a row.\n2. A foreign key references another table.',
        ),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const solutions = extractBookSolutions(chapters);
    expect(solutions).toHaveLength(2);
    const exercises = extractBookExercises(context, chapters);
    expect(exercises).toHaveLength(2);
    expect(exercises[0].solution?.text).toBe(
      'A primary key uniquely identifies a row.',
    );
    expect(exercises[1].solution?.text).toBe(
      'A foreign key references another table.',
    );
  });

  it('parses heading-labelled exercises with inline solution headings', () => {
    const chapters = [
      chapter('c1', 'Reading Data', 0, [
        para('c1', 'c1p0', 'Reading Data', 'heading'),
        para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
        para('c1', 'c1p2', 'Exercises', 'heading'),
        para('c1', 'c1p3', 'Exercise 1: Explain what a table stores.', 'heading'),
        para('c1', 'c1p4', 'Solution', 'heading'),
        para('c1', 'c1p5', 'A table stores records as rows and columns.'),
        para('c1', 'c1p6', 'Exercise 2', 'heading'),
        para('c1', 'c1p7', 'Why normalize rows?'),
        para('c1', 'c1p8', 'Solution', 'heading'),
        para('c1', 'c1p9', 'Normalizing rows removes duplicate data.'),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const exercises = extractBookExercises(context, chapters);
    expect(exercises).toHaveLength(2);
    expect(exercises.map((exercise) => exercise.number)).toEqual(['1', '2']);
    expect(exercises[0].prompt).toBe('Explain what a table stores.');
    expect(exercises[0].solution?.text).toBe(
      'A table stores records as rows and columns.',
    );
    expect(exercises[1].prompt).toBe('Why normalize rows?');
    expect(exercises[1].solution?.text).toBe(
      'Normalizing rows removes duplicate data.',
    );
  });

  it('parses code exercises with starter code and an inline book solution', () => {
    const chapters = [
      chapter('c2', 'Functions', 0, [
        para('c2', 'c2p0', 'Functions', 'heading'),
        para('c2', 'c2p1', 'Functions group reusable work under one name.'),
        para('c2', 'c2p2', 'Practice', 'heading'),
        para(
          'c2',
          'c2p3',
          '1. Write a function add(a, b) that returns the sum of two numbers.',
        ),
        para('c2', 'c2p4', 'def add(a, b):\n    pass', 'code'),
        para('c2', 'c2p5', 'Solution:'),
        para('c2', 'c2p6', 'def add(a, b):\n    return a + b', 'code'),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c2',
      scope: 'chapter',
    });
    const exercises = extractBookExercises(context, chapters);
    expect(exercises).toHaveLength(1);
    expect(exercises[0].isCode).toBe(true);
    expect(exercises[0].starterCode).toContain('def add(a, b)');
    expect(exercises[0].solution?.code).toContain('return a + b');
  });
});

describe('book exercises in generation prompts and selection', () => {
  it('includes book exercises and their book solutions as the primary prompt source', () => {
    const chapters = [
      chapter('c1', 'Reading Data', 0, [
        para('c1', 'c1p0', 'Reading Data', 'heading'),
        para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
        para('c1', 'c1p2', 'Exercises', 'heading'),
        para('c1', 'c1p3', '1. What does a table store?'),
        para('c1', 'c1p4', 'Solutions', 'heading'),
        para('c1', 'c1p5', '1. A table stores records as rows.'),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const exercises = extractBookExercises(context, chapters);
    const prompt = buildStudyGenerationMessages(context, 2, {
      includeCoding: false,
      availableLanguages: [],
      exercises,
    })[1].content;
    expect(prompt).toContain('Document exercises already present in this material');
    expect(prompt).toContain('PRIMARY question source');
    expect(prompt).toContain('What does a table store?');
    expect(prompt).toContain(
      'Document solution (use this as the reference answer/solution and explanation',
    );
    expect(prompt).toContain('A table stores records as rows.');
    expect(prompt).toContain(
      `Exercise 1 [${exercises[0].contextItemId}]`,
    );

    const noExercisePrompt = buildStudyGenerationMessages(context, 2, {
      includeCoding: false,
      availableLanguages: [],
    })[1].content;
    expect(noExercisePrompt).not.toContain('PRIMARY question source');
    expect(noExercisePrompt).not.toContain('Document solution');
  });

  it('generates from book exercises with source anchors on the exercise paragraph', async () => {
    const chapters = [
      chapter('c1', 'Reading Data', 0, [
        para('c1', 'c1p0', 'Reading Data', 'heading'),
        para('c1', 'c1p1', 'Tables organize records so people can compare them.'),
        para('c1', 'c1p2', 'Exercises', 'heading'),
        para('c1', 'c1p3', '1. What does a table store?'),
        para('c1', 'c1p4', 'Solutions', 'heading'),
        para('c1', 'c1p5', '1. A table stores records as rows.'),
      ]),
    ];
    let prompt = '';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      prompt = promptFromInit(init);
      const exerciseId = /Exercise 1 \[(s\d+)\]/.exec(prompt)?.[1] ?? 's1';
      return completionContent([
        {
          type: 'short-answer',
          prompt: 'What does a table store, according to the exercise?',
          referenceAnswer: 'A table stores records as rows.',
          keyPoints: ['Records are stored as rows.'],
          explanation: 'The book solution states that a table stores records as rows.',
          sourceParagraphId: exerciseId,
        },
        {
          type: 'long-answer',
          prompt: 'Explain why tables help people compare records.',
          referenceAnswer:
            'Tables organize records so people can compare them systematically.',
          keyPoints: [
            'Records are organized',
            'Comparison is easier',
            'Rows and columns structure the data',
          ],
          explanation: 'The passage explains that tables organize records for comparison.',
          sourceParagraphId: exerciseId,
        },
      ]);
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
      count: 2,
      settings: settings(),
      apiKey: 'sk-test',
      includeCoding: false,
      fetchImpl: fetchMock,
      idSeed: 'exercise-ai',
    });
    expect(prompt).toContain('What does a table store?');
    expect(prompt).toContain('A table stores records as rows.');
    expect(prompt).toContain('PRIMARY question source');
    expect(assessment.questions).toHaveLength(2);
    expect(assessment.questions[0].sourceAnchor.paragraphId).toBe('c1p3');
  });

  it('prefers questions anchored on book exercises over synthesized passage questions', () => {
    const settingsAssessment = {
      chapterId: 'c1',
      chapterTitle: 'Reading Data',
      paragraphId: 'c1p3',
      excerpt: 'What does a table store?',
    };
    const base = {
      explanation: 'Because the passage says so.',
      sourceAnchor: settingsAssessment,
    };
    const makeQuestion = (
      id: string,
      prompt: string,
      paragraphId: string,
    ): StudyQuestion =>
      ({
        id,
        type: 'short-answer',
        prompt,
        referenceAnswer: 'Answer',
        keyPoints: ['Point'],
        explanation: base.explanation,
        sourceAnchor: { ...base.sourceAnchor, paragraphId },
      }) as StudyQuestion;
    const passage = makeQuestion('q-passage', 'What is a record?', 'c1p1');
    const exercise = makeQuestion(
      'q-exercise',
      'What does a table store?',
      'c1p3',
    );
    const selected = selectBalancedStudyQuestions([passage, exercise], {
      count: 1,
      codingTarget: 0,
      chapterOrder: ['c1'],
      preferredParagraphIds: ['c1p3'],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0].prompt).toBe('What does a table store?');

    const formatted = formatBookExercisesForPrompt([
      {
        id: 'e1',
        chapterId: 'c1',
        chapterTitle: 'Reading Data',
        chapterOrder: 0,
        contextItemId: 's2',
        paragraphId: 'c1p3',
        paragraphIds: ['c1p3'],
        number: '1',
        order: 0,
        orderInChapter: 0,
        prompt: 'What does a table store?',
        isCode: false,
      },
    ]);
    expect(formatted).toContain('Exercise 1 [s2]');
  });
});
