import { describe, expect, it, vi } from 'vitest';
import type {
  Figure,
  Paragraph,
  StoredChapter,
  StudyQuestion,
} from '../types';
import {
  buildStudyContext,
  formatStudyContextForPrompt,
  STUDY_MAX_ITEM_CHARS,
} from '../lib/study/context';
import {
  areStudyPromptsNearDuplicate,
  chunkStudyContext,
  dedupeStudyQuestions,
  selectBalancedStudyQuestions,
} from '../lib/study/chunks';
import {
  generateStudyAssessment,
  parseStudyQuestions,
  STUDY_GENERATOR_VERSION,
} from '../lib/study/generation';
import { createIdGenerator } from '../lib/study/ids';
import { BROWSER_STUDY_CODING_LANGUAGES } from '../lib/study/coding/languages';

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

function completionContent(questions: unknown): Response {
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
  return match ? Number(match[1]) : 0;
}

function shortIdsFromPrompt(prompt: string): string[] {
  return [...prompt.matchAll(/^\[(s\d+)\] /gm)].map((match) => match[1]);
}

function sectionsFromPrompt(
  prompt: string,
): Array<{ title: string; ids: string[] }> {
  const sections: Array<{ title: string; ids: string[] }> = [];
  let current: { title: string; ids: string[] } | null = null;
  for (const line of prompt.split('\n')) {
    const header = line.match(/^=== (?:EARLIER|CURRENT) CHAPTER: (.+) ===$/);
    if (header) {
      current = { title: header[1], ids: [] };
      sections.push(current);
      continue;
    }
    const item = line.match(/^\[(s\d+)\] /);
    if (item && current) current.ids.push(item[1]);
  }
  return sections;
}

function materialFromPrompt(prompt: string): string {
  const marker = 'Reading material:\n';
  const index = prompt.indexOf(marker);
  return index >= 0 ? prompt.slice(index + marker.length) : prompt;
}

function mcRecord(
  promptText: string,
  sourceParagraphId: string,
  variant = 0,
) {
  return {
    type: 'multiple-choice',
    prompt: promptText,
    options: [`Choice ${variant}A`, `Choice ${variant}B`],
    correctOptionIndex: 0,
    explanation: 'The supplied passage states this directly.',
    sourceParagraphId,
  };
}

function makeFigure(overrides: Partial<Figure> = {}): Figure {
  return {
    id: 'f1',
    documentId: 'b1',
    chapterId: 'c2',
    orderIndex: 0,
    beforeParagraphId: 'c2p1',
    sourcePage: 3,
    caption: 'Figure 1: A caption',
    dataUrl: 'data:image/jpeg;base64,AAAA',
    width: 10,
    height: 10,
    ...overrides,
  };
}

function settings() {
  return { providerBaseUrl: 'https://mock.test/v1', model: 'mock-model' };
}

function longChapters(chapterCount: number, paragraphsPerChapter: number) {
  return Array.from({ length: chapterCount }, (_, chapterIndex) => {
    const number = chapterIndex + 1;
    const id = `c${number}`;
    return chapter(
      id,
      `Chapter ${number}`,
      chapterIndex,
      Array.from({ length: paragraphsPerChapter }, (_, paragraphIndex) => {
        const index = paragraphIndex + 1;
        const text = `Chapter ${number} section ${index}. ` +
          'The argument develops through examples and careful reasoning. '.repeat(7);
        return para(id, `${id}p${index}`, text, 'body', number * 10 + index);
      }),
    );
  });
}

