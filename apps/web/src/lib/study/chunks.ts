import type {
  StudyCodingQuestion,
  StudyQuestion,
} from '../../types';
import {
  subsetStudyContext,
  type StudyContext,
  type StudyContextItem,
} from './context';
import { createIdGenerator } from './ids';

/** Upper bound for the reading material included in one provider call. */
export const STUDY_CALL_MATERIAL_CHAR_BUDGET = 8_000;

export interface StudyContextChunk {
  context: StudyContext;
  materialCharacters: number;
}

function sumCharacters(items: Array<{ text: string }>): number {
  let total = 0;
  for (const item of items) total += item.text.length;
  return total;
}

/**
 * Groups material by chapter (or adjacent chapters when small) so no provider
 * call carries more than `maxCharacters` of reading material. A single long
 * chapter is split into sequential balanced parts.
 */
export function chunkStudyContext(
  context: StudyContext,
  maxCharacters = STUDY_CALL_MATERIAL_CHAR_BUDGET,
): StudyContextChunk[] {
  if (context.items.length === 0) return [];
  const limit = Math.max(1, Math.floor(maxCharacters));
  const chapterGroups: StudyContextItem[][] = [];
  for (const item of context.items) {
    const last = chapterGroups[chapterGroups.length - 1];
    if (last && last[0].chapterId === item.chapterId) last.push(item);
    else chapterGroups.push([item]);
  }

  const rawChunks: StudyContextItem[][] = [];
  let current: StudyContextItem[] = [];
  let currentCharacters = 0;
  const flush = () => {
    if (current.length > 0) {
      rawChunks.push(current);
      current = [];
      currentCharacters = 0;
    }
  };

  for (const group of chapterGroups) {
    const groupCharacters = sumCharacters(group);
    if (groupCharacters > limit) {
      flush();
      let part: StudyContextItem[] = [];
      let partCharacters = 0;
      for (const item of group) {
        if (part.length > 0 && partCharacters + item.text.length > limit) {
          rawChunks.push(part);
          part = [];
          partCharacters = 0;
        }
        part.push(item);
        partCharacters += item.text.length;
      }
      if (part.length > 0) rawChunks.push(part);
      continue;
    }
    if (current.length > 0 && currentCharacters + groupCharacters > limit) {
      flush();
    }
    current.push(...group);
    currentCharacters += groupCharacters;
  }
  flush();

  return rawChunks.map((items) => ({
    context: subsetStudyContext(context, items),
    materialCharacters: sumCharacters(items),
  }));
}

/** Spreads objective-question requests across chunks with at least one each. */
export function distributeObjectiveAsks(
  objectiveBase: number,
  chunkCount: number,
): number[] {
  if (chunkCount <= 0) return [];
  const total = Math.max(objectiveBase, chunkCount);
  const asks = new Array<number>(chunkCount).fill(1);
  let remaining = total - chunkCount;
  let cursor = 0;
  while (remaining > 0) {
    asks[cursor % chunkCount] += 1;
    remaining -= 1;
    cursor += 1;
  }
  return asks;
}

export function distributeCodingAsks(
  total: number,
  eligibleChunkIndices: number[],
): Map<number, number> {
  const asks = new Map<number, number>();
  if (total <= 0 || eligibleChunkIndices.length === 0) return asks;
  let remaining = total;
  let cursor = 0;
  while (remaining > 0) {
    const chunkIndex = eligibleChunkIndices[cursor % eligibleChunkIndices.length];
    asks.set(chunkIndex, (asks.get(chunkIndex) ?? 0) + 1);
    remaining -= 1;
    cursor += 1;
  }
  return asks;
}

function promptTokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function normalizedPrompt(text: string): string {
  return promptTokens(text).join(' ');
}

export function areStudyPromptsNearDuplicate(a: string, b: string): boolean {
  const normalizedA = normalizedPrompt(a);
  const normalizedB = normalizedPrompt(b);
  if (!normalizedA || !normalizedB) return false;
  if (normalizedA === normalizedB) return true;
  const tokensA = new Set(normalizedA.split(' '));
  const tokensB = new Set(normalizedB.split(' '));
  if (tokensA.size < 3 || tokensB.size < 3) return false;
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 && intersection / union >= 0.85;
}

export function dedupeStudyQuestions(questions: StudyQuestion[]): StudyQuestion[] {
  const kept: StudyQuestion[] = [];
  for (const question of questions) {
    const duplicate = kept.some((existing) =>
      areStudyPromptsNearDuplicate(existing.prompt, question.prompt),
    );
    if (!duplicate) kept.push(question);
  }
  return kept;
}

export interface StudyQuestionSelectionOptions {
  count: number;
  codingTarget: number;
  chapterOrder: string[];
  /** Anchor paragraphs of in-book exercises; questions citing them sort first. */
  preferredParagraphIds?: string[];
}

const OBJECTIVE_TYPE_WEIGHT: Record<string, number> = {
  'multiple-choice': 0.4,
  'true-false': 0.3,
  'short-answer': 0.3,
  'long-answer': 0.2,
};

/**
 * Deterministically selects the requested number of questions from a merged
 * candidate pool, balancing chapter coverage and objective type mix while
 * keeping up to `codingTarget` validated coding exercises.
 */
