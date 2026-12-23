import type {
  Figure,
  StoredChapter,
  StudyAssessment,
  StudyContextSummary,
  StudyMultipleChoiceQuestion,
  StudyQuestion,
  StudyScope,
  StudySettings,
  StudyShortAnswerQuestion,
  StudySourceAnchor,
  StudyTrueFalseQuestion,
} from '../../types';
import {
  buildStudyContext,
  formatStudyContextForPrompt,
  type StudyContext,
  type StudyContextItem,
} from './context';
import { createIdGenerator, localStudyId, newLocalSeed } from './ids';
import { isRecord } from './json';
import {
  chatCompletion,
  StudyError,
  studyRequestConfig,
  type StudyChatMessage,
} from './provider';

export const STUDY_GENERATOR_VERSION = 'study-foundation-1';

export type StudyGenerationErrorCode =
  | 'malformed-json'
  | 'malformed-response'
  | 'insufficient-questions'
  | 'malformed-feedback';

export class StudyGenerationError extends StudyError {
  constructor(
    code: StudyGenerationErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = 'StudyGenerationError';
  }
}

const SYSTEM_PROMPT =
  'You write chapter-check questions for a reader who has just finished reading a chapter. Reply with a single JSON object and nothing else. Follow the requested shape and rules exactly.';

export function stripJsonFence(content: string): string {
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function buildStudyGenerationMessages(
  context: StudyContext,
  count: number,
): StudyChatMessage[] {
  const material = formatStudyContextForPrompt(context);
  const userPrompt = `Write ${count} questions about the supplied reading material.

Return JSON in exactly this shape:
{
  "questions": [
    {
      "type": "multiple-choice",
      "prompt": "Question text",
      "options": ["First option", "Second option", "Third option", "Fourth option"],
      "correctOptionIndex": 0,
      "explanation": "Why the correct answer is right",
      "commonMistake": "Optional note about a common mistake",
      "sourceParagraphId": "one id in brackets from the material"
    },
    {
      "type": "true-false",
      "prompt": "Statement to judge",
      "correctAnswer": true,
      "explanation": "Why the answer is right",
      "sourceParagraphId": "one id in brackets from the material"
    },
    {
      "type": "short-answer",
      "prompt": "Question that asks the reader to explain or apply an idea",
      "referenceAnswer": "Concise model answer",
      "keyPoints": ["Key point 1", "Key point 2"],
      "explanation": "Why the reference answer is right",
      "sourceParagraphId": "one id in brackets from the material"
    }
  ]
}

Rules:
- Use only these three question types: multiple-choice, true-false, and short-answer. Never write coding exercises, programming tasks, or requests for code.
- Mix the types roughly 40% multiple-choice, 30% true-false, and 30% short-answer.
- Fit the chapter's actual content. For narrative, historical, conceptual, or other non-technical prose, ask about ideas, facts, reasoning, and implications. If the chapter itself contains code or algorithms, you may ask about them using the three types above, but never invent a coding problem when the material has none.
- Every question must include type, prompt, explanation, and sourceParagraphId. sourceParagraphId must be one of the ids shown in brackets in the material below; never invent an id.
- explanation must explain why the correct answer is right (the correct path), in plain language.
- multiple-choice: 2 to 6 short, unique options; correctOptionIndex is zero-based and points to the single correct option.
- true-false: correctAnswer must be true or false. The statement must be clearly true or false from the material.
- short-answer: referenceAnswer is a concise model answer; keyPoints is a small list of 2 to 5 criteria a strong answer should cover. Ask the reader to explain or apply something, not just recall a single word.
- commonMistake is optional: one sentence about a mistake readers often make on this point.
- Keep each question self-contained, in plain language, and avoid trick questions.
- Do not include question ids; they are assigned locally after you answer.

Reading material:
${material}`;

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ];
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function excerptFor(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length <= 280
    ? normalized
    : `${normalized.slice(0, 277)}…`;
}

function anchorFor(item: StudyContextItem): StudySourceAnchor {
  const anchor: StudySourceAnchor = {
    chapterId: item.chapterId,
    chapterTitle: item.chapterTitle,
    paragraphId: item.paragraphId,
    excerpt: excerptFor(item.text),
  };
  if (typeof item.page === 'number' && Number.isFinite(item.page)) {
    anchor.page = item.page;
  }
  return anchor;
}

interface QuestionBaseFields {
  prompt: string;
  explanation: string;
  commonMistake?: string;
  sourceAnchor: StudySourceAnchor;
}

function parseMultipleChoice(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
): StudyMultipleChoiceQuestion | null {
  if (!Array.isArray(record.options)) return null;
  const options: string[] = [];
  for (const rawOption of record.options) {
    const option = nonEmptyString(rawOption);
    if (!option) return null;
    options.push(option);
  }
  if (options.length < 2 || options.length > 6) return null;
  const seen = new Set<string>();
  for (const option of options) {
    const key = option.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
  }
  const index = record.correctOptionIndex;
  if (
    typeof index !== 'number' ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= options.length
  ) {
    return null;
  }
  return {
    id: nextId(),
    type: 'multiple-choice',
    ...base,
    options,
    correctOptionIndex: index,
  };
}

function parseTrueFalse(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
): StudyTrueFalseQuestion | null {
  if (typeof record.correctAnswer !== 'boolean') return null;
  return {
    id: nextId(),
    type: 'true-false',
    ...base,
    correctAnswer: record.correctAnswer,
  };
}

function parseShortAnswer(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
): StudyShortAnswerQuestion | null {
  const referenceAnswer = nonEmptyString(record.referenceAnswer);
  if (!referenceAnswer) return null;
  if (!Array.isArray(record.keyPoints)) return null;
  const keyPoints: string[] = [];
  for (const rawPoint of record.keyPoints) {
    const point = nonEmptyString(rawPoint);
    if (point && !keyPoints.includes(point)) keyPoints.push(point);
  }
  if (keyPoints.length === 0) return null;
  return {
    id: nextId(),
    type: 'short-answer',
    ...base,
    referenceAnswer,
    keyPoints,
  };
}

export interface ParseStudyQuestionsOptions {
  nextQuestionId: () => string;
  limit?: number;
}

export interface ParsedStudyQuestions {
  questions: StudyQuestion[];
  droppedCount: number;
}

/**
 * Validates model output locally. Invalid items are dropped; malformed JSON or
 * fewer than two usable questions raise retryable generation errors.
 */
export function parseStudyQuestions(
  rawContent: string,
  context: StudyContext,
  options: ParseStudyQuestionsOptions,
): ParsedStudyQuestions {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(rawContent));
  } catch {
    throw new StudyGenerationError(
      'malformed-json',
      'The provider returned questions that could not be read. Try again.',
      { retryable: true },
    );
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.questions)) {
    throw new StudyGenerationError(
      'malformed-response',
      'The provider returned questions in an unexpected format. Try again.',
      { retryable: true },
    );
  }

  const itemsById = new Map(context.items.map((item) => [item.id, item]));
  const questions: StudyQuestion[] = [];
  let droppedCount = 0;

  for (const raw of parsed.questions) {
    if (!isRecord(raw)) {
      droppedCount += 1;
      continue;
    }
    const type = raw.type;
    if (
      type !== 'multiple-choice' &&
      type !== 'true-false' &&
      type !== 'short-answer'
    ) {
      droppedCount += 1;
      continue;
    }
    const prompt = nonEmptyString(raw.prompt);
    const explanation = nonEmptyString(raw.explanation);
    const sourceId = nonEmptyString(raw.sourceParagraphId);
    const sourceItem = sourceId ? itemsById.get(sourceId) : undefined;
    if (!prompt || !explanation || !sourceItem) {
      droppedCount += 1;
      continue;
    }
    const commonMistake = nonEmptyString(raw.commonMistake) ?? undefined;
    const base: QuestionBaseFields = {
      prompt,
      explanation,
      sourceAnchor: anchorFor(sourceItem),
      ...(commonMistake ? { commonMistake } : {}),
    };
    const question =
      type === 'multiple-choice'
        ? parseMultipleChoice(raw, base, options.nextQuestionId)
        : type === 'true-false'
          ? parseTrueFalse(raw, base, options.nextQuestionId)
          : parseShortAnswer(raw, base, options.nextQuestionId);
    if (!question) {
      droppedCount += 1;
      continue;
    }
    questions.push(question);
  }

  const limit = options.limit ?? questions.length;
  const limited = questions.slice(0, Math.max(0, limit));
  if (limited.length < 2) {
    throw new StudyGenerationError(
      'insufficient-questions',
      'The provider did not return enough usable questions. Try again.',
      { retryable: true },
    );
  }
  return { questions: limited, droppedCount };
}