describe('long-scope context and citations', () => {
  it('caps pathologically long paragraphs and omits empty placeholders and captions', () => {
    const chapters = [
      chapter('c1', 'Long Chapter', 0, [
        para('c1', 'c1p1', 'Long argument sentence. '.repeat(400)),
        para('c1', 'c1p2', 'Page 1', 'pagePlaceholder'),
      ]),
      chapter('c2', 'Figures', 1, [para('c2', 'c2p1', 'Short body.')]),
    ];
    const emptyFigure = makeFigure({
      id: 'f-empty',
      chapterId: 'c2',
      caption: '   ',
    });
    const chapterContext = buildStudyContext({
      chapters,
      figures: [emptyFigure],
      targetChapterId: 'c1',
      scope: 'chapter',
    });
    expect(chapterContext.items).toHaveLength(1);
    expect(chapterContext.items[0].text.length).toBeLessThanOrEqual(
      STUDY_MAX_ITEM_CHARS,
    );
    expect(chapterContext.items[0].clipped).toBe(true);
    expect(chapterContext.truncated).toBe(true);
    expect(chapterContext.currentChapterTruncated).toBe(true);

    const cumulative = buildStudyContext({
      chapters,
      figures: [emptyFigure],
      targetChapterId: 'c2',
      scope: 'upToChapter',
      charBudget: 5_000,
    });
    expect(cumulative.items.map((item) => item.sourceId)).toEqual([
      'c1p1',
      'c2p1',
    ]);
    expect(
      cumulative.items.some((item) => item.kind === 'figure-caption'),
    ).toBe(false);
    expect(
      cumulative.items.some((item) => item.kind === 'pagePlaceholder'),
    ).toBe(false);
  });

  it('maps short citation ids to real anchors and tolerates known real ids', () => {
    const chapters = [
      chapter('c1', 'Beginnings', 0, [
        para('c1', 'c1p1', 'Alpha one.', 'body', 1),
      ]),
      chapter('c2', 'Second Steps', 1, [
        para('c2', 'c2p1', 'Current paragraph one.', 'body', 3),
        para('c2', 'c2p2', 'Second paragraph.', 'body', 4),
        para('c2', 'c2p3', 'Third paragraph.', 'body', 5),
      ]),
    ];
    const context = buildStudyContext({
      chapters,
      figures: [makeFigure()],
      targetChapterId: 'c2',
      scope: 'chapter',
    });
    expect(context.items.map((item) => item.id)).toEqual([
      's1',
      's2',
      's3',
      's4',
    ]);
    const formatted = formatStudyContextForPrompt(context);
    expect(formatted).toContain(
      's1 = paragraph c2p1, chapter "Second Steps", page 3',
    );
    expect(formatted).toContain(
      's2 = figure caption f1 (anchored to paragraph c2p1), chapter "Second Steps", page 3',
    );
    expect(formatted).toContain('[s1] Current paragraph one.');
    expect(formatted).not.toContain('[c2p1] Current paragraph one.');

    const response = JSON.stringify({
      questions: [
        mcRecord('Short id question', 's1', 1),
        mcRecord('Real paragraph id question', 'c2p2', 2),
        mcRecord('Figure id question', 'f1', 3),
        mcRecord('Bracketed short id question', '[s3]', 4),
        mcRecord('Unknown real id question', 'c2p999', 5),
        mcRecord('Unknown short id question', 's99', 6),
      ],
    });
    const parsed = parseStudyQuestions(response, context, {
      nextQuestionId: createIdGenerator('ids', 'q'),
      limit: 10,
    });
    expect(parsed.questions).toHaveLength(4);
    expect(parsed.questions.map((question) => question.sourceAnchor.paragraphId)).toEqual([
      'c2p1',
      'c2p2',
      'c2p1',
      'c2p2',
    ]);
    expect(parsed.questions[2].sourceAnchor.excerpt).toBe('Figure 1: A caption');
    expect(parsed.questions[1].sourceAnchor.chapterId).toBe('c2');
    expect(parsed.dropped).toHaveLength(2);
    expect(parsed.dropped[0]).toMatchObject({
      reason: 'unknown-source',
      sourceParagraphId: 'c2p999',
    });
    expect(parsed.dropped[1]).toMatchObject({
      reason: 'unknown-source',
      sourceParagraphId: 's99',
    });
  });

  it('groups chunks by chapter without dropping or reordering material', () => {
    const chapters = longChapters(3, 4);
    const context = buildStudyContext({
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
    });
    const chunks = chunkStudyContext(context, 1_000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.materialCharacters).toBeLessThanOrEqual(1_000);
      expect(chunk.context.items.length).toBeGreaterThan(0);
      expect(chunk.context.items.every((item) => item.id.startsWith('s'))).toBe(
        true,
      );
    }
    expect(
      chunks.flatMap((chunk) => chunk.context.items.map((item) => item.sourceId)),
    ).toEqual(context.items.map((item) => item.sourceId));
  });
});

