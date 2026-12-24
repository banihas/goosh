import { describe, expect, it, vi } from 'vitest';
import type {
  Paragraph,
  StoredChapter,
  StudyLongAnswerQuestion,
  StudySettings,
} from '../types';
import { buildStudyContext } from '../lib/study/context';
import {
  buildStudyGenerationMessages,
  generateStudyAssessment,
  parseStudyQuestions,
} from '../lib/study/generation';
import { createIdGenerator } from '../lib/study/ids';
import {
  buildShortAnswerFeedbackMessages,
  createStudyAttempt,
  gradeStudyAttempt,
  isQuestionAnswered,
  isWrittenResponseQuestion,
  requestShortAnswerFeedback,
  studyQuestionCorrectAnswerText,
  studyUserAnswerText,
  updateStudyAttemptAnswer,
} from '../lib/study/grading';
import type {
  StudyCodeRunOutcome,
  StudyCodeRunRequest,
  StudyCodeRunner,
} from '../lib/study/coding/protocol';

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
  sourcePage = 1,
): Paragraph {
  return {
    id,
    documentId: 'b-adaptive',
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
    documentId: 'b-adaptive',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function proseChapters(): StoredChapter[] {
  return [
    chapter('c1', 'How Arguments Work', 0, [
      para('c1', 'c1p1', 'An argument links a claim to evidence and reasoning.'),
      para('c1', 'c1p2', 'Strong evidence is relevant, sufficient, and reliable.'),
      para('c1', 'c1p3', 'Counterexamples test whether a claim holds in every case.'),
    ]),
  ];
}

function codeChapters(): StoredChapter[] {
  return [
    chapter('c1', 'Functions in Python', 0, [
      para('c1', 'c1p1', 'Functions group reused work under one name.', 'body', 1),
      para(
        'c1',
        'c1p2',
        'def add(a, b):\n    return a + b\n\nprint(add(2, 3))',
        'code',
        1,
      ),
      para(
        'c1',
        'c1p3',
        'Call `add(2, 3)` and the function returns the sum of its arguments.',
        'body',
        2,
      ),
    ]),
  ];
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

function completionRaw(content: string): Response {
  return new Response(
    JSON.stringify({
      model: 'mock-model',
      choices: [{ message: { content } }],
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

function askFromPrompt(prompt: string): number {
  const match = prompt.match(/^Write (\d+) questions/m);
  return match ? Number(match[1]) : 1;
}

function shortIdsFromPrompt(prompt: string): string[] {
  return [...prompt.matchAll(/^\[(s\d+)\] /gm)].map((match) => match[1]);
}

function mcRecord(prompt: string, sourceParagraphId: string) {
  return {
    type: 'multiple-choice',
    prompt,
    options: ['First option', 'Second option', 'Third option'],
    correctOptionIndex: 0,
    explanation: 'The passage states this directly.',
    sourceParagraphId,
  };
}

function tfRecord(prompt: string, sourceParagraphId: string) {
  return {
    type: 'true-false',
    prompt,
    correctAnswer: true,
    explanation: 'The passage confirms the statement.',
    sourceParagraphId,
  };
}

function shortRecord(prompt: string, sourceParagraphId: string) {
  return {
    type: 'short-answer',
    prompt,
    referenceAnswer: 'A concise answer grounded in the passage.',
    keyPoints: ['Covers the main idea', 'Uses the passage wording'],
    explanation: 'The passage supports this answer.',
    sourceParagraphId,
  };
}

function longRecord(prompt: string, sourceParagraphId: string) {
  return {
    type: 'long-answer',
    prompt,
    referenceAnswer:
      'An extended response that explains the idea, connects it to evidence, and examines a limitation.',
    keyPoints: [
      'States the central idea clearly',
      'Connects the idea to evidence',
      'Explains why the evidence supports the claim',
      'Notes a limitation or counterexample',
    ],
    explanation: 'The passage develops the idea through reasoning and evidence.',
    sourceParagraphId,
  };
}

function mixedRecords(ask: number, ids: string[], offset: number) {
  const build = [
    mcRecord,
    tfRecord,
    shortRecord,
    longRecord,
  ];
  return Array.from({ length: ask }, (_, index) => {
    const serial = offset + index + 1;
    const builder = build[(offset + index) % build.length];
    return builder(
      `Adaptive objective question ${serial} about the reading.`,
      ids[index % Math.max(1, ids.length)] ?? 's1',
    );
  });
}

function fakeRunner(): StudyCodeRunner {
  const outcomeFor = (request: StudyCodeRunRequest): StudyCodeRunOutcome => ({
    language: request.language,
    passed: true,
    results: request.tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed: true,
      stdout: test.expectedOutput ?? '',
      stderr: '',
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
      durationMs: 1,
    })),
  });
  return {
    run: vi.fn(async (request: StudyCodeRunRequest) => outcomeFor(request)),
    createSession: () => {
      throw new Error('not used');
    },
    dispose: () => undefined,
  };
}

function codingRecord(
  title: string,
  prompt: string,
  referenceSolution: string,
) {
  return {
    type: 'coding',
    language: 'python',
    title,
    prompt,
    starterCode: 'a, b = 0, 0\nprint(a + b)',
    referenceSolution,
    tests: [
      { name: 'Sample', input: '2 3\n', expectedOutput: '5\n', hidden: false },
      { name: 'Hidden', input: '-1 1\n', expectedOutput: '0\n', hidden: true },
    ],
    explanation: 'Read two integers and print their sum.',
    sourceParagraphId: 'c1p2',
  };
}

describe('long-answer questions', () => {
  it('parses a long-answer question with its reference answer, rubric, and anchor', () => {
    const context = buildStudyContext({
      chapters: proseChapters(),
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const content = JSON.stringify({
      questions: [
        longRecord(
          'Explain how a reader should test whether a claim holds in every case.',
          's3',
        ),
        mcRecord('What makes evidence reliable?', 's2'),
      ],
    });
    const parsed = parseStudyQuestions(content, context, {
      nextQuestionId: createIdGenerator('long-parse', 'q'),
      allowedCodingLanguages: [],
    });
    expect(parsed.questions).toHaveLength(2);
    const longAnswer = parsed.questions[0] as StudyLongAnswerQuestion;
    expect(longAnswer.type).toBe('long-answer');
    expect(longAnswer.referenceAnswer).toContain('extended response');
    expect(longAnswer.keyPoints).toHaveLength(4);
    expect(longAnswer.explanation).toContain('reasoning and evidence');
    expect(longAnswer.sourceAnchor.paragraphId).toBe('c1p3');

    const missingRubric = parseStudyQuestions(
      JSON.stringify({
        questions: [
          {
            ...longRecord('Explain the claim.', 's1'),
            keyPoints: [],
          },
          mcRecord('What makes evidence reliable?', 's3'),
        ],
      }),
      context,
      {
        nextQuestionId: createIdGenerator('long-missing', 'q'),
        allowedCodingLanguages: [],
        minQuestions: 1,
      },
    );
    expect(missingRubric.questions).toHaveLength(1);
    expect(missingRubric.dropped[0]).toMatchObject({
      type: 'long-answer',
      reason: 'invalid-question',
    });
  });

  it('grades long answers for self review and builds extended-response feedback messages', async () => {
    const context = buildStudyContext({
      chapters: proseChapters(),
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const parsed = parseStudyQuestions(
      JSON.stringify({
        questions: [
          longRecord('Explain how evidence supports a claim.', 's1'),
          mcRecord('What makes evidence reliable?', 's3'),
        ],
      }),
      context,
      {
        nextQuestionId: createIdGenerator('long-grade', 'q'),
        allowedCodingLanguages: [],
      },
    );
    const longAnswer = parsed.questions[0];
    expect(isWrittenResponseQuestion(longAnswer)).toBe(true);
    if (longAnswer.type !== 'long-answer') throw new Error('expected long-answer');
    const assessment = {
      id: 'study-long',
      documentId: 'b-adaptive',
      contentHash: 'hash',
      scope: 'chapter' as const,
      targetChapterId: 'c1',
      targetChapterTitle: 'How Arguments Work',
      questions: parsed.questions,
      generator: { providerBaseUrl: 'https://mock.test/v1', model: 'mock-model' },
      generatorVersion: 'study-foundation-3',
      contextSummary: {
        charBudget: null,
        includedCharacters: 100,
        includedChapterIds: ['c1'],
        omittedChapterIds: [],
        omittedEarlierMaterial: false,
        truncated: false,
      },
      createdAt: 1,
    };
    let attempt = createStudyAttempt(assessment, { now: 1 });
    expect(isQuestionAnswered(longAnswer, attempt.answers[longAnswer.id])).toBe(
      false,
    );
    const answer =
      'Evidence supports a claim when it is relevant, sufficient, and reliable, and counterexamples can test it.';
    attempt = updateStudyAttemptAnswer(attempt, {
      questionId: longAnswer.id,
      selectedOptionIndex: null,
      trueFalseAnswer: null,
      shortAnswerText: answer,
    });
    expect(isQuestionAnswered(longAnswer, attempt.answers[longAnswer.id])).toBe(
      true,
    );
    expect(
      studyUserAnswerText(longAnswer, attempt.answers[longAnswer.id]),
    ).toBe(answer);
    expect(studyQuestionCorrectAnswerText(longAnswer)).toContain(
      'extended response',
    );
    const grade = gradeStudyAttempt(assessment, attempt);
    expect(grade.objectiveTotal).toBe(1);
    expect(
      grade.results.find((result) => result.questionId === longAnswer.id),
    ).toMatchObject({ status: 'self-review', answered: true });

    const messages = buildShortAnswerFeedbackMessages(longAnswer, answer);
    expect(messages[0].content).toContain('extended written response');
    expect(messages[1].content).toContain('Key points');
    expect(messages[1].content).toContain('Notes a limitation or counterexample');
    expect(messages[1].content).toContain('Reference answer:');

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: 'mock-model',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: 'strong',
                  feedback: 'You connected the evidence to the claim well.',
                  criteriaMet: ['Connects the idea to evidence'],
                  criteriaMissed: ['Notes a limitation or counterexample'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;
    const feedback = await requestShortAnswerFeedback({
      question: longAnswer,
      userResponse: answer,
      settings: settings(),
      apiKey: 'sk-test',
      fetchImpl: fetchMock,
      now: 99,
    });
    expect(feedback.questionId).toBe(longAnswer.id);
    expect(feedback.verdict).toBe('strong');
    expect(feedback.criteriaMissed).toContain(
      'Notes a limitation or counterexample',
    );
  });

  it('keeps long-answer in the objective generation shape and rules', () => {
    const context = buildStudyContext({
      chapters: proseChapters(),
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    const prompt = buildStudyGenerationMessages(context, 4, {
      includeCoding: false,
      availableLanguages: [],
    })[1].content;
    expect(prompt).toContain('"type": "long-answer"');
    expect(prompt).toContain('keyPoints');
    expect(prompt).toContain('3 to 6 criteria');
    expect(prompt).toContain('extended-response');
  });
});

describe('adaptive objective fallback', () => {
  it('fills the requested count with an objective mix when coding is unavailable', async () => {
    let objectiveReturned = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = promptFromInit(init);
      if (prompt.includes('Use only the coding question type')) {
        return completionRaw('{"questions":[{"type":"coding"');
      }
      const ask = askFromPrompt(prompt);
      const ids = shortIdsFromPrompt(prompt);
      const records = mixedRecords(ask, ids, objectiveReturned);
      objectiveReturned += ask;
      return completionContent(records);
    });

    const assessment = await generateStudyAssessment({
      documentId: 'b-adaptive',
      contentHash: 'hash-b-adaptive',
      chapters: codeChapters(),
      targetChapterId: 'c1',
      scope: 'chapter',
      count: 5,
      settings: settings(),
      apiKey: 'sk-test',
      availableLanguages: ['javascript', 'typescript', 'python', 'sql'],
      fetchImpl: fetchMock as unknown as typeof fetch,
      idSeed: 'adaptive-fallback',
    });

    expect(assessment.questions).toHaveLength(5);
    expect(
      assessment.questions.every((question) => question.type !== 'coding'),
    ).toBe(true);
    const types = new Set(assessment.questions.map((question) => question.type));
    expect(types.has('multiple-choice')).toBe(true);
    expect(types.has('true-false')).toBe(true);
    expect(types.has('short-answer')).toBe(true);
    expect(types.has('long-answer')).toBe(true);
    const prompts = fetchMock.mock.calls.map((call) =>
      promptFromInit(call[1] as RequestInit | undefined),
    );
    expect(
      prompts.filter((prompt) =>
        prompt.includes('Use only the coding question type'),
      ).length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      prompts.filter((prompt) => prompt.includes('Never write coding exercises'))
        .length,
    ).toBe(2);
    expect(prompts.every((prompt) => !prompt.includes('sk-test'))).toBe(true);
  });

  it('supports a mixed coding and objective check with long-answer questions', async () => {
    const runner = fakeRunner();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = promptFromInit(init);
      const ids = shortIdsFromPrompt(prompt);
      if (prompt.includes('Use only the coding question type')) {
        return completionContent([
          codingRecord(
            'Add two numbers',
            'Read two integers and print their sum.',
            'a, b = map(int, input().split())\nprint(a + b)',
          ),
          codingRecord(
            'Add three numbers',
            'Read three integers and print their sum.',
            'a, b, c = map(int, input().split())\nprint(a + b + c)',
          ),
          codingRecord(
            'Multiply two numbers',
            'Read two integers and print their product.',
            'a, b = map(int, input().split())\nprint(a * b)',
          ),
        ]);
      }
      return completionContent([
        longRecord(
          'Explain why grouping reused work under one name helps a program.',
          ids[0] ?? 's1',
        ),
        mcRecord(
          'What does the function add return for inputs 2 and 3?',
          ids[1] ?? 's2',
        ),
      ]);
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b-adaptive',
      contentHash: 'hash-b-adaptive',
      chapters: codeChapters(),
      targetChapterId: 'c1',
      scope: 'chapter',
      count: 5,
      settings: settings(),
      apiKey: 'sk-test',
      availableLanguages: ['javascript', 'typescript', 'python', 'sql'],
      fetchImpl: fetchMock,
      codeRunner: runner,
      idSeed: 'mixed-long',
    });

    expect(assessment.questions).toHaveLength(5);
    const coding = assessment.questions.filter(
      (question) => question.type === 'coding',
    );
    expect(coding).toHaveLength(3);
    expect(assessment.questions[0].type).toBe('coding');
    const objective = assessment.questions.filter(
      (question) => question.type !== 'coding',
    );
    expect(objective).toHaveLength(2);
    expect(objective.some((question) => question.type === 'long-answer')).toBe(
      true,
    );
    expect(objective.some((question) => question.type === 'multiple-choice')).toBe(
      true,
    );
  });
});