export interface GenerateStudyAssessmentInput {
  bookId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures?: Figure[];
  targetChapterId: string;
  scope: StudyScope;
  count: number;
  settings: StudySettings;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
  idSeed?: string;
  charBudget?: number;
}

export async function generateStudyAssessment(
  input: GenerateStudyAssessmentInput,
): Promise<StudyAssessment> {
  const target = input.chapters.find(
    (chapter) => chapter.id === input.targetChapterId,
  );
  if (!target) {
    throw new StudyError(
      'invalid-chapter',
      'That chapter is not available for a chapter check.',
    );
  }
  const count = Math.max(2, Math.min(20, Math.round(input.count) || 5));
  const context = buildStudyContext({
    chapters: input.chapters,
    figures: input.figures,
    targetChapterId: input.targetChapterId,
    scope: input.scope,
    charBudget: input.charBudget,
  });
  const messages = buildStudyGenerationMessages(context, count);
  const completion = await chatCompletion({
    baseUrl: input.settings.providerBaseUrl,
    model: input.settings.model,
    apiKey: input.apiKey,
    messages,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  const seed = input.idSeed ?? newLocalSeed();
  const nextQuestionId = createIdGenerator(seed, 'q');
  const { questions } = parseStudyQuestions(completion.content, context, {
    nextQuestionId,
    limit: count,
  });
  const generator = studyRequestConfig(input.settings);
  const contextSummary: StudyContextSummary = {
    charBudget: context.charBudget,
    includedCharacters: context.includedCharacters,
    includedChapterIds: context.includedChapterIds,
    omittedChapterIds: context.omittedChapterIds,
    omittedEarlierMaterial: context.omittedEarlierMaterial,
    truncated: context.truncated,
  };
  return {
    id: localStudyId('study', seed),
    bookId: input.bookId,
    contentHash: input.contentHash,
    scope: input.scope,
    targetChapterId: input.targetChapterId,
    targetChapterTitle: target.title,
    questions,
    generator,
    generatorVersion: STUDY_GENERATOR_VERSION,
    contextSummary,
    createdAt: input.now ?? Date.now(),
  };
}