export function selectBalancedStudyQuestions(
  candidates: StudyQuestion[],
  options: StudyQuestionSelectionOptions,
): StudyQuestion[] {
  const chapterRank = new Map(
    options.chapterOrder.map((chapterId, index) => [chapterId, index]),
  );
  const candidateIndex = new Map(
    candidates.map((question, index) => [question, index]),
  );
  const preferredParagraphs = new Set(options.preferredParagraphIds ?? []);
  const isPreferred = (question: StudyQuestion) =>
    preferredParagraphs.has(question.sourceAnchor.paragraphId);
  const byPreferenceThenIndex = (a: StudyQuestion, b: StudyQuestion) =>
    Number(isPreferred(b)) - Number(isPreferred(a)) ||
    (candidateIndex.get(a) ?? 0) - (candidateIndex.get(b) ?? 0);
  const rankFor = (question: StudyQuestion) =>
    chapterRank.get(question.sourceAnchor.chapterId) ??
    options.chapterOrder.length;
  const chapterIds = [
    ...new Set(candidates.map((question) => question.sourceAnchor.chapterId)),
  ].sort((a, b) => (chapterRank.get(a) ?? options.chapterOrder.length) - (chapterRank.get(b) ?? options.chapterOrder.length));

  const codingBuckets = new Map<string, StudyQuestion[]>();
  const objectiveBuckets = new Map<string, StudyQuestion[]>();
  for (const question of candidates) {
    const chapterId = question.sourceAnchor.chapterId;
    if (question.type === 'coding') {
      const bucket = codingBuckets.get(chapterId) ?? [];
      bucket.push(question);
      codingBuckets.set(chapterId, bucket);
    } else {
      const bucket = objectiveBuckets.get(chapterId) ?? [];
      bucket.push(question);
      objectiveBuckets.set(chapterId, bucket);
    }
  }
  for (const bucket of codingBuckets.values()) {
    bucket.sort(byPreferenceThenIndex);
  }
  for (const bucket of objectiveBuckets.values()) {
    bucket.sort(byPreferenceThenIndex);
  }

  const selectedCoding: StudyQuestion[] = [];
  const codingTarget = Math.max(
    0,
    Math.min(options.codingTarget, options.count),
  );
  const codingPointers = new Map<string, number>();
  while (selectedCoding.length < codingTarget) {
    let added = false;
    for (const chapterId of chapterIds) {
      if (selectedCoding.length >= codingTarget) break;
      const bucket = codingBuckets.get(chapterId) ?? [];
      const pointer = codingPointers.get(chapterId) ?? 0;
      if (pointer < bucket.length) {
        selectedCoding.push(bucket[pointer]);
        codingPointers.set(chapterId, pointer + 1);
        added = true;
      }
    }
    if (!added) break;
  }

  const objectiveNeeded = Math.max(0, options.count - selectedCoding.length);
  const selectedObjective: StudyQuestion[] = [];
  const typeCounts: Record<string, number> = {};
  const selectedPerChapter = new Map<string, number>();
  const remainingBuckets = new Map<string, StudyQuestion[]>();
  for (const chapterId of chapterIds) {
    remainingBuckets.set(chapterId, [...(objectiveBuckets.get(chapterId) ?? [])]);
  }

  while (selectedObjective.length < objectiveNeeded) {
    let chosenChapter: string | null = null;
    for (const chapterId of chapterIds) {
      const bucket = remainingBuckets.get(chapterId) ?? [];
      if (bucket.length === 0) continue;
      if (chosenChapter === null) {
        chosenChapter = chapterId;
        continue;
      }
      const currentCount = selectedPerChapter.get(chapterId) ?? 0;
      const bestCount = selectedPerChapter.get(chosenChapter) ?? 0;
      if (currentCount < bestCount) chosenChapter = chapterId;
    }
    if (chosenChapter === null) break;
    const bucket = remainingBuckets.get(chosenChapter) ?? [];
    let bestIndex = 0;
    let bestScore = Infinity;
    for (let index = 0; index < bucket.length; index += 1) {
      const weight = OBJECTIVE_TYPE_WEIGHT[bucket[index].type] ?? 0.25;
      const preferencePenalty = isPreferred(bucket[index]) ? 0 : 1_000;
      const score =
        preferencePenalty + (typeCounts[bucket[index].type] ?? 0) / weight;
      if (score < bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    const [chosen] = bucket.splice(bestIndex, 1);
    selectedObjective.push(chosen);
    selectedPerChapter.set(
      chosenChapter,
      (selectedPerChapter.get(chosenChapter) ?? 0) + 1,
    );
    typeCounts[chosen.type] = (typeCounts[chosen.type] ?? 0) + 1;
  }

  const compareQuestions = (a: StudyQuestion, b: StudyQuestion) => {
    const chapterDifference = rankFor(a) - rankFor(b);
    if (chapterDifference !== 0) return chapterDifference;
    return (candidateIndex.get(a) ?? 0) - (candidateIndex.get(b) ?? 0);
  };
  // Coding exercises come first, followed by objective questions.
  return [
    ...[...selectedCoding].sort(compareQuestions),
    ...[...selectedObjective].sort(compareQuestions),
  ];
}

export function assignStudyQuestionIds(
  questions: StudyQuestion[],
  seed: string,
): StudyQuestion[] {
  const nextId = createIdGenerator(seed, 'q');
  return questions.map((question) => {
    const id = nextId();
    if (question.type === 'coding') {
      const coding: StudyCodingQuestion = {
        ...question,
        id,
        tests: question.tests.map((test, index) => ({
          ...test,
          id: `${id}-t${index + 1}`,
        })),
      };
      return coding;
    }
    return { ...question, id };
  });
}