describe('question merging and selection', () => {
  function objectiveCandidate(
    id: string,
    chapterId: string,
    type: 'short-answer' | 'multiple-choice',
    promptText: string,
  ): StudyQuestion {
    const anchor = {
      chapterId,
      chapterTitle: chapterId,
      paragraphId: `${chapterId}p1`,
      excerpt: 'E',
    };
    if (type === 'short-answer') {
      return {
        id,
        type: 'short-answer',
        prompt: promptText,
        explanation: 'Because.',
        referenceAnswer: 'A reference answer.',
        keyPoints: ['One point'],
        sourceAnchor: anchor,
      };
    }
    return {
      id,
      type: 'multiple-choice',
      prompt: promptText,
      explanation: 'Because.',
      options: ['A', 'B'],
      correctOptionIndex: 0,
      sourceAnchor: anchor,
    };
  }

  it('deduplicates near-identical prompts but keeps distinct questions', () => {
    const candidates = [
      objectiveCandidate('q1', 'c1', 'short-answer', 'Explain the main argument of the chapter.'),
      objectiveCandidate('q2', 'c1', 'short-answer', 'Explain the main argument of the chapter'),
      objectiveCandidate('q3', 'c2', 'short-answer', 'Describe a different example from the reading.'),
      objectiveCandidate('q4', 'c2', 'short-answer', 'Describe a different example from the reading!'),
    ];
    expect(
      areStudyPromptsNearDuplicate(candidates[0].prompt, candidates[1].prompt),
    ).toBe(true);
    expect(
      areStudyPromptsNearDuplicate(candidates[0].prompt, candidates[2].prompt),
    ).toBe(false);
    const deduped = dedupeStudyQuestions(candidates);
    expect(deduped.map((question) => question.id)).toEqual(['q1', 'q3']);
  });

  it('selects balanced chapters and objective types in deterministic order', () => {
    const candidates: StudyQuestion[] = [
      objectiveCandidate('q1', 'c1', 'multiple-choice', 'First chapter question one?'),
      objectiveCandidate('q2', 'c1', 'multiple-choice', 'First chapter question two?'),
      objectiveCandidate('q3', 'c2', 'short-answer', 'Second chapter question?'),
      objectiveCandidate('q4', 'c3', 'multiple-choice', 'Third chapter question?'),
    ];
    const selected = selectBalancedStudyQuestions(candidates, {
      count: 3,
      codingTarget: 0,
      chapterOrder: ['c1', 'c2', 'c3'],
    });
    expect(selected).toHaveLength(3);
    expect(new Set(selected.map((question) => question.sourceAnchor.chapterId)).size).toBe(
      3,
    );
    expect(selected.map((question) => question.id)).toEqual(['q1', 'q3', 'q4']);
  });

  it('puts coding exercises first and fills remaining slots with objectives', () => {
    const anchor = {
      chapterId: 'c1',
      chapterTitle: 'c1',
      paragraphId: 'c1p1',
      excerpt: 'E',
    };
    const codingCandidate = (id: string): StudyQuestion => ({
      id,
      type: 'coding',
      language: 'python',
      title: `Coding ${id}`,
      prompt: `Coding question ${id}?`,
      starterCode: 'pass',
      referenceSolution: 'print(1)',
      tests: [
        { id: `${id}-t1`, name: 'Sample', hidden: false },
      ],
      explanation: 'Because.',
      sourceAnchor: anchor,
    });
    const candidates: StudyQuestion[] = [
      objectiveCandidate('o1', 'c1', 'multiple-choice', 'Objective one?'),
      codingCandidate('k1'),
      objectiveCandidate('o2', 'c1', 'short-answer', 'Objective two?'),
      codingCandidate('k2'),
      objectiveCandidate('o3', 'c2', 'multiple-choice', 'Objective three?'),
      codingCandidate('k3'),
      codingCandidate('k4'),
      objectiveCandidate('o4', 'c2', 'short-answer', 'Objective four?'),
    ];
    const selected = selectBalancedStudyQuestions(candidates, {
      count: 5,
      codingTarget: 3,
      chapterOrder: ['c1', 'c2'],
    });
    expect(selected).toHaveLength(5);
    expect(selected.slice(0, 3).every((question) => question.type === 'coding')).toBe(
      true,
    );
    expect(
      selected.slice(3).every((question) => question.type !== 'coding'),
    ).toBe(true);
  });
});

