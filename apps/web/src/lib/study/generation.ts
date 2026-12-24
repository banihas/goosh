import { Effect, Ref } from 'effect';
import type {
  Figure,
  StoredChapter,
  StudyAssessment,
  TocEntry,
  StudyCodingLanguage,
  StudyCodingQuestion,
  StudyCodingSqlDetails,
  StudyCodingTest,
  StudyContextSummary,
  StudyLongAnswerQuestion,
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
  textLooksLikeCode,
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
  excerptStudyContext,
  formatStudyContextForPrompt,
  subsetStudyContext,
  type StudyContext,
  type StudyContextItem,
} from './context';
import {
  assignStudyQuestionIds,
  chunkStudyContext,
  dedupeStudyQuestions,
  distributeCodingAsks,
  distributeObjectiveAsks,
  selectBalancedStudyQuestions,
  STUDY_CALL_MATERIAL_CHAR_BUDGET,
} from './chunks';
import { createIdGenerator, localStudyId, newLocalSeed } from './ids';
import { isStudyableChapter } from './material';
import { isRecord } from './json';
import { studySectionRange } from './targets';
import {
  exerciseParagraphIds,
  exercisesForChunk,
  extractBookExercises,
  formatBookExercisesForPrompt,
  type BookExercise,
} from './exercises';
import { BrowserServices, runBrowserEffect } from '../effect/runtime';
import { transientRetry } from '../effect/retry';
import {
  chatCompletionEffect,
  StudyError,
  studyRequestConfig,
  type StudyChatMessage,
} from './provider';

export const STUDY_GENERATOR_VERSION = 'study-foundation-3';

export type StudyGenerationErrorCode =
  | 'malformed-json'
  | 'malformed-response'
  | 'insufficient-questions'
  | 'malformed-feedback';

export class StudyGenerationError extends StudyError {
  readonly details?: unknown;

