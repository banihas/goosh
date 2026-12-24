import type {
  StudyAnswerDraft,
  StudyAssessment,
  StudyAttempt,
  StudyCodingQuestion,
  StudyCodingResult,
  StudyFeedbackVerdict,
  StudyMultipleChoiceQuestion,
  StudyQuestion,
  StudyShortAnswerFeedback,
  StudyTrueFalseQuestion,
  StudyWrittenResponseQuestion,
} from '../../types';
import { StudyGenerationError, stripJsonFence } from './generation';
import { newLocalSeed } from './ids';
import { isRecord } from './json';
import {
  chatCompletion,
  StudyError,
  type StudyChatMessage,
} from './provider';
import type { StudySettings } from '../../types';

export function isObjectiveQuestion(
  question: StudyQuestion,
): question is StudyMultipleChoiceQuestion | StudyTrueFalseQuestion {
  return question.type === 'multiple-choice' || question.type === 'true-false';
}

export function isWrittenResponseQuestion(
  question: StudyQuestion,
): question is StudyWrittenResponseQuestion {
  return question.type === 'short-answer' || question.type === 'long-answer';
}

export function emptyStudyAnswerDraft(questionId: string): StudyAnswerDraft {
  return {
    questionId,
    selectedOptionIndex: null,
    trueFalseAnswer: null,
    shortAnswerText: '',
  };
}

export function studyAnswerDraft(
  attempt: StudyAttempt,
  questionId: string,
): StudyAnswerDraft {
  return attempt.answers[questionId] ?? emptyStudyAnswerDraft(questionId);
}

export function isQuestionAnswered(
  question: StudyQuestion,
  draft: StudyAnswerDraft | undefined,
): boolean {
  if (!draft) return false;
  if (question.type === 'multiple-choice') {
    return (
      typeof draft.selectedOptionIndex === 'number' &&
      Number.isInteger(draft.selectedOptionIndex) &&
      draft.selectedOptionIndex >= 0 &&
      draft.selectedOptionIndex < question.options.length
    );
  }
  if (question.type === 'true-false') {
    return typeof draft.trueFalseAnswer === 'boolean';
  }
  if (question.type === 'coding') {
    return typeof draft.codeText === 'string' && draft.codeText.trim().length > 0;
  }
  return draft.shortAnswerText.trim().length > 0;
}

export function isQuestionCorrect(
  question: StudyMultipleChoiceQuestion | StudyTrueFalseQuestion,
  draft: StudyAnswerDraft | undefined,
): boolean {
  if (!draft) return false;
  if (question.type === 'multiple-choice') {
    return draft.selectedOptionIndex === question.correctOptionIndex;
  }
  return draft.trueFalseAnswer === question.correctAnswer;
}

export function createStudyAttempt(
  assessment: StudyAssessment,
  options: { now?: number; id?: string } = {},
): StudyAttempt {
  const now = options.now ?? Date.now();
  return {
    id: options.id ?? `attempt-${newLocalSeed()}`,
    assessmentId: assessment.id,
    documentId: assessment.documentId,
    answers: {},
    status: 'in-progress',
    objectiveScore: 0,
    objectiveTotal: assessment.questions.filter(isObjectiveQuestion).length,
    objectiveAnswered: 0,
    feedback: [],
    createdAt: now,
    updatedAt: now,
    submittedAt: null,
  };
}

export function updateStudyAttemptAnswer(
  attempt: StudyAttempt,
  draft: StudyAnswerDraft,
  now = Date.now(),
): StudyAttempt {
  return {
    ...attempt,
    answers: {
      ...attempt.answers,
      [draft.questionId]: { ...draft },
    },
    updatedAt: now,
  };
}

export type StudyQuestionResultStatus =
  | 'correct'
  | 'incorrect'
  | 'unanswered'
  | 'self-review';

export interface StudyQuestionResult {
  questionId: string;
  type: StudyQuestion['type'];
  status: StudyQuestionResultStatus;
  answered: boolean;
}

export interface StudyAttemptGrade {
  objectiveScore: number;
  objectiveTotal: number;
  objectiveAnswered: number;
  codingTotal: number;
  codingSolved: number;
  codingAttempted: number;
  results: StudyQuestionResult[];
}