describe('chunked generation reliability', () => {
  it('merges chapter-grouped calls and keeps material bounded', async () => {
    const chapters = longChapters(3, 8);
    const prompts: string[] = [];
    let callCounter = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = promptFromInit(init);
      prompts.push(prompt);
      const ask = askFromPrompt(prompt);
      const sections = sectionsFromPrompt(prompt);
      const topics = [
        'causality',
        'comparison',
        'measurement',
        'definition',
        'counterexample',
        'summary',
        'application',
        'interpretation',
        'constraint',
        'tradeoff',
        'sequence',
        'evidence',
      ];
      const questions = Array.from({ length: ask }, (_, index) => {
        callCounter += 1;
        const section = sections[index % sections.length];
        const ids = section?.ids ?? shortIdsFromPrompt(prompt);
        const sourceId = ids[index % Math.max(1, ids.length)];
        const topic = topics[(callCounter - 1) % topics.length];
        return mcRecord(
          `${section?.title ?? 'Passage'} asks about ${topic} in the reading.`,
          sourceId,
          callCounter,
        );
      });
      return completionContent(questions);
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
      count: 5,
      settings: settings(),
      apiKey: 'sk-test',
      includeCoding: false,
      fetchImpl: fetchMock,
      idSeed: 'chunked',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain(
        'This is one excerpt group from a longer reading assignment',
      );
      expect(materialFromPrompt(prompt).length).toBeLessThanOrEqual(9_500);
      const material = materialFromPrompt(prompt);
      const chapterHeaders = material
        .split('\n')
        .filter((line) => line.startsWith('=== '));
      expect(chapterHeaders.length).toBeGreaterThan(0);
    }
    const first = prompts.find((prompt) => prompt.includes('Chapter 1'));
    const second = prompts.find((prompt) => prompt.includes('Chapter 3'));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toContain('Chapter 3');
    expect(second).not.toContain('Chapter 1');
    expect(assessment.questions).toHaveLength(5);
    expect(new Set(assessment.questions.map((question) => question.sourceAnchor.chapterId))).toEqual(
      new Set(['c1', 'c2', 'c3']),
    );
    expect(assessment.generatorVersion).toBe(STUDY_GENERATOR_VERSION);
  });

  it('retries a chunk once with a compact request and fills any remaining gap', async () => {
    const chapters = longChapters(1, 4);
    const prompts: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = promptFromInit(init);
      prompts.push(prompt);
      const ask = askFromPrompt(prompt);
      const ids = shortIdsFromPrompt(prompt);
      const sourceId =
        ask === 2 ? ids[ids.length - 1] ?? 's1' : ids[0] ?? 's1';
      if (ask === 4) {
        return completionContent([
          mcRecord('Initial question one', sourceId, 1),
          mcRecord('Initial question two', sourceId, 2),
        ]);
      }
      if (ask === 2) {
        expect(prompt).toContain('Write 2 questions');
        return completionContent([
          mcRecord('Compact retry question one', sourceId, 3),
        ]);
      }
      return completionContent([
        mcRecord('Objective fill question one', sourceId, 4),
      ]);
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
      count: 4,
      settings: settings(),
      apiKey: 'sk-test',
      includeCoding: false,
      fetchImpl: fetchMock,
      idSeed: 'retry',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(prompts.map(askFromPrompt)).toEqual([4, 2, 1]);
    expect(materialFromPrompt(prompts[1]).length).toBeLessThan(
      materialFromPrompt(prompts[0]).length,
    );
    expect(prompts[2]).toContain('Never write coding exercises');
    expect(assessment.questions).toHaveLength(4);
    expect(assessment.questions.map((question) => question.prompt)).toEqual([
      'Initial question one',
      'Initial question two',
      'Compact retry question one',
      'Objective fill question one',
    ]);
    const retryQuestion = assessment.questions.find(
      (question) => question.prompt === 'Compact retry question one',
    );
    expect(retryQuestion?.sourceAnchor.paragraphId).toBe('c1p4');
  });

  it('retries malformed coding output and falls back to objective questions', async () => {
    const chapters = [
      chapter('c1', 'Code Basics', 0, [
        para('c1', 'c1p1', 'Functions group reused work under one name.'),
        para(
          'c1',
          'c1p2',
          'def add(a, b):\n    return a + b\n\nprint(add(2, 3))',
          'code',
        ),
        para('c1', 'c1p3', 'Call add and it returns the sum.'),
      ]),
    ];
    const prompts: string[] = [];
    let objectiveCalls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const prompt = promptFromInit(init);
      prompts.push(prompt);
      const ids = shortIdsFromPrompt(prompt);
      if (prompt.includes('Use only the coding question type')) {
        return completionRaw('{"questions":[{"type":"coding"');
      }
      objectiveCalls += 1;
      if (objectiveCalls === 1) {
        return completionContent([
          mcRecord('Objective question one about functions', ids[0], 1),
          mcRecord('Objective question two about code', ids[1], 2),
        ]);
      }
      return completionContent([
        mcRecord('Fallback objective question three', ids[0], 3),
        mcRecord('Fallback objective question four', ids[1], 4),
      ]);
    }) as unknown as typeof fetch;

    const assessment = await generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters,
      targetChapterId: 'c1',
      scope: 'chapter',
      count: 4,
      settings: settings(),
      apiKey: 'sk-test',
      availableLanguages: BROWSER_STUDY_CODING_LANGUAGES,
      fetchImpl: fetchMock,
      idSeed: 'isolation',
    });

    expect(assessment.questions).toHaveLength(4);
    expect(
      assessment.questions.every((question) => question.type !== 'coding'),
    ).toBe(true);
    expect(
      assessment.questions.some((question) => question.type === 'long-answer'),
    ).toBe(false);
    // Objective call once, then three coding attempts (full, compact, focused).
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

  it('cancels all in-flight calls when the signal aborts', async () => {
    const chapters = longChapters(3, 8);
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const abort = () =>
            reject(new DOMException('Aborted', 'AbortError'));
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        }),
    );
    const controller = new AbortController();
    const pending = generateStudyAssessment({
      documentId: 'b1',
      contentHash: 'hash-b1',
      chapters,
      targetChapterId: 'c3',
      scope: 'upToChapter',
      count: 5,
      settings: settings(),
      apiKey: 'sk-test',
      includeCoding: false,
      fetchImpl: fetchMock as unknown as typeof fetch,
      idSeed: 'cancel',
      signal: controller.signal,
    });
    await Promise.resolve();
    expect(fetchMock.mock.calls.length).toBe(2);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(fetchMock.mock.calls.length).toBe(2);
  });
});