  constructor(
    code: StudyGenerationErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown; details?: unknown } = {},
  ) {
    super(code, message, options);
    this.name = 'StudyGenerationError';
    this.details = options.details;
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
  /** Generate only coding exercises, used to isolate coding output. */
  codingOnly?: boolean;
  /** Use a compact even excerpt of the material (for retries). */
  materialExcerptCharacters?: number;
  /** Extra instruction for one chunk of a larger reading assignment. */
  partNote?: string;
  /** In-book exercises (and their book solutions) to use as primary source. */
  exercises?: BookExercise[];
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
  if (options.codingOnly) {
    const allowedCodingLanguages = [...new Set(available)];
    return {
      analysis,
      allowedCodingLanguages,
      codingTarget: allowedCodingLanguages.length > 0 ? count : 0,
    };
  }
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
    },
    {
      "type": "long-answer",
      "prompt": "Extended-response question that asks the reader to explain, compare, analyze, or synthesize ideas",
      "referenceAnswer": "Fuller model answer written as a short paragraph",
      "keyPoints": ["Criterion 1", "Criterion 2", "Criterion 3"],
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
  const promptContext =
    options.materialExcerptCharacters !== undefined
      ? excerptStudyContext(context, options.materialExcerptCharacters)
      : context;
  const material = formatStudyContextForPrompt(promptContext);
  const plan = planStudyGeneration(promptContext, count, options);
  const suppliedExercises = options.exercises ?? [];
  const exerciseBlock = formatBookExercisesForPrompt(suppliedExercises);
  const exerciseRules =
    suppliedExercises.length > 0
      ? `- Document exercises are listed below. Use them as the PRIMARY question source: adapt the supplied book exercises into questions first, before synthesizing questions from other passages.
- For each supplied book exercise, use its bracketed citation id (for example [s7]) as sourceParagraphId so the source anchor stays on the exercise paragraph.
- Match the question type to the exercise: code-bearing exercises become coding exercises when coding is allowed and a runtime language fits; otherwise adapt code-bearing exercises into objective questions about the code. Non-code exercises become multiple-choice, true-false, short-answer, or long-answer to fit the material.
- When a book solution is supplied for an exercise, use it as the reference answer, reference solution, and explanation rather than inventing a different one. If only part is supplied, preserve its substance and fill the requested shape fields.
- If there are fewer book exercises than requested questions, fill the remaining slots with questions from the reading material. Never duplicate an exercise.
`
      : '';
  const codingOnly = options.codingOnly === true;
  const includeCoding =
    !codingOnly &&
    plan.codingTarget > 0 &&
    plan.allowedCodingLanguages.length > 0;
  const codingTarget = includeCoding ? plan.codingTarget : 0;
  const objectiveCount = codingOnly ? 0 : Math.max(0, count - codingTarget);

  const shape = codingOnly
    ? CODING_JSON_SHAPE
    : includeCoding
      ? `${CODING_JSON_SHAPE},\n${OBJECTIVE_JSON_SHAPE}`
      : OBJECTIVE_JSON_SHAPE;

  const objectiveRules = `- Every question must include type, prompt, explanation, and sourceParagraphId. sourceParagraphId must be one of the short ids shown in brackets in the material below (for example s1). The citation legend maps each short id to its real paragraph or figure id. Never invent an id, and return the short id rather than the real paragraph id.
- explanation must explain why the correct answer is right (the correct path), in plain language.
- multiple-choice: 2 to 6 short, unique options; correctOptionIndex is zero-based and points to the single correct option.
- true-false: correctAnswer must be true or false. The statement must be clearly true or false from the material.
- short-answer: referenceAnswer is a concise model answer; keyPoints is a small list of 2 to 5 criteria a strong answer should cover. Ask the reader to explain or apply something, not just recall a single word.
- long-answer: an extended-response question that asks the reader to explain, compare, analyze, synthesize, or argue using the material. referenceAnswer is a fuller model paragraph; keyPoints is a rubric list of 3 to 6 criteria a strong answer should cover. Use long-answer when the material calls for sustained reasoning rather than a one-sentence or single-word response.
- commonMistake is optional: one sentence about a mistake readers often make on this point.
- Keep each question self-contained, in plain language, and avoid trick questions.
- When the supplied material covers more than one chapter, spread the questions across those chapters.
- Build questions around the major ideas of the material. When an "Author-stated objectives and key takeaways" list is supplied, treat it as the question blueprint: cover each listed objective proportionally across the requested questions (at least one question per objective when there are enough questions), and avoid trivia, preliminaries, or non-instructional matter.
- Adapt the questions to the content: for narrative, historical, conceptual, or other non-code material, ask about ideas, facts, reasoning, and implications instead of forcing programming tasks.
- Do not include question ids; they are assigned locally after you answer.
${exerciseRules}`;

  const preferred = codingOnly
    ? plan.allowedCodingLanguages
    : plan.analysis.detectedLanguages.filter((language) =>
        plan.allowedCodingLanguages.includes(language),
      );
  const languageList = plan.allowedCodingLanguages.join(', ');
  const preferredNote =
    preferred.length > 0
      ? `Prefer ${preferred.join(', ')} in that order because that is the language used in the material's code; never switch to an unrelated language.`
      : `Use the language that best fits the code in the material.`;
  const codingRules = `- coding: title is a short exercise name. The exercise language must be one of the allowed coding languages and must match the language of the material's code. starterCode is valid starter code for the language. referenceSolution must be a complete, correct solution that passes every test. tests must contain at least one public test (hidden: false) and, for non-SQL languages, at least one hidden test (hidden: true); include edge cases. hidden tests are never shown before submission.
- Programming-language tests use standard input and standard output: input is the complete stdin text and expectedOutput is the exact expected stdout text. JavaScript/TypeScript read the global input string (or readStdin()) and write with console.log or print; Python reads input()/sys.stdin and uses print; Go and Rust read standard input and write standard output. Programs must be deterministic and synchronous.
- SQL coding exercises include schemaSql with CREATE TABLE and seed INSERT statements plus referenceSolution containing one SQLite query. Their tests list has at least one public entry; comparison runs the reader's query against a fresh seeded in-memory database and compares rows with the reference query result (order-insensitive unless the reference query has a top-level ORDER BY).
- Never include the reader's answer or describe hidden tests in the prompt.`;

  let rules: string;
  if (codingOnly) {
    rules = `- Use only the coding question type. Every question must be a coding exercise; do not write multiple-choice, true-false, short-answer, or long-answer questions.
- Include ${count} coding ${count === 1 ? 'exercise' : 'exercises'}.
- Every question must include type, prompt, explanation, and sourceParagraphId. sourceParagraphId must be one of the short ids shown in brackets in the material below (for example s1). The citation legend maps each short id to its real paragraph or figure id. Never invent an id, and return the short id rather than the real paragraph id.
- Fit the material's actual code or programming instruction, and its stated objectives or key takeaways when listed. Never force a coding problem when the material has no useful code; if it cannot support a good exercise, return an empty questions array.
- Allowed coding languages for this reader's runtime: ${languageList}. ${preferredNote} Never emit a language outside that list. Never require network access, files, third-party packages, or Node APIs.
${codingRules}
${exerciseRules}`;
  } else if (!includeCoding) {
    rules = `- Use only these four question types: multiple-choice, true-false, short-answer, and long-answer. Never write coding exercises, programming tasks, or requests for code.
- Choose a mix of the four types adapted to the material and vary the types across the check. As a starting point, mix roughly 40% multiple-choice, 25% true-false, 20% short-answer, and 15% long-answer, adjusting to fit the material. Use multiple-choice and true-false for focused recall or discrimination, short-answer for brief explanation or application, and long-answer for extended explanation, comparison, analysis, or synthesis. Do not force every question into one type.
- Fit the chapter's actual content. For narrative, historical, conceptual, or other non-technical prose, ask about ideas, facts, reasoning, and implications. If the chapter itself contains code or algorithms, you may ask about them using the four types above, but never invent a coding problem when the material has none.
${objectiveRules}`;
  } else {
    rules = `- Use these question types: coding, multiple-choice, true-false, short-answer, and long-answer. Hands-on coding is the priority for this code-bearing material; put the coding exercises first, then the objective questions.
- Include ${codingTarget} coding ${codingTarget === 1 ? 'exercise' : 'exercises'} and ${objectiveCount} objective ${objectiveCount === 1 ? 'question' : 'questions'}. Choose a mix of multiple-choice, true-false, short-answer, and long-answer adapted to the material and vary them across the objective slots (as a starting point, roughly 40% multiple-choice, 25% true-false, 20% short-answer, and 15% long-answer).
- Coding exercises are included because the material contains code or programming instruction. Fit the material's actual code and use the remaining objective slots to cover its stated objectives and key takeaways when listed. Never force a coding problem when an idea is better checked with another type.
- Allowed coding languages for this reader's runtime: ${languageList}. ${preferredNote} Never emit a language outside that list. Never require network access, files, third-party packages, or Node APIs.
${objectiveRules}
${codingRules}`;
  }

  const partNote = options.partNote ? `\n${options.partNote.trim()}\n` : '';
  const exerciseSection = exerciseBlock
    ? `\n${exerciseBlock}\n`
    : '';
  const userPrompt = `Write ${count} questions about the supplied reading material.${partNote}
Return JSON in exactly this shape:
{
  "questions": [
${shape}
  ]
}

Rules:
${rules}
${exerciseSection}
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

function parseWrittenResponse(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
  type: 'short-answer' | 'long-answer',
): StudyShortAnswerQuestion | StudyLongAnswerQuestion | null {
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
    type,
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
  const rawTests = Array.isArray(record.tests)
    ? record.tests
    : Array.isArray(record.testCases)
      ? record.testCases
      : null;
  if (!rawTests || rawTests.length === 0 || rawTests.length > STUDY_CODE_MAX_TESTS) {
    return null;
  }
  const tests: ParsedCodingTest[] = [];
  let publicCount = 0;
  rawTests.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const name = nonEmptyString(raw.name) ?? `Test ${index + 1}`;
    const hidden = raw.hidden === true;
    if (language === 'sql') {
      tests.push({ name, hidden });
    } else {
      const rawInput = raw.input ?? raw.stdin;
      const rawOutput = raw.expectedOutput ?? raw.expected ?? raw.output;
      if (rawInput !== undefined && typeof rawInput !== 'string') return;
      if (typeof rawOutput !== 'string') return;
      tests.push({
        name,
        hidden,
        input: typeof rawInput === 'string' ? rawInput : '',
        expectedOutput: rawOutput,
      });
    }
    if (!hidden) publicCount += 1;
  });
  if (tests.length === 0 || publicCount < 1) return null;
  return tests;
}

const CODING_LANGUAGE_ALIASES: Record<string, StudyCodingLanguage> = {
  js: 'javascript',
  node: 'javascript',
  nodejs: 'javascript',
  ts: 'typescript',
  py: 'python',
  python3: 'python',
  sqlite: 'sql',
  golang: 'go',
  rs: 'rust',
};

function parseCodingLanguage(value: unknown): StudyCodingLanguage | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (isStudyCodingLanguage(normalized)) return normalized;
  return CODING_LANGUAGE_ALIASES[normalized] ?? null;
}

function parseCodingQuestion(
  record: Record<string, unknown>,
  base: QuestionBaseFields,
  nextId: () => string,
  allowedLanguages: StudyCodingLanguage[],
): StudyCodingQuestion | null {
  let language = parseCodingLanguage(record.language);
  if (!language) return null;
  if (language === 'javascript') {
    const tsIndex = allowedLanguages.indexOf('typescript');
    const jsIndex = allowedLanguages.indexOf('javascript');
    // TypeScript is a superset of JavaScript: when TypeScript is the
    // preferred language for the material, keep the exercise in TypeScript.
    if (tsIndex >= 0 && (jsIndex < 0 || tsIndex < jsIndex)) {
      language = 'typescript';
    }
  }
  if (!allowedLanguages.includes(language)) return null;
  const title =
    nonEmptyString(record.title) ??
    nonEmptyString(base.prompt.split(/\r?\n/)[0]) ??
    'Coding exercise';
  const starterCode =
    typeof record.starterCode === 'string' ? record.starterCode : '';
  const rawReference =
    nonEmptyString(record.referenceSolution) ??
    nonEmptyString(record.referenceQuery) ??
    nonEmptyString(record.solution);
  if (!rawReference) return null;

  let sql: StudyCodingSqlDetails | undefined;
  if (language === 'sql') {
    const nested = isRecord(record.sql) ? record.sql : null;
    const schemaSql =
      nonEmptyString(record.schemaSql) ??
      nonEmptyString(record.schema) ??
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
    starterCode,
    referenceSolution: rawReference,
    tests,
    ...(sql ? { sql } : {}),
  };
}

interface InternalParseOptions {
  nextQuestionId: () => string;
  allowedCodingLanguages: StudyCodingLanguage[];
}

export type StudyQuestionDropReason =
  | 'invalid-record'
  | 'unsupported-type'
  | 'missing-prompt'
  | 'missing-explanation'
  | 'missing-source'
  | 'unknown-source'
  | 'max-coding'
  | 'invalid-question';

export interface StudyDroppedQuestion {
  index: number;
  reason: StudyQuestionDropReason;
  type?: string;
  sourceParagraphId?: string;
}

interface StudyItemLookup {
  byShortId: Map<string, StudyContextItem>;
  byRealId: Map<string, StudyContextItem>;
}

function buildItemLookup(context: StudyContext): StudyItemLookup {
  const byShortId = new Map(context.items.map((item) => [item.id, item]));
  const byRealId = new Map<string, StudyContextItem>();
  for (const item of context.items) {
    if (!byRealId.has(item.sourceId)) byRealId.set(item.sourceId, item);
    if (item.kind !== 'figure-caption' && !byRealId.has(item.paragraphId)) {
      byRealId.set(item.paragraphId, item);
    }
  }
  return { byShortId, byRealId };
}

function resolveSourceItem(
  rawId: string | null,
  lookup: StudyItemLookup,
): StudyContextItem | undefined {
  if (!rawId) return undefined;
  const normalized = rawId.replace(/^\[(.*)\]$/s, '$1').trim();
  if (!normalized) return undefined;
  return lookup.byShortId.get(normalized) ?? lookup.byRealId.get(normalized);
}

interface QuestionParseResult {
  question: StudyQuestion | null;
  reason?: StudyQuestionDropReason;
  type?: string;
  sourceParagraphId?: string;
}

function parseQuestionRecord(
  raw: unknown,
  lookup: StudyItemLookup,
  options: InternalParseOptions,
): QuestionParseResult {
  if (!isRecord(raw)) return { question: null, reason: 'invalid-record' };
  const rawType = typeof raw.type === 'string' ? raw.type : undefined;
  if (
    raw.type !== 'multiple-choice' &&
    raw.type !== 'true-false' &&
    raw.type !== 'short-answer' &&
    raw.type !== 'long-answer' &&
    raw.type !== 'coding'
  ) {
    return {
      question: null,
      reason: 'unsupported-type',
      ...(rawType ? { type: rawType } : {}),
    };
  }
  const sourceText =
    typeof raw.sourceParagraphId === 'string'
      ? raw.sourceParagraphId.trim()
      : undefined;
  const diagnosticBase = {
    type: raw.type,
    ...(sourceText ? { sourceParagraphId: sourceText } : {}),
  };
  const prompt = nonEmptyString(raw.prompt);
  if (!prompt) {
    return { question: null, reason: 'missing-prompt', ...diagnosticBase };
  }
  const explanation = nonEmptyString(raw.explanation);
  if (!explanation) {
    return { question: null, reason: 'missing-explanation', ...diagnosticBase };
  }
  if (!sourceText) {
    return { question: null, reason: 'missing-source', ...diagnosticBase };
  }
  const sourceItem = resolveSourceItem(sourceText, lookup);
  if (!sourceItem) {
    return { question: null, reason: 'unknown-source', ...diagnosticBase };
  }
  const commonMistake = nonEmptyString(raw.commonMistake) ?? undefined;
  const base: QuestionBaseFields = {
    prompt,
    explanation,
    sourceAnchor: anchorFor(sourceItem),
    ...(commonMistake ? { commonMistake } : {}),
  };
  const question =
    raw.type === 'coding'
      ? parseCodingQuestion(
          raw,
          base,
          options.nextQuestionId,
          options.allowedCodingLanguages,
        )
      : raw.type === 'multiple-choice'
        ? parseMultipleChoice(raw, base, options.nextQuestionId)
        : raw.type === 'true-false'
          ? parseTrueFalse(raw, base, options.nextQuestionId)
          : parseWrittenResponse(raw, base, options.nextQuestionId, raw.type);
  if (!question) {
    return { question: null, reason: 'invalid-question', ...diagnosticBase };
  }
  return { question };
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
  dropped: StudyDroppedQuestion[];
}

/**
 * Validates model output locally. Invalid items are dropped with diagnostics;
 * malformed JSON or fewer than `minQuestions` (default two) usable questions
 * raise retryable generation errors. Coding exercises are only accepted when
 * their language is allowed for the reader's runtime.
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

  const lookup = buildItemLookup(context);
  const allowedCodingLanguages =
    options.allowedCodingLanguages ?? STUDY_CODING_LANGUAGES;
  const questions: StudyQuestion[] = [];
  const dropped: StudyDroppedQuestion[] = [];
  let codingCount = 0;

  parsed.questions.forEach((raw, index) => {
    if (!isRecord(raw)) {
      dropped.push({ index, reason: 'invalid-record' });
      return;
    }
    const sourceText =
      typeof raw.sourceParagraphId === 'string'
        ? raw.sourceParagraphId.trim()
        : undefined;
    if (
      raw.type === 'coding' &&
      options.maxCoding !== undefined &&
      codingCount >= options.maxCoding
    ) {
      dropped.push({
        index,
        reason: 'max-coding',
        type: 'coding',
        ...(sourceText ? { sourceParagraphId: sourceText } : {}),
      });
      return;
    }
    const result = parseQuestionRecord(raw, lookup, {
      nextQuestionId: options.nextQuestionId,
      allowedCodingLanguages,
    });
    if (!result.question) {
      dropped.push({
        index,
        reason: result.reason ?? 'invalid-question',
        ...(result.type ? { type: result.type } : {}),
        ...(result.sourceParagraphId
          ? { sourceParagraphId: result.sourceParagraphId }
          : {}),
      });
      return;
    }
    if (result.question.type === 'coding') codingCount += 1;
    questions.push(result.question);
  });

  const limit = options.limit ?? questions.length;
  const limited = questions.slice(0, Math.max(0, limit));
  const minimum = options.minQuestions ?? 2;
  if (limited.length < minimum) {
    throw new StudyGenerationError(
      'insufficient-questions',
      'The provider did not return enough usable questions. Try again.',
      {
        retryable: true,
        details: {
          dropped,
          returned: parsed.questions.length,
          usable: limited.length,
        },
      },
    );
  }
  return { questions: limited, droppedCount: dropped.length, dropped };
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
  const lookup = buildItemLookup(context);
  return parseQuestionRecord(raw, lookup, {
    nextQuestionId: options.nextQuestionId,
    allowedCodingLanguages:
      options.allowedCodingLanguages ?? STUDY_CODING_LANGUAGES,
  }).question;
}

function questionForRepairPrompt(
  question: StudyCodingQuestion,
  context: StudyContext,
): Record<string, unknown> {
  const matchingItem = context.items.find(
    (item) =>
      item.chapterId === question.sourceAnchor.chapterId &&
      item.paragraphId === question.sourceAnchor.paragraphId,
  );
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
    sourceParagraphId: matchingItem?.id ?? question.sourceAnchor.paragraphId,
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
${JSON.stringify(questionForRepairPrompt(question, context), null, 2)}

Local validation failure:
${failureSummary}

Rules:
- If returning a coding question: keep the same language (${question.language}) when it is allowed; otherwise use the first allowed language that matches the material's code. Never switch to an unrelated language. Make the referenceSolution pass every test, and make every test's expectedOutput match the reference solution. It must be a valid coding question for an allowed language.
- If the problem cannot be fixed reliably, return a replacement multiple-choice, true-false, short-answer, or long-answer question grounded in the same reading material instead.
- sourceParagraphId must be one of the short ids shown in brackets in the material below (for example s1); the citation legend maps it to the real source. Never invent an id.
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

function validateCodingQuestion(
  question: StudyCodingQuestion,
  runner: StudyCodeRunner,
): Effect.Effect<
  { ok: boolean; outcome?: StudyCodeRunOutcome; failure?: string },
  StudyError
> {
  return Effect.tryPromise({
    try: (signal) =>
      runner.run(
        {
          language: question.language,
          code: question.referenceSolution,
          tests: question.tests,
          ...(question.sql ? { sql: question.sql } : {}),
        },
        { signal, timeoutMs: STUDY_CODE_TEST_TIMEOUT_MS },
      ),
    catch: (cause) => cause,
  }).pipe(
    Effect.map((outcome) => {
      if (
        outcome.passed &&
        outcome.results.length === question.tests.length &&
        outcome.results.every((result) => result.passed)
      ) {
        return { ok: true, outcome };
      }
      return {
        ok: false,
        outcome,
        failure: summarizeValidationFailure(question, outcome),
      };
    }),
    Effect.catch((error: unknown) => {
      if (error instanceof StudyError && error.code === 'cancelled') {
        return Effect.fail(error);
      }
      return Effect.succeed({
        ok: false,
        failure: `Runner error: ${errorMessage(error)}`,
      });
    }),
  );
}

export interface GenerateStudyAssessmentInput {
  documentId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures?: Figure[];
  /** Optional book TOC used to resolve section targets and heading levels. */
  toc?: TocEntry[];
  targetChapterId: string;
  /** Optional section anchor inside the target chapter. */
  targetParagraphId?: string;
  targetTitle?: string;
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

const STUDY_CALL_CONCURRENCY = 2;
const STUDY_RETRY_MAX_QUESTIONS = 2;
const STUDY_RETRY_MATERIAL_CHARS = 3_000;

interface StudyCallPlan {
  key: string;
  kind: 'objective' | 'coding';
  context: StudyContext;
  ask: number;
  allowedCodingLanguages: StudyCodingLanguage[];
  exercises: BookExercise[];
  partNote?: string;
}

interface StudyCallOutcome {
  plan: StudyCallPlan;
  questions: StudyQuestion[];
  dropped: StudyDroppedQuestion[];
  error?: StudyError;
}

function compactAskFor(ask: number): number {
  if (ask <= 1) return 1;
  return Math.max(1, Math.min(STUDY_RETRY_MAX_QUESTIONS, Math.floor(ask / 2)));
}

function buildCallMessages(
  plan: StudyCallPlan,
  ask: number,
  compact: boolean,
): StudyChatMessage[] {
  const options: StudyGenerationMessageOptions =
    plan.kind === 'coding'
      ? {
          includeCoding: true,
          codingOnly: true,
          availableLanguages: plan.allowedCodingLanguages,
        }
      : { includeCoding: false, availableLanguages: [] };
  if (compact) {
    options.materialExcerptCharacters = Math.max(
      300,
      Math.min(
        STUDY_RETRY_MATERIAL_CHARS,
        Math.floor(plan.context.includedCharacters / 2),
      ),
    );
  }
  if (plan.partNote) options.partNote = plan.partNote;
  if (plan.exercises.length > 0) options.exercises = plan.exercises;
  return buildStudyGenerationMessages(plan.context, ask, options);
}

function codeFocusedContext(context: StudyContext): StudyContext {
  const codeItems = context.items.filter((item) =>
    textLooksLikeCode(item.text, item.kind),
  );
  if (codeItems.length === 0 || codeItems.length === context.items.length) {
    return context;
  }
  return subsetStudyContext(context, codeItems);
}

function isFatalCallError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!(error instanceof StudyError)) return false;
  return (
    error.code === 'cancelled' ||
    error.code === 'missing-key' ||
    error.code === 'invalid-config' ||
    error.code === 'unauthorized' ||
    error.code === 'forbidden'
  );
}

function parseCallContent(
  content: string,
  plan: StudyCallPlan,
  ask: number,
  nextQuestionId: () => string,
): { questions: StudyQuestion[]; dropped: StudyDroppedQuestion[] } {
  const parsed = parseStudyQuestions(content, plan.context, {
    nextQuestionId,
    limit: ask,
    minQuestions: 1,
    allowedCodingLanguages:
      plan.kind === 'coding' ? plan.allowedCodingLanguages : [],
    maxCoding: plan.kind === 'coding' ? ask : 0,
  });
  const questions =
    plan.kind === 'coding'
      ? parsed.questions.filter((question) => question.type === 'coding')
      : parsed.questions.filter((question) => question.type !== 'coding');
  return { questions, dropped: parsed.dropped };
}

interface StudyCallState {
  attempt: number;
  questions: StudyQuestion[];
  dropped: StudyDroppedQuestion[];
  lastError: StudyError | null;
}

function runStudyCallWithRetry(
  plan: StudyCallPlan,
  input: GenerateStudyAssessmentInput,
  seed: string,
): Effect.Effect<StudyCallOutcome, StudyError, BrowserServices> {
  return Effect.gen(function* () {
    const maxAttempts = plan.kind === 'coding' ? 3 : 2;
    const state = yield* Ref.make<StudyCallState>({
      attempt: 0,
      questions: [],
      dropped: [],
      lastError: null,
    });
    const attempt: Effect.Effect<void, StudyError, BrowserServices> =
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        const attemptIndex = current.attempt;
        yield* Ref.set(state, { ...current, attempt: attemptIndex + 1 });
        if (input.signal?.aborted) {
          return yield* Effect.fail(
            new StudyError('cancelled', 'Check cancelled.'),
          );
        }
        // Coding retries keep the requested exercise count so a coding-first
        // check still reaches its target; objective retries compact their ask.
        const ask =
          attemptIndex === 0 || plan.kind === 'coding'
            ? plan.ask
            : compactAskFor(plan.ask);
        let callPlan = plan;
        let compact = attemptIndex > 0;
        if (plan.kind === 'coding' && attemptIndex === maxAttempts - 1) {
          const focused = codeFocusedContext(plan.context);
          if (focused.items.length > 0) {
            callPlan = {
              ...plan,
              context: focused,
              partNote:
                'Focus on the supplied code-bearing material and write the exercise from it.',
            };
            compact = false;
          }
        }
        const parsed = yield* Effect.gen(function* () {
          const completion = yield* chatCompletionEffect({
            baseUrl: input.settings.providerBaseUrl,
            model: input.settings.model,
            apiKey: input.apiKey,
            messages: buildCallMessages(callPlan, ask, compact),
            fetchImpl: input.fetchImpl,
            timeoutMs: input.timeoutMs,
          });
          return yield* Effect.try({
            try: () =>
              parseCallContent(
                completion.content,
                callPlan,
                ask,
                createIdGenerator(`${seed}-${plan.key}-a${attemptIndex}`, 'q'),
              ),
            catch: (cause) =>
              cause instanceof StudyError
                ? cause
                : new StudyGenerationError(
                    'malformed-response',
                    'The provider response could not be read. Try again.',
                    { retryable: true, cause },
                  ),
          });
        }).pipe(
          Effect.catch((error: StudyError) => {
            if (isFatalCallError(error, input.signal)) {
              return Effect.fail(error);
            }
            return Ref.update(state, (previous) => ({
              ...previous,
              lastError: error,
            })).pipe(Effect.andThen(Effect.fail(error)));
          }),
        );
        const insufficient = new StudyGenerationError(
          'insufficient-questions',
          'The provider did not return enough usable questions. Try again.',
          { retryable: true },
        );
        yield* Ref.update(state, (previous) => ({
          ...previous,
          questions: [...previous.questions, ...parsed.questions],
          dropped: [...previous.dropped, ...parsed.dropped],
          lastError:
            previous.lastError ??
            (parsed.questions.length < ask ? insufficient : null),
        }));
        if (parsed.questions.length < ask) {
          return yield* Effect.fail(insufficient);
        }
      });

    yield* attempt.pipe(
      Effect.retry(
        transientRetry<StudyError>({
          maxAttempts,
          while: (error) => !isFatalCallError(error, input.signal),
        }),
      ),
      Effect.catch((error: StudyError) => {
        if (isFatalCallError(error, input.signal)) {
          return Effect.fail(error);
        }
        return Effect.void;
      }),
    );
    const finalState = yield* Ref.get(state);
    return {
      plan,
      questions: finalState.questions,
      dropped: finalState.dropped,
      ...(finalState.questions.length === 0 &&
      finalState.lastError !== null
        ? { error: finalState.lastError }
        : {}),
    };
  });
}

function buildStudyCallPlans(
  count: number,
  overallPlan: StudyGenerationPlan,
  availableLanguages: StudyCodingLanguage[],
  chunks: StudyContext[],
  exercises: BookExercise[],
): StudyCallPlan[] {
  const plans: StudyCallPlan[] = [];
  if (chunks.length === 0) return plans;
  const partNote =
    chunks.length > 1
      ? 'This is one excerpt group from a longer reading assignment. Write questions only from the material in this group.'
      : undefined;
  const eligible =
    overallPlan.codingTarget > 0
      ? chunks
          .map((chunk, index) => {
            const analysis = analyzeStudyContextCode(chunk);
            const languages = allowedCodingLanguagesForScope(
              availableLanguages,
              analysis,
            );
            return { index, languages, codeItemCount: analysis.codeItemCount };
          })
          .filter(
            (entry) => entry.languages.length > 0 && entry.codeItemCount > 0,
          )
          .sort((a, b) => b.codeItemCount - a.codeItemCount || a.index - b.index)
      : [];
  const codingAsks = distributeCodingAsks(
    overallPlan.codingTarget,
    eligible.map((entry) => entry.index),
  );
  const eligibleByIndex = new Map(eligible.map((entry) => [entry.index, entry]));

  const objectiveBase = Math.max(0, count - overallPlan.codingTarget);
  const objectiveAsks = distributeObjectiveAsks(objectiveBase, chunks.length);
  chunks.forEach((chunk, index) => {
    const ask = objectiveAsks[index] ?? 0;
    if (ask <= 0) return;
    const allExercises = exercisesForChunk(exercises, chunk);
    const codingPlannedForChunk = codingAsks.has(index);
    const objectiveExercises = codingPlannedForChunk
      ? allExercises.filter((exercise) => !exercise.isCode)
      : allExercises;
    plans.push({
      key: `objective-${index}`,
      kind: 'objective',
      context: chunk,
      ask,
      allowedCodingLanguages: [],
      exercises: objectiveExercises,
      ...(partNote ? { partNote } : {}),
    });
  });

  for (const chunkIndex of [...codingAsks.keys()].sort((a, b) => a - b)) {
    const entry = eligibleByIndex.get(chunkIndex);
    if (!entry) continue;
    const chunk = chunks[chunkIndex];
    const codingExercises = exercisesForChunk(exercises, chunk).filter(
      (exercise) => exercise.isCode,
    );
    plans.push({
      key: `coding-${chunkIndex}`,
      kind: 'coding',
      context: chunk,
      ask: codingAsks.get(chunkIndex) ?? 1,
      allowedCodingLanguages: entry.languages,
      exercises: codingExercises,
      ...(partNote ? { partNote } : {}),
    });
  }
  return plans;
}

function parseStudyEffect<T>(run: () => T): Effect.Effect<T, StudyError> {
  return Effect.try({
    try: run,
    catch: (cause) =>
      cause instanceof StudyError
        ? cause
        : new StudyGenerationError(
            'malformed-response',
            'The provider response could not be read. Try again.',
            { retryable: true, cause },
          ),
  });
}

function validateCodingOutcome(
  outcome: StudyCallOutcome,
  runner: StudyCodeRunner,
  input: GenerateStudyAssessmentInput,
  seed: string,
): Effect.Effect<StudyQuestion[], StudyError, BrowserServices> {
  return Effect.gen(function* () {
    const validated: StudyQuestion[] = [];
    let repairIndex = 0;
    for (const question of outcome.questions) {
      if (question.type !== 'coding') {
        validated.push(question);
        continue;
      }
      if (input.signal?.aborted) {
        return yield* Effect.fail(
          new StudyError('cancelled', 'Check cancelled.'),
        );
      }
      const validation = yield* validateCodingQuestion(question, runner);
      if (validation.ok) {
        validated.push(question);
        continue;
      }
      let replacement: StudyQuestion | null = null;
      let failure =
        validation.failure ?? 'The reference solution failed its tests.';
      for (
        let repairAttempt = 0;
        repairAttempt < 2 && !replacement;
        repairAttempt += 1
      ) {
        const repair = Effect.gen(function* () {
          if (input.signal?.aborted) {
            return yield* Effect.fail(
              new StudyError('cancelled', 'Check cancelled.'),
            );
          }
          const repairCompletion = yield* chatCompletionEffect({
            baseUrl: input.settings.providerBaseUrl,
            model: input.settings.model,
            apiKey: input.apiKey,
            messages: buildCodingRepairMessages(
              outcome.plan.context,
              question,
              failure,
              outcome.plan.allowedCodingLanguages,
            ),
            fetchImpl: input.fetchImpl,
            timeoutMs: input.timeoutMs,
          });
          const repairedRaw = extractRepairQuestion(repairCompletion.content);
          if (repairedRaw === null) return null;
          const candidate = yield* parseStudyEffect(() =>
            parseSingleStudyQuestion(repairedRaw, outcome.plan.context, {
              nextQuestionId: createIdGenerator(
                `${seed}-${outcome.plan.key}-repair-${repairIndex}`,
                'q',
              ),
              allowedCodingLanguages: outcome.plan.allowedCodingLanguages,
            }),
          );
          if (candidate && candidate.type === 'coding') {
            const revalidation = yield* validateCodingQuestion(
              candidate,
              runner,
            );
            if (revalidation.ok) return candidate;
            failure = revalidation.failure ?? failure;
            return null;
          }
          return candidate ?? null;
        });
        const repaired = yield* repair.pipe(
          Effect.catch((error: StudyError) => {
            if (isFatalCallError(error, input.signal)) {
              return Effect.fail(error);
            }
            // A failed repair attempt is retried once before giving up.
            return Effect.succeed(null);
          }),
        );
        if (repaired) replacement = repaired;
        repairIndex += 1;
      }
      if (replacement) validated.push(replacement);
    }
    return validated;
  });
}

function generateStudyAssessmentEffect(
  input: GenerateStudyAssessmentInput,
): Effect.Effect<StudyAssessment, StudyError, BrowserServices> {
  return Effect.scoped(
    Effect.gen(function* () {
      const target = input.chapters.find(
        (chapter) => chapter.id === input.targetChapterId,
      );
      if (!target) {
        return yield* Effect.fail(
          new StudyError(
            'invalid-chapter',
            'That chapter is not available for a chapter check.',
          ),
        );
      }
      if (!isStudyableChapter(target)) {
        return yield* Effect.fail(
          new StudyError(
            'invalid-chapter',
            'Front matter is not studyable. Open a chapter to start a check.',
          ),
        );
      }
      if (
        input.targetParagraphId &&
        !studySectionRange(target, input.targetParagraphId, input.toc)
      ) {
        return yield* Effect.fail(
          new StudyError(
            'invalid-chapter',
            'That section is not available for a chapter check.',
          ),
        );
      }
      const count = Math.max(2, Math.min(20, Math.round(input.count) || 5));
      const context = buildStudyContext({
        chapters: input.chapters,
        figures: input.figures,
        toc: input.toc,
        targetChapterId: input.targetChapterId,
        targetParagraphId: input.targetParagraphId,
        targetTitle: input.targetTitle,
        scope: input.scope,
        charBudget: input.charBudget,
      });
      const seed = input.idSeed ?? newLocalSeed();
      const availableLanguages =
        input.availableLanguages ?? BROWSER_STUDY_CODING_LANGUAGES;
      const overallPlan = planStudyGeneration(context, count, {
        includeCoding: input.includeCoding,
        availableLanguages,
      });
      const chunks = chunkStudyContext(
        context,
        STUDY_CALL_MATERIAL_CHAR_BUDGET,
      ).map((chunk) => chunk.context);
      const bookExercises = extractBookExercises(context, input.chapters);
      const plans = buildStudyCallPlans(
        count,
        overallPlan,
        availableLanguages,
        chunks,
        bookExercises,
      );
      const runner = yield* Effect.acquireRelease(
        Effect.sync(() => input.codeRunner ?? createStudyCodeRunner()),
        (created) =>
          Effect.sync(() => {
            if (!input.codeRunner) created.dispose();
          }),
      );
      const selectionOptions = {
        count,
        codingTarget: overallPlan.codingTarget,
        chapterOrder: context.chapters.map((chapter) => chapter.id),
        preferredParagraphIds: exerciseParagraphIds(bookExercises),
      };
      const partNote =
        chunks.length > 1
          ? 'This is one excerpt group from a longer reading assignment. Write questions only from the material in this group.'
          : undefined;

      if (input.signal?.aborted) {
        return yield* Effect.fail(
          new StudyError('cancelled', 'Check cancelled.'),
        );
      }
      const outcomes = yield* Effect.forEach(
        plans,
        (plan) => runStudyCallWithRetry(plan, input, seed),
        { concurrency: STUDY_CALL_CONCURRENCY },
      );
      let candidates: StudyQuestion[] = [];
      for (const outcome of outcomes) {
        if (outcome.plan.kind === 'objective') {
          for (const question of outcome.questions) {
            if (question.type !== 'coding') candidates.push(question);
          }
        } else {
          const validated = yield* validateCodingOutcome(
            outcome,
            runner,
            input,
            seed,
          );
          candidates.push(...validated);
        }
      }
      candidates = dedupeStudyQuestions(candidates);
      // Coding is prioritized when available but never blocks the check: any
      // failed or missing coding slots are filled with objective questions.
      let selected = selectBalancedStudyQuestions(candidates, selectionOptions);

      if (selected.length < count && chunks.length > 0) {
        for (
          let fillRound = 0;
          fillRound < 3 && selected.length < count;
          fillRound += 1
        ) {
          let addedAny = false;
          for (
            let chunkIndex = 0;
            chunkIndex < chunks.length && selected.length < count;
            chunkIndex += 1
          ) {
            if (input.signal?.aborted) {
              return yield* Effect.fail(
                new StudyError('cancelled', 'Check cancelled.'),
              );
            }
            const remainingChunks = chunks.length - chunkIndex;
            const need = count - selected.length;
            const ask = Math.max(1, Math.ceil(need / remainingChunks));
            const chunk = chunks[chunkIndex];
            const usedAnchors = new Set(
              selected.map((question) => question.sourceAnchor.paragraphId),
            );
            const remainingExercises = exercisesForChunk(
              bookExercises,
              chunk,
            ).filter(
              (exercise) =>
                !exercise.paragraphIds.some((paragraphId) =>
                  usedAnchors.has(paragraphId),
                ),
            );
            const fillParsed = yield* Effect.gen(function* () {
              const fillCompletion = yield* chatCompletionEffect({
                baseUrl: input.settings.providerBaseUrl,
                model: input.settings.model,
                apiKey: input.apiKey,
                messages: buildStudyGenerationMessages(chunk, ask, {
                  includeCoding: false,
                  availableLanguages: [],
                  ...(remainingExercises.length > 0
                    ? { exercises: remainingExercises }
                    : {}),
                  ...(partNote ? { partNote } : {}),
                }),
                fetchImpl: input.fetchImpl,
                timeoutMs: input.timeoutMs,
              });
              return yield* parseStudyEffect(() =>
                parseStudyQuestions(fillCompletion.content, chunk, {
                  nextQuestionId: createIdGenerator(
                    `${seed}-fill-${fillRound}-${chunkIndex}`,
                    'q',
                  ),
                  limit: ask,
                  minQuestions: 1,
                  allowedCodingLanguages: [],
                  maxCoding: 0,
                }),
              );
            }).pipe(
              Effect.catch((error: StudyError) => {
                if (isFatalCallError(error, input.signal)) {
                  return Effect.fail(error);
                }
                if (!(error instanceof StudyGenerationError)) {
                  return Effect.fail(error);
                }
                // Keep any usable set; try the next chunk if there is one.
                return Effect.succeed(null);
              }),
            );
            if (fillParsed) {
              const fillQuestions = fillParsed.questions.filter(
                (question) => question.type !== 'coding',
              );
              if (fillQuestions.length > 0) {
                const before = selected.length;
                candidates = dedupeStudyQuestions([
                  ...candidates,
                  ...fillQuestions,
                ]);
                selected = selectBalancedStudyQuestions(
                  candidates,
                  selectionOptions,
                );
                if (selected.length > before) addedAny = true;
              }
            }
          }
          if (!addedAny) break;
        }
      }

      const questions = assignStudyQuestionIds(selected, seed);
      if (questions.length < 2) {
        const firstFailure = outcomes.find(
          (outcome) => outcome.error !== undefined,
        )?.error;
        if (questions.length === 0 && firstFailure !== undefined) {
          return yield* Effect.fail(firstFailure);
        }
        return yield* Effect.fail(
          new StudyGenerationError(
            'insufficient-questions',
            'The provider did not return enough usable questions. Try again.',
            {
              retryable: true,
              details: {
                dropped: outcomes.flatMap((outcome) => outcome.dropped),
                errors: outcomes
                  .filter((outcome) => outcome.error !== undefined)
                  .map((outcome) => ({
                    key: outcome.plan.key,
                    error: outcome.error,
                  })),
              },
            },
          ),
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
        documentId: input.documentId,
        contentHash: input.contentHash,
        scope: input.scope,
        targetChapterId: input.targetChapterId,
        targetChapterTitle: target.title,
        ...(context.targetParagraphId
          ? { targetParagraphId: context.targetParagraphId }
          : {}),
        ...(context.targetTitle ? { targetTitle: context.targetTitle } : {}),
        questions,
        generator,
        generatorVersion: STUDY_GENERATOR_VERSION,
        contextSummary,
        createdAt: input.now ?? Date.now(),
      };
    }),
  );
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
  return runBrowserEffect(generateStudyAssessmentEffect(input), {
    signal: input.signal,
    onInterrupt: () => new StudyError('cancelled', 'Check cancelled.'),
  });
}