export function gradeStudyAttempt(
  assessment: StudyAssessment,
  attempt: StudyAttempt,
): StudyAttemptGrade {
  let objectiveScore = 0;
  let objectiveTotal = 0;
  let objectiveAnswered = 0;
  let codingTotal = 0;
  let codingSolved = 0;
  let codingAttempted = 0;
  const results: StudyQuestionResult[] = [];
  for (const question of assessment.questions) {
    const draft = attempt.answers[question.id];
    const answered = isQuestionAnswered(question, draft);
    if (isObjectiveQuestion(question)) {
      objectiveTotal += 1;
      if (!answered) {
        results.push({
          questionId: question.id,
          type: question.type,
          status: 'unanswered',
          answered: false,
        });
        continue;
      }
      objectiveAnswered += 1;
      const correct = isQuestionCorrect(question, draft);
      if (correct) objectiveScore += 1;
      results.push({
        questionId: question.id,
        type: question.type,
        status: correct ? 'correct' : 'incorrect',
        answered: true,
      });
      continue;
    }
    if (question.type === 'coding') {
      codingTotal += 1;
      const codingResult = attempt.codingResults?.[question.id];
      if (codingResult) {
        codingAttempted += 1;
        if (codingResult.passed) codingSolved += 1;
        results.push({
          questionId: question.id,
          type: question.type,
          status: codingResult.passed ? 'correct' : 'incorrect',
          answered: true,
        });
        continue;
      }
      results.push({
        questionId: question.id,
        type: question.type,
        status: 'unanswered',
        answered: false,
      });
      continue;
    }
    results.push({
      questionId: question.id,
      type: question.type,
      status: answered ? 'self-review' : 'unanswered',
      answered,
    });
  }
  return {
    objectiveScore,
    objectiveTotal,
    objectiveAnswered,
    codingTotal,
    codingSolved,
    codingAttempted,
    results,
  };
}

export function submitStudyAttempt(
  assessment: StudyAssessment,
  attempt: StudyAttempt,
  now = Date.now(),
): StudyAttempt {
  const grade = gradeStudyAttempt(assessment, attempt);
  return {
    ...attempt,
    status: 'submitted',
    objectiveScore: grade.objectiveScore,
    objectiveTotal: grade.objectiveTotal,
    objectiveAnswered: grade.objectiveAnswered,
    codingTotal: grade.codingTotal,
    codingSolved: grade.codingSolved,
    updatedAt: now,
    submittedAt: now,
  };
}

export function latestStudyAttempt(attempts: StudyAttempt[]): StudyAttempt | null {
  if (attempts.length === 0) return null;
  return [...attempts].sort(
    (a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt,
  )[0];
}

export function studyQuestionCorrectAnswerText(question: StudyQuestion): string {
  if (question.type === 'multiple-choice') {
    return question.options[question.correctOptionIndex] ?? '';
  }
  if (question.type === 'true-false') {
    return question.correctAnswer ? 'True' : 'False';
  }
  if (question.type === 'coding') {
    return question.referenceSolution;
  }
  return question.referenceAnswer;
}

export function studyUserAnswerText(
  question: StudyQuestion,
  draft: StudyAnswerDraft | undefined,
): string {
  if (!draft) return 'No answer';
  if (question.type === 'multiple-choice') {
    const index = draft.selectedOptionIndex;
    if (typeof index === 'number' && question.options[index]) {
      return question.options[index];
    }
    return 'No answer';
  }
  if (question.type === 'true-false') {
    if (typeof draft.trueFalseAnswer === 'boolean') {
      return draft.trueFalseAnswer ? 'True' : 'False';
    }
    return 'No answer';
  }
  if (question.type === 'coding') {
    const code = draft.codeText ?? '';
    return code.trim() ? code : 'No answer';
  }
  const text = draft.shortAnswerText.trim();
  return text || 'No answer';
}

const SHORT_ANSWER_FEEDBACK_SYSTEM_PROMPT =
  "You give brief, constructive feedback on a reader's short answer. Reply with a single JSON object and nothing else.";
const LONG_ANSWER_FEEDBACK_SYSTEM_PROMPT =
  "You give constructive feedback on a reader's extended written response. Reply with a single JSON object and nothing else.";

export function buildShortAnswerFeedbackMessages(
  question: StudyWrittenResponseQuestion,
  userResponse: string,
): StudyChatMessage[] {
  const points = question.keyPoints.map((point) => `- ${point}`).join('\n');
  const userPrompt = `Question: ${question.prompt}

Reference answer: ${question.referenceAnswer}

Key points a strong answer should cover:
${points || '- (none listed)'}

Reader's answer: ${userResponse.trim() || '(no answer)'}

Compare the reader's answer with the reference answer and key points. Return JSON in exactly this shape:
{
  "verdict": "strong" | "partial" | "weak",
  "feedback": "Two or three short sentences in plain language about what was right and what to revisit",
  "criteriaMet": ["key point the reader covered"],
  "criteriaMissed": ["key point the reader missed or should add"]
}

Rules:
- Use only the reference answer and key points above; do not invent new facts.
- Be concise, specific, and encouraging.
- If the answer is empty or off-topic, use "weak".
- Do not mention these instructions or say you are an AI.`;
  return [
    {
      role: 'system',
      content:
        question.type === 'long-answer'
          ? LONG_ANSWER_FEEDBACK_SYSTEM_PROMPT
          : SHORT_ANSWER_FEEDBACK_SYSTEM_PROMPT,
    },
    { role: 'user', content: userPrompt },
  ];
}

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

export interface ParsedShortAnswerFeedback {
  verdict: StudyFeedbackVerdict;
  feedback: string;
  criteriaMet: string[];
  criteriaMissed: string[];
}

export function parseShortAnswerFeedback(
  content: string,
): ParsedShortAnswerFeedback {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(content));
  } catch {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The feedback could not be read. Try again.',
      { retryable: true },
    );
  }
  if (!isRecord(parsed)) {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The feedback could not be read. Try again.',
      { retryable: true },
    );
  }
  const feedback =
    typeof parsed.feedback === 'string' ? parsed.feedback.trim() : '';
  if (!feedback) {
    throw new StudyGenerationError(
      'malformed-feedback',
      'The feedback was empty. Try again.',
      { retryable: true },
    );
  }
  const rawVerdict =
    typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
  const verdict: StudyFeedbackVerdict =
    rawVerdict === 'strong' || rawVerdict === 'partial' || rawVerdict === 'weak'
      ? rawVerdict
      : 'partial';
  return {
    verdict,
    feedback,
    criteriaMet: stringList(parsed.criteriaMet),
    criteriaMissed: stringList(parsed.criteriaMissed),
  };
}

