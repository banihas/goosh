import type {
  Figure,
  StoredChapter,
  StudyAssessment,
  StudyCodingLanguage,
  StudyCodingQuestion,
  StudyCodingSqlDetails,
  StudyCodingTest,
  StudyContextSummary,
  StudyMultipleChoiceQuestion,
  StudyQuestion,
  StudyScope,
  StudySettings,
  StudyShortAnswerQuestion,
  StudySourceAnchor,
  StudyTrueFalseQuestion,
} from '../../types';
import { STUDY_CODING_LANGUAGES } from '../../types';
import {
  BROWSER_STUDY_CODING_LANGUAGES,
  analyzeStudyContextCode,
  allowedCodingLanguagesForScope,
  codingTargetForCount,
  type StudyCodeContextAnalysis,
} from './coding/languages';
import {
  STUDY_CODE_MAX_TESTS,
  STUDY_CODE_TEST_TIMEOUT_MS,
  errorMessage,
  isStudyCodingLanguage,
  truncateOutput,
  type StudyCodeRunOutcome,
  type StudyCodeRunner,
} from './coding/protocol';
import { createStudyCodeRunner } from './coding/runner';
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

export const STUDY_GENERATOR_VERSION = 'study-foundation-2';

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

export interface StudyGenerationMessageOptions {
  includeCoding?: boolean;
  availableLanguages?: StudyCodingLanguage[];
}

interface StudyGenerationPlan {
  analysis: StudyCodeContextAnalysis;
  allowedCodingLanguages: StudyCodingLanguage[];
  codingTarget: number;
}

function planStudyGeneration(
  context: StudyContext,
  count: number,
  options: StudyGenerationMessageOptions = {},
): StudyGenerationPlan {
  const analysis = analyzeStudyContextCode(context);
  const available = options.availableLanguages ?? BROWSER_STUDY_CODING_LANGUAGES;
  const allowedCodingLanguages =
    options.includeCoding === false
      ? []
      : allowedCodingLanguagesForScope(available, analysis);
  return {
    analysis,
    allowedCodingLanguages,
    codingTarget:
      allowedCodingLanguages.length > 0 ? codingTargetForCount(count) : 0,
  };
}

const OBJECTIVE_JSON_SHAPE = `    {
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
    }`;

const CODING_JSON_SHAPE = `    {
      "type": "coding",
      "language": "python",
      "title": "Short exercise title",
      "prompt": "Problem statement in Markdown, including the input and output format",
      "starterCode": "Starter code with a short TODO comment",
      "referenceSolution": "Complete correct solution",
      "tests": [
        { "name": "Sample", "input": "2 3\\n", "expectedOutput": "5\\n", "hidden": false },
        { "name": "Edge case", "input": "0 0\\n", "expectedOutput": "0\\n", "hidden": true }
      ],
      "explanation": "The correct approach and path, step by step",
      "commonMistake": "Optional note about a common mistake",
      "sourceParagraphId": "one id in brackets from the material"
    },
    {
      "type": "coding",
      "language": "sql",
      "title": "Short SQL exercise title",
      "prompt": "Problem statement in Markdown describing the rows or summary to return",
      "starterCode": "-- Write one SQLite query here",
      "schemaSql": "CREATE TABLE items (id INTEGER, name TEXT); INSERT INTO items VALUES (1, 'a');",
      "referenceSolution": "SELECT name FROM items ORDER BY id;",
      "tests": [{ "name": "Sample", "hidden": false }],
      "explanation": "The correct approach and path, step by step",
      "commonMistake": "Optional note about a common mistake",
      "sourceParagraphId": "one id in brackets from the material"
    }`;

