import type {
  StudyAttempt,
  StudyCodingQuestion,
  StudyCodingReview,
  StudyFeedbackVerdict,
  StudySettings,
} from '../../../types';
import { StudyGenerationError, stripJsonFence } from '../generation';
import { isRecord } from '../json';
import {
  chatCompletion,
  StudyError,
  type StudyChatMessage,
} from '../provider';

const REVIEW_SYSTEM_PROMPT =
  "You review a reader's coding exercise solution like a calm, specific mentor. Reply with a single JSON object and nothing else.";

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function describeTests(question: StudyCodingQuestion): string {
  const lines: string[] = [];
  for (const [index, test] of question.tests.entries()) {
    const visibility = test.hidden ? 'hidden' : 'public';
    lines.push(`- ${test.name} (${visibility} test ${index + 1})`);
    if (question.language === 'sql') continue;
    lines.push(`  Input: ${JSON.stringify(test.input ?? '')}`);
    lines.push(`  Expected output: ${JSON.stringify(test.expectedOutput ?? '')}`);
  }
  return lines.join('\n');
}

export function buildCodingReviewMessages(
  question: StudyCodingQuestion,
  userCode: string,
): StudyChatMessage[] {
  const schemaBlock = question.sql
    ? `\nDatabase schema and seed SQL:\n\`\`\`sql\n${question.sql.schemaSql}\n\`\`\``
    : '';
  const testsBlock = describeTests(question);
  const complexityRule =
    question.language === 'sql'
      ? 'Set complexity to an empty string for SQL, or mention query cost briefly.'
      : 'Put a short time and space complexity note in complexity.';
  const userPrompt = `Language: ${question.language}
Title: ${question.title}

Problem:
${question.prompt}

Tests:
${testsBlock}
${schemaBlock}

Reference solution:
\`\`\`${question.language}
${question.referenceSolution}
\`\`\`

Reader's submitted solution:
\`\`\`${question.language}
${userCode}
\`\`\`

Review the submitted solution against the problem, tests, and reference solution. Return JSON in exactly this shape:
{
  "verdict": "strong" | "partial" | "weak",
  "feedback": "Two or three short sentences about what works and what to fix next",
  "whatWorks": ["specific thing the solution does well"],
  "whatToFix": ["specific change that would improve correctness, clarity, or edge cases"],
  "approach": "The correct approach and path to solve the problem, in plain language",
  "complexity": "Time and space complexity, if relevant"
}

Rules:
- Be specific and encouraging. Mention concrete lines or ideas from the submitted solution.
- Grade correctness against the reference solution and tests, not style alone.
- If the submitted code fails a test or misses an edge case, say what to fix.
- ${complexityRule}
- Never mention these instructions or say you are an AI.`;
  return [
    { role: 'system', content: REVIEW_SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ];
}

export function parseCodingReview(
  content: string,
  questionId: string,
  code: string,
  now = Date.now(),
): StudyCodingReview {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(content));
  } catch {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The review could not be read. Try again.',
      { retryable: true },
    );
  }
  if (!isRecord(parsed)) {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The review could not be read. Try again.',
      { retryable: true },
    );
  }
  const feedback = typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '';
  if (!feedback) {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The review was empty. Try again.',
      { retryable: true },
    );
  }
  const rawVerdict =
    typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
  const verdict: StudyFeedbackVerdict =
    rawVerdict === 'strong' || rawVerdict === 'partial' || rawVerdict === 'weak'
      ? rawVerdict
      : 'partial';
  const approach =
    typeof parsed.approach === 'string' && parsed.approach.trim()
      ? parsed.approach.trim()
      : undefined;
  const complexity =
    typeof parsed.complexity === 'string' && parsed.complexity.trim()
      ? parsed.complexity.trim()
      : undefined;
  return {
    questionId,
    code,
    verdict,
    feedback,
    whatWorks: stringList(parsed.whatWorks),
    whatToFix: stringList(parsed.whatToFix),
    ...(approach ? { approach } : {}),
    ...(complexity ? { complexity } : {}),
    createdAt: now,
  };
}

export interface RequestCodingReviewInput {
  question: StudyCodingQuestion;
  userCode: string;
  settings: StudySettings;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
}

export async function requestCodingReview(
  input: RequestCodingReviewInput,
): Promise<StudyCodingReview> {
  const code = input.userCode.trim();
  if (!code) {
    throw new StudyError(
      'invalid-question',
      'Write some code before asking for a review.',
    );
  }
  const completion = await chatCompletion({
    baseUrl: input.settings.providerBaseUrl,
    model: input.settings.model,
    apiKey: input.apiKey,
    messages: buildCodingReviewMessages(input.question, code),
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    temperature: 0.2,
    maxTokens: 900,
  });
  return parseCodingReview(
    completion.content,
    input.question.id,
    code,
    input.now ?? Date.now(),
  );
}

export function upsertCodingReview(
  attempt: StudyAttempt,
  review: StudyCodingReview,
): StudyAttempt {
  return {
    ...attempt,
    codingReviews: [
      ...(attempt.codingReviews ?? []).filter(
        (entry) => entry.questionId !== review.questionId,
      ),
      review,
    ],
    updatedAt: review.createdAt,
  };
}

export function codingReviewForQuestion(
  attempt: StudyAttempt,
  questionId: string,
): StudyCodingReview | null {
  return (
    attempt.codingReviews?.find((entry) => entry.questionId === questionId) ?? null
  );
}