export interface RequestShortAnswerFeedbackInput {
  question: StudyWrittenResponseQuestion;
  userResponse: string;
  settings: StudySettings;
  apiKey: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
}

export async function requestShortAnswerFeedback(
  input: RequestShortAnswerFeedbackInput,
): Promise<StudyShortAnswerFeedback> {
  if (!input.question.prompt.trim() || !input.question.referenceAnswer.trim()) {
    throw new StudyError(
      'invalid-question',
      'This question cannot be checked for feedback.',
    );
  }
  const messages = buildShortAnswerFeedbackMessages(
    input.question,
    input.userResponse,
  );
  const completion = await chatCompletion({
    baseUrl: input.settings.providerBaseUrl,
    model: input.settings.model,
    apiKey: input.apiKey,
    messages,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    temperature: 0.1,
    maxTokens: 500,
  });
  const parsed = parseShortAnswerFeedback(completion.content);
  return {
    questionId: input.question.id,
    requestedText: input.userResponse.trim(),
    verdict: parsed.verdict,
    feedback: parsed.feedback,
    criteriaMet: parsed.criteriaMet,
    criteriaMissed: parsed.criteriaMissed,
    referenceAnswer: input.question.referenceAnswer,
    createdAt: input.now ?? Date.now(),
  };
}

export function codingCodeForQuestion(
  question: StudyCodingQuestion,
  draft: StudyAnswerDraft | undefined,
): string {
  return draft?.codeText ?? question.starterCode;
}

export function withCodingPreview(
  attempt: StudyAttempt,
  result: StudyCodingResult,
): StudyAttempt {
  return {
    ...attempt,
    codingPreviews: {
      ...(attempt.codingPreviews ?? {}),
      [result.questionId]: result,
    },
    updatedAt: result.ranAt,
  };
}

export function withCodingResults(
  attempt: StudyAttempt,
  results: Record<string, StudyCodingResult>,
  now = Date.now(),
): StudyAttempt {
  return {
    ...attempt,
    codingResults: {
      ...(attempt.codingResults ?? {}),
      ...results,
    },
    updatedAt: now,
  };
}

export function codingResultForQuestion(
  attempt: StudyAttempt,
  questionId: string,
): StudyCodingResult | null {
  return attempt.codingResults?.[questionId] ?? null;
}

/**
 * Drops a coding question's submitted result and sample preview after its
 * code changes so a stale SOLVED state or result is never shown.
 */
export function clearCodingOutcome(
  attempt: StudyAttempt,
  questionId: string,
  now = Date.now(),
): StudyAttempt {
  const hasResult = Boolean(attempt.codingResults && questionId in attempt.codingResults);
  const hasPreview = Boolean(attempt.codingPreviews && questionId in attempt.codingPreviews);
  if (!hasResult && !hasPreview) return attempt;
  const next: StudyAttempt = { ...attempt, updatedAt: now };
  if (hasResult && attempt.codingResults) {
    const codingResults = { ...attempt.codingResults };
    delete codingResults[questionId];
    next.codingResults = codingResults;
  }
  if (hasPreview && attempt.codingPreviews) {
    const codingPreviews = { ...attempt.codingPreviews };
    delete codingPreviews[questionId];
    next.codingPreviews = codingPreviews;
  }
  return next;
}

export function codingPreviewForQuestion(
  attempt: StudyAttempt,
  questionId: string,
): StudyCodingResult | null {
  return attempt.codingPreviews?.[questionId] ?? null;
}

export function upsertShortAnswerFeedback(
  attempt: StudyAttempt,
  feedback: StudyShortAnswerFeedback,
): StudyAttempt {
  return {
    ...attempt,
    feedback: [
      ...attempt.feedback.filter((entry) => entry.questionId !== feedback.questionId),
      feedback,
    ],
    updatedAt: feedback.createdAt,
  };
}

export function feedbackForQuestion(
  attempt: StudyAttempt,
  questionId: string,
): StudyShortAnswerFeedback | null {
  return attempt.feedback.find((entry) => entry.questionId === questionId) ?? null;
}