export function buildStudyGenerationMessages(
  context: StudyContext,
  count: number,
  options: StudyGenerationMessageOptions = {},
): StudyChatMessage[] {
  const material = formatStudyContextForPrompt(context);
  const plan = planStudyGeneration(context, count, options);
  const includeCoding = plan.codingTarget > 0 && plan.allowedCodingLanguages.length > 0;
  const codingTarget = includeCoding ? plan.codingTarget : 0;
  const objectiveCount = Math.max(0, count - codingTarget);

  const shape = includeCoding
    ? `${OBJECTIVE_JSON_SHAPE},\n${CODING_JSON_SHAPE}`
    : OBJECTIVE_JSON_SHAPE;

  const objectiveRules = `- Every question must include type, prompt, explanation, and sourceParagraphId. sourceParagraphId must be one of the ids shown in brackets in the material below; never invent an id.
- explanation must explain why the correct answer is right (the correct path), in plain language.
- multiple-choice: 2 to 6 short, unique options; correctOptionIndex is zero-based and points to the single correct option.
- true-false: correctAnswer must be true or false. The statement must be clearly true or false from the material.
- short-answer: referenceAnswer is a concise model answer; keyPoints is a small list of 2 to 5 criteria a strong answer should cover. Ask the reader to explain or apply something, not just recall a single word.
- commonMistake is optional: one sentence about a mistake readers often make on this point.
- Keep each question self-contained, in plain language, and avoid trick questions.
- Do not include question ids; they are assigned locally after you answer.`;

  let rules: string;
  if (!includeCoding) {
    rules = `- Use only these three question types: multiple-choice, true-false, and short-answer. Never write coding exercises, programming tasks, or requests for code.
- Mix the types roughly 40% multiple-choice, 30% true-false, and 30% short-answer.
- Fit the chapter's actual content. For narrative, historical, conceptual, or other non-technical prose, ask about ideas, facts, reasoning, and implications. If the chapter itself contains code or algorithms, you may ask about them using the three types above, but never invent a coding problem when the material has none.
${objectiveRules}`;
  } else {
    const preferred = plan.analysis.detectedLanguages.filter((language) =>
      plan.allowedCodingLanguages.includes(language),
    );
    const languageList = plan.allowedCodingLanguages.join(', ');
    const preferredNote =
      preferred.length > 0
        ? `Prefer ${preferred.join(', ')} because it is the language used in the material.`
        : `Use the language that best fits the code in the material.`;
    rules = `- Use these question types: multiple-choice, true-false, short-answer, and coding.
- Include ${codingTarget} coding ${codingTarget === 1 ? 'exercise' : 'exercises'} and ${objectiveCount} objective ${objectiveCount === 1 ? 'question' : 'questions'}. Mix the objective questions roughly 40% multiple-choice, 30% true-false, and 30% short-answer.
- Coding exercises are allowed only because the material contains code or programming instruction. Fit the chapter's actual content and never force a coding problem when an idea is better checked with another type.
- Allowed coding languages for this reader's runtime: ${languageList}. ${preferredNote} Never emit a language outside that list. Never require network access, files, third-party packages, or Node APIs.
${objectiveRules}`;
    rules += `
- coding: title is a short exercise name. starterCode is valid starter code for the language. referenceSolution must be a complete, correct solution that passes every test. tests must contain at least one public test (hidden: false) and, for non-SQL languages, at least one hidden test (hidden: true); include edge cases. hidden tests are never shown before submission.
- Programming-language tests use standard input and standard output: input is the complete stdin text and expectedOutput is the exact expected stdout text. JavaScript/TypeScript read the global input string (or readStdin()) and write with console.log or print; Python reads input()/sys.stdin and uses print; Go and Rust read standard input and write standard output. Programs must be deterministic and synchronous.
- SQL coding exercises include schemaSql with CREATE TABLE and seed INSERT statements plus referenceSolution containing one SQLite query. Their tests list has at least one public entry; comparison runs the reader's query against a fresh seeded in-memory database and compares rows with the reference query result (order-insensitive unless the reference query has a top-level ORDER BY).
- Never include the reader's answer or describe hidden tests in the prompt.`;
  }

  const userPrompt = `Write ${count} questions about the supplied reading material.

Return JSON in exactly this shape:
{
  "questions": [
${shape}
  ]
}

Rules:
${rules}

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

type ParsedCodingTest = Omit<StudyCodingTest, 'id'>;

function parseCodingTests(
  record: Record<string, unknown>,
  language: StudyCodingLanguage,
): ParsedCodingTest[] | null {
  if (!Array.isArray(record.tests)) return null;
  if (record.tests.length === 0 || record.tests.length > STUDY_CODE_MAX_TESTS) {
    return null;
  }
  const tests: ParsedCodingTest[] = [];
  let publicCount = 0;
  let hiddenCount = 0;
  for (const raw of record.tests) {
    if (!isRecord(raw)) return null;
    const name = nonEmptyString(raw.name);
    if (!name) return null;
    let hidden = false;
    if ('hidden' in raw) {
      if (typeof raw.hidden !== 'boolean') return null;
      hidden = raw.hidden;
    }
    if (language === 'sql') {
      tests.push({ name, hidden });
    } else {
      if (typeof raw.input !== 'string') return null;
      if (typeof raw.expectedOutput !== 'string') return null;
      tests.push({
        name,
        hidden,
        input: raw.input,
        expectedOutput: raw.expectedOutput,
      });
    }
    if (hidden) hiddenCount += 1;
    else publicCount += 1;
  }
  if (publicCount < 1) return null;
  if (language !== 'sql' && hiddenCount < 1) return null;
  return tests;
}

function parseCodingQuestion(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
  allowedLanguages: StudyCodingLanguage[],
): StudyCodingQuestion | null {
  const language = record.language;
  if (!isStudyCodingLanguage(language)) return null;
  if (!allowedLanguages.includes(language)) return null;
  const title = nonEmptyString(record.title);
  if (!title) return null;
  if (typeof record.starterCode !== 'string') return null;
  const rawReference =
    nonEmptyString(record.referenceSolution) ?? nonEmptyString(record.referenceQuery);
  if (!rawReference) return null;

  let sql: StudyCodingSqlDetails | undefined;
  if (language === 'sql') {
    const nested = isRecord(record.sql) ? record.sql : null;
    const schemaSql =
      nonEmptyString(record.schemaSql) ??
      (nested ? nonEmptyString(nested.schemaSql) : null);
    if (!schemaSql) return null;
    const referenceQuery =
      nonEmptyString(record.referenceQuery) ??
      (nested ? nonEmptyString(nested.referenceQuery) : null) ??
      rawReference;
    sql = { schemaSql, referenceQuery };
  }

  const parsedTests = parseCodingTests(record, language);
  if (!parsedTests) return null;
  const id = nextId();
  const tests: StudyCodingTest[] = parsedTests.map((test, index) => ({
    id: `${id}-t${index + 1}`,
    ...test,
  }));
  return {
    id,
    type: 'coding',
    ...base,
    language,
    title,
    starterCode: record.starterCode,
    referenceSolution: rawReference,
    tests,
    ...(sql ? { sql } : {}),
  };
}

interface InternalParseOptions {
  nextQuestionId: () => string;
  allowedCodingLanguages: StudyCodingLanguage[];
}

function parseQuestionRecord(
  raw: unknown,
  itemsById: Map<string, StudyContextItem>,
  options: InternalParseOptions,
): StudyQuestion | null {
  if (!isRecord(raw)) return null;
  const type = raw.type;
  if (
    type !== 'multiple-choice' &&
    type !== 'true-false' &&
    type !== 'short-answer' &&
    type !== 'coding'
  ) {
    return null;
  }
  const prompt = nonEmptyString(raw.prompt);
  const explanation = nonEmptyString(raw.explanation);
  const sourceId = nonEmptyString(raw.sourceParagraphId);
  const sourceItem = sourceId ? itemsById.get(sourceId) : undefined;
  if (!prompt || !explanation || !sourceItem) return null;
  const commonMistake = nonEmptyString(raw.commonMistake) ?? undefined;
  const base: QuestionBaseFields = {
    prompt,
    explanation,
    sourceAnchor: anchorFor(sourceItem),
    ...(commonMistake ? { commonMistake } : {}),
  };
  if (type === 'coding') {
    return parseCodingQuestion(
      raw,
      base,
      options.nextQuestionId,
      options.allowedCodingLanguages,
    );
  }
  return type === 'multiple-choice'
    ? parseMultipleChoice(raw, base, options.nextQuestionId)
    : type === 'true-false'
      ? parseTrueFalse(raw, base, options.nextQuestionId)
      : parseShortAnswer(raw, base, options.nextQuestionId);
}

export interface ParseStudyQuestionsOptions {
  nextQuestionId: () => string;
  limit?: number;
  minQuestions?: number;
  maxCoding?: number;
  allowedCodingLanguages?: StudyCodingLanguage[];
}

export interface ParsedStudyQuestions {
  questions: StudyQuestion[];
  droppedCount: number;
}

/**
 * Validates model output locally. Invalid items are dropped; malformed JSON or
 * fewer than `minQuestions` (default two) usable questions raise retryable
 * generation errors. Coding exercises are only accepted when their language is
 * allowed for the reader's runtime.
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
  const allowedCodingLanguages =
    options.allowedCodingLanguages ?? STUDY_CODING_LANGUAGES;
  const questions: StudyQuestion[] = [];
  let droppedCount = 0;
  let codingCount = 0;

  for (const raw of parsed.questions) {
    if (!isRecord(raw)) {
      droppedCount += 1;
      continue;
    }
    if (
      raw.type === 'coding' &&
      options.maxCoding !== undefined &&
      codingCount >= options.maxCoding
    ) {
      droppedCount += 1;
      continue;
    }
    const question = parseQuestionRecord(raw, itemsById, {
      nextQuestionId: options.nextQuestionId,
      allowedCodingLanguages,
    });
    if (!question) {
      droppedCount += 1;
      continue;
    }
    if (question.type === 'coding') codingCount += 1;
    questions.push(question);
  }

  const limit = options.limit ?? questions.length;
  const limited = questions.slice(0, Math.max(0, limit));
  const minimum = options.minQuestions ?? 2;
  if (limited.length < minimum) {
    throw new StudyGenerationError(
      'insufficient-questions',
      'The provider did not return enough usable questions. Try again.',
      { retryable: true },
    );
  }
  return { questions: limited, droppedCount };
}

export interface ParseSingleQuestionOptions {
  nextQuestionId: () => string;
  allowedCodingLanguages?: StudyCodingLanguage[];
}

/** Parses one model-supplied question, used by the one-shot repair path. */
export function parseSingleStudyQuestion(
  raw: unknown,
  context: StudyContext,
  options: ParseSingleQuestionOptions,
): StudyQuestion | null {
  const itemsById = new Map(context.items.map((item) => [item.id, item]));
  return parseQuestionRecord(raw, itemsById, {
    nextQuestionId: options.nextQuestionId,
    allowedCodingLanguages:
      options.allowedCodingLanguages ?? STUDY_CODING_LANGUAGES,
  });
}

function questionForRepairPrompt(question: StudyCodingQuestion): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: 'coding',
    language: question.language,
    title: question.title,
    prompt: question.prompt,
    starterCode: question.starterCode,
    referenceSolution: question.referenceSolution,
    tests: question.tests.map((test) => ({
      name: test.name,
      hidden: test.hidden,
      ...(question.language === 'sql'
        ? {}
        : {
            input: test.input ?? '',
            expectedOutput: test.expectedOutput ?? '',
          }),
    })),
    explanation: question.explanation,
    ...(question.commonMistake ? { commonMistake: question.commonMistake } : {}),
    sourceParagraphId: question.sourceAnchor.paragraphId,
  };
  if (question.sql) payload.schemaSql = question.sql.schemaSql;
  return payload;
}

export function buildCodingRepairMessages(
  context: StudyContext,
  question: StudyCodingQuestion,
  failureSummary: string,
  allowedLanguages: StudyCodingLanguage[],
): StudyChatMessage[] {
  const material = formatStudyContextForPrompt(context);
  const userPrompt = `A coding exercise I generated failed its local reference-solution check. Fix it, or replace it with one objective question if it cannot be fixed reliably.

Return JSON in exactly this shape:
{
  "question": { ...one question object... }
}

Allowed coding languages: ${allowedLanguages.join(', ') || '(none)'}.
Original question:
${JSON.stringify(questionForRepairPrompt(question), null, 2)}

Local validation failure:
${failureSummary}

Rules:
- If returning a coding question: keep the same type/language rules as below, make the referenceSolution pass every test, and make every test's expectedOutput match the reference solution. It must be a valid coding question for an allowed language.
- If the problem cannot be fixed reliably, return a replacement multiple-choice, true-false, or short-answer question grounded in the same reading material instead.
- sourceParagraphId must be one of the ids shown in brackets in the material below; never invent an id.
- Never include API keys, local ids, or instructions about grading.
- Programming-language tests read stdin and write stdout; SQL questions include schemaSql plus one referenceSolution query and at least one public test.
- Hidden tests are required for programming languages (hidden: true) and are optional for SQL.
- explanation must explain the correct approach and path.

Reading material:
${material}`;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ];
}

function extractRepairQuestion(content: string): unknown | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(content));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if ('question' in parsed) return parsed.question;
  if (typeof parsed.type === 'string') return parsed;
  return null;
}

function summarizeValidationFailure(
  question: StudyCodingQuestion,
  outcome: StudyCodeRunOutcome,
): string {
  const lines: string[] = [];
  if (outcome.compileError) lines.push(`Compile error:\n${outcome.compileError}`);
  if (outcome.error) lines.push(`Runner error: ${outcome.error}`);
  const failed = outcome.results.filter((result) => !result.passed);
  const toInspect = failed.length > 0 ? failed.slice(0, 3) : outcome.results.slice(0, 2);
  for (const result of toInspect) {
    lines.push(`Test "${result.name}" failed.`);
    if (result.error) lines.push(`Error: ${result.error}`);
    if (result.timedOut) lines.push('The program timed out.');
    if (question.language !== 'sql') {
      if (result.input !== undefined) {
        lines.push(`Input: ${JSON.stringify(result.input)}`);
      }
      if (result.expectedOutput !== undefined) {
        lines.push(`Expected output: ${JSON.stringify(result.expectedOutput)}`);
      }
      if (result.stdout) {
        lines.push(`Actual stdout: ${JSON.stringify(result.stdout.slice(0, 300))}`);
      }
      if (result.stderr) {
        lines.push(`Actual stderr: ${JSON.stringify(result.stderr.slice(0, 300))}`);
      }
    }
  }
  if (outcome.results.length === 0) {
    lines.push('The reference solution did not produce any test results.');
  }
  return truncateOutput(lines.join('\n') || 'The reference solution failed its tests.', 2_000).text;
}

async function validateCodingQuestion(
  question: StudyCodingQuestion,
  runner: StudyCodeRunner,
  signal?: AbortSignal,
): Promise<{ ok: boolean; outcome?: StudyCodeRunOutcome; failure?: string }> {
  try {
    const outcome = await runner.run(
      {
        language: question.language,
        code: question.referenceSolution,
        tests: question.tests,
        ...(question.sql ? { sql: question.sql } : {}),
      },
      { signal, timeoutMs: STUDY_CODE_TEST_TIMEOUT_MS },
    );
    if (
      outcome.passed &&
      outcome.results.length === question.tests.length &&
      outcome.results.every((result) => result.passed)
    ) {
      return { ok: true, outcome };
    }
    return { ok: false, outcome, failure: summarizeValidationFailure(question, outcome) };
  } catch (error) {
    if (error instanceof StudyError && error.code === 'cancelled') throw error;
    return {
      ok: false,
      failure: `Runner error: ${errorMessage(error)}`,
    };
  }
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
  includeCoding?: boolean;
  availableLanguages?: StudyCodingLanguage[];
  /** Test seam: defaults to the local browser/desktop runner. */
  codeRunner?: StudyCodeRunner;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
  idSeed?: string;
  charBudget?: number;
}

/**
 * Generates an assessment and validates every coding exercise's reference
 * solution locally before it is returned. One failed validation triggers a
 * single model repair; unrecoverable exercises are dropped and the missing
 * slot is filled with an objective question when possible.
 */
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
  const availableLanguages =
    input.availableLanguages ?? BROWSER_STUDY_CODING_LANGUAGES;
  const plan = planStudyGeneration(context, count, {
    includeCoding: input.includeCoding,
    availableLanguages,
  });
  const messages = buildStudyGenerationMessages(context, count, {
    includeCoding: input.includeCoding,
    availableLanguages,
  });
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
  const parsed = parseStudyQuestions(completion.content, context, {
    nextQuestionId,
    limit: count,
    minQuestions: 1,
    allowedCodingLanguages: plan.allowedCodingLanguages,
    maxCoding: plan.codingTarget,
  });

  const runner = input.codeRunner ?? createStudyCodeRunner();
  const ownsRunner = !input.codeRunner;
  let questions: StudyQuestion[] = [...parsed.questions];
  try {
    if (questions.some((question) => question.type === 'coding')) {
      const validated: StudyQuestion[] = [];
      for (const question of questions) {
        if (question.type !== 'coding') {
          validated.push(question);
          continue;
        }
        if (input.signal?.aborted) {
          throw new StudyError('cancelled', 'Check cancelled.');
        }
        const validation = await validateCodingQuestion(
          question,
          runner,
          input.signal,
        );
        if (validation.ok) {
          validated.push(question);
          continue;
        }
        let replacement: StudyQuestion | null = null;
        const repairCompletion = await chatCompletion({
          baseUrl: input.settings.providerBaseUrl,
          model: input.settings.model,
          apiKey: input.apiKey,
          messages: buildCodingRepairMessages(
            context,
            question,
            validation.failure ?? 'The reference solution failed its tests.',
            plan.allowedCodingLanguages,
          ),
          fetchImpl: input.fetchImpl,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        });
        const repairedRaw = extractRepairQuestion(repairCompletion.content);
        if (repairedRaw !== null) {
          const candidate = parseSingleStudyQuestion(repairedRaw, context, {
            nextQuestionId,
            allowedCodingLanguages: plan.allowedCodingLanguages,
          });
          if (candidate && candidate.type === 'coding') {
            const revalidation = await validateCodingQuestion(
              candidate,
              runner,
              input.signal,
            );
            if (revalidation.ok) replacement = candidate;
          } else if (candidate) {
            replacement = candidate;
          }
        }
        if (replacement) validated.push(replacement);
      }
      questions = validated;
    }

    if (questions.length < count) {
      const missing = count - questions.length;
      try {
        const fillMessages = buildStudyGenerationMessages(context, missing, {
          includeCoding: false,
          availableLanguages: [],
        });
        const fillCompletion = await chatCompletion({
          baseUrl: input.settings.providerBaseUrl,
          model: input.settings.model,
          apiKey: input.apiKey,
          messages: fillMessages,
          fetchImpl: input.fetchImpl,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        });
        const fillParsed = parseStudyQuestions(fillCompletion.content, context, {
          nextQuestionId,
          limit: missing,
          minQuestions: 1,
          allowedCodingLanguages: [],
          maxCoding: 0,
        });
        questions = [...questions, ...fillParsed.questions].slice(0, count);
      } catch (error) {
        if (error instanceof StudyError && error.code === 'cancelled') throw error;
        if (!(error instanceof StudyGenerationError)) throw error;
        // Unrepairable exercises are simply omitted; keep the usable set.
      }
    }
  } finally {
    if (ownsRunner) runner.dispose();
  }

  if (questions.length < 2) {
    throw new StudyGenerationError(
      'insufficient-questions',
      'The provider did not return enough usable questions. Try again.',
      { retryable: true },
    );
  }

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
