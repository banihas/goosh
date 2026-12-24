import type { StoredChapter } from '../../types';
import { textLooksLikeCode } from '../codeDetection';
import type { StudyContext, StudyContextItem } from './context';
import { normalizeStudyHeading } from './material';

export interface BookExerciseSolution {
  text: string;
  code?: string;
  paragraphId?: string;
  chapterId?: string;
}

export interface BookExercise {
  id: string;
  chapterId: string;
  chapterTitle: string;
  chapterOrder: number;
  /** Context citation id (e.g. s7) used for sourceParagraphId. */
  contextItemId: string;
  /** Real reader paragraph id used for source anchors. */
  paragraphId: string;
  paragraphIds: string[];
  number?: string;
  order: number;
  orderInChapter: number;
  prompt: string;
  starterCode?: string;
  isCode: boolean;
  solution?: BookExerciseSolution;
}

const EXERCISE_HEADING_RE = new RegExp(
  '^(?:(?:end[- ]of[- ](?:chapter|section)\\s+)?' +
    '(?:programming\\s+|conceptual\\s+|hands-on\\s+|applied\\s+|additional\\s+|further\\s+|selected\\s+|suggested\\s+|challenge\\s+|coding\\s+)?' +
    '(?:exercises?|problems?|practice(?:\\s+(?:problems?|exercises?|questions?))?|problem\\s+set|review\\s+(?:questions?|exercises?|problems?)|(?:chapter\\s+)?questions?|discussion\\s+questions?|study\\s+questions?|concept\\s+(?:questions?|checks?)|check\\s+your(?:self|understanding)|self[- ]?(?:test|check|assessment)(?:\\s+questions?)?)' +
    '(?:\\s*(?:for\\s+)?(?:chapter\\s+)?(?:\\d+(?:\\.\\d+)*|[ivxlcdm]+|[a-z])?)?)$',
  'i',
);

const SOLUTION_HEADING_RE = new RegExp(
  '^(?:(?:selected|brief|worked|complete|full)\\s+)?' +
    '(?:solutions?|answers?|answer\\s+key|hints?\\s+(?:and\\s+)?solutions?|solutions?\\s+(?:and\\s+)?(?:hints?)?|answers?\\s+and\\s+solutions?)' +
    '(?:\\s+(?:to|for)\\s+(?:the\\s+)?(?:exercises?|problems?|review\\s+questions?|selected\\s+exercises?|odd[- ]numbered\\s+exercises?)?(?:\\s*(?:for\\s+|in\\s+)?chapter\\s*\\d+)?)?$',
  'i',
);

const SOLUTION_LABEL_RE =
  /^(?:worked\s+|full\s+|sample\s+)?(?:solution|answer|answers|explanation)\s*[:.\-]\s*(.*)$/i;

const EXPLICIT_ITEM_RE =
  /^(?:exercise|problem|question|practice(?:\s+problem)?|ex\.?|q\.?)\s*([0-9]+(?:\.[0-9]+)*|[A-Za-z][0-9]*)\s*(?:[:.)\-]\s*|\s+)(.*)$/i;

const EXPLICIT_ITEM_ONLY_RE =
  /^(?:exercise|problem|question|practice(?:\s+problem)?|ex\.?|q\.?)\s*([0-9]+(?:\.[0-9]+)*|[A-Za-z][0-9]*)$/i;

const NUMBERED_ITEM_RE = /^\(?([0-9]{1,3}(?:\.[0-9]{1,3})*)\)\s*(.*)$|^([0-9]{1,3}(?:\.[0-9]{1,3})*)[.)]\s+(.*)$/;

const INLINE_SOLUTION_SPLIT_RE =
  /\n\s*(?:solution|answer|answers)\s*[:.\-]\s*/i;

function normalizeExerciseHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/^\s*appendix\s+[a-z0-9]+\s*[:.\-]?\s*/i, '')
    .replace(/^\s*(?:chapter|part|section|unit)\s+(?:\d+(?:\.\d+)*|[ivxlcdm]+)\s*[:.\-]?\s*/i, '')
    .replace(/^\s*\d+(?:\.\d+)*[.):\-]?\s+/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.:;\-]+$/g, '')
    .trim();
}

export function isExerciseHeading(text: string): boolean {
  const normalized = normalizeExerciseHeading(text.trim());
  return normalized.length > 0 && EXERCISE_HEADING_RE.test(normalized);
}

export function isSolutionHeading(text: string): boolean {
  const normalized = normalizeExerciseHeading(text.trim());
  return normalized.length > 0 && SOLUTION_HEADING_RE.test(normalized);
}

function looksLikeHeadingText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 90 || /[\r\n]/.test(trimmed)) return false;
  return isExerciseHeading(trimmed) || isSolutionHeading(trimmed);
}

interface ParsedItem {
  number?: string;
  text: string;
}

function parseItemLines(text: string, allowNumbered: boolean): ParsedItem[] {
  const lines = text.split(/\r?\n/);
  const items: ParsedItem[] = [];
  let current: ParsedItem | null = null;
  const flush = () => {
    if (current) {
      current.text = current.text.trim();
      if (current.text || current.number) items.push(current);
      current = null;
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const explicit = EXPLICIT_ITEM_RE.exec(line);
    if (explicit) {
      flush();
      current = {
        number: explicit[1],
        text: explicit[2] ?? '',
      };
      continue;
    }
    if (allowNumbered) {
      const numbered = NUMBERED_ITEM_RE.exec(line);
      if (numbered) {
        flush();
        const number = numbered[1] ?? numbered[3];
        const rest = numbered[2] ?? numbered[4] ?? '';
        current = { ...(number ? { number } : {}), text: rest };
        continue;
      }
    }
    if (current) {
      current.text = `${current.text} ${line}`.trim();
    }
  }
  flush();
  return items;
}

function normalizeItemNumber(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^(?:exercise|problem|question|practice|ex|q)\s*/i, '')
    .replace(/[.):]+$/g, '')
    .trim();
  return normalized || undefined;
}

interface ExerciseBuilder {
  chapterId: string;
  chapterTitle: string;
  chapterOrder: number;
  contextItemId: string;
  paragraphId: string;
  paragraphIds: string[];
  number?: string;
  prompt: string;
  starterCode?: string;
  hasCode: boolean;
  solution?: BookExerciseSolution;
  orderInChapter: number;
}

function appendLine(base: string, addition: string): string {
  const trimmed = addition.trim();
  if (!trimmed) return base;
  if (!base.trim()) return trimmed;
  return `${base.trimEnd()}\n${trimmed}`;
}

function appendCode(base: string | undefined, code: string): string {
  const trimmed = code.trimEnd();
  if (!base?.trim()) return trimmed;
  return `${base.trimEnd()}\n${trimmed}`;
}

function extractInlineSolution(builder: ExerciseBuilder): void {
  const split = INLINE_SOLUTION_SPLIT_RE.exec(builder.prompt);
  if (!split) return;
  const solutionText = builder.prompt.slice(split.index).replace(INLINE_SOLUTION_SPLIT_RE, '').trim();
  builder.prompt = builder.prompt.slice(0, split.index).trim();
  if (solutionText) {
    builder.solution = {
      text: solutionText,
      paragraphId: builder.paragraphId,
      chapterId: builder.chapterId,
    };
  }
}

function finalizeExercise(
  builder: ExerciseBuilder,
  index: number,
): BookExercise {
  extractInlineSolution(builder);
  const combined = `${builder.prompt}\n${builder.starterCode ?? ''}`;
  const isCode =
    builder.hasCode ||
    Boolean(builder.starterCode?.trim()) ||
    textLooksLikeCode(combined, builder.hasCode ? 'code' : 'body') ||
    /```/.test(combined);
  const solution =
    builder.solution && (builder.solution.text.trim() || builder.solution.code?.trim())
      ? {
          text: builder.solution.text.trim(),
          ...(builder.solution.code?.trim()
            ? { code: builder.solution.code.trimEnd() }
            : {}),
          ...(builder.solution.paragraphId
            ? { paragraphId: builder.solution.paragraphId }
            : {}),
          ...(builder.solution.chapterId
            ? { chapterId: builder.solution.chapterId }
            : {}),
        }
      : undefined;
  return {
    id: `${builder.chapterOrder}-${builder.orderInChapter}-${index}`,
    chapterId: builder.chapterId,
    chapterTitle: builder.chapterTitle,
    chapterOrder: builder.chapterOrder,
    contextItemId: builder.contextItemId,
    paragraphId: builder.paragraphId,
    paragraphIds: builder.paragraphIds,
    ...(builder.number ? { number: builder.number } : {}),
    order: index,
    orderInChapter: builder.orderInChapter,
    prompt: builder.prompt.trim(),
    ...(builder.starterCode?.trim()
      ? { starterCode: builder.starterCode.trimEnd() }
      : {}),
    isCode,
    ...(solution ? { solution } : {}),
  };
}

function makeBuilder(
  item: StudyContextItem,
  parsed: ParsedItem,
  orderInChapter: number,
): ExerciseBuilder {
  return {
    chapterId: item.chapterId,
    chapterTitle: item.chapterTitle,
    chapterOrder: 0,
    contextItemId: item.id,
    paragraphId: item.paragraphId,
    paragraphIds: [item.paragraphId],
    ...(normalizeItemNumber(parsed.number)
      ? { number: normalizeItemNumber(parsed.number) }
      : {}),
    prompt: parsed.text,
    hasCode: false,
    orderInChapter,
  };
}

function chapterOrderMap(chapters: StoredChapter[]): Map<string, number> {
  return new Map(
    chapters.map((chapter, index) => [
      chapter.id,
      Number.isFinite(chapter.orderIndex) ? chapter.orderIndex : index,
    ]),
  );
}

function chaptersFromContext(context: StudyContext): StoredChapter[] {
  const byChapter = new Map<string, StoredChapter>();
  for (const item of context.items) {
    if (item.kind === 'figure-caption') continue;
    let chapter = byChapter.get(item.chapterId);
    if (!chapter) {
      const meta = context.chapters.find(
        (entry) => entry.id === item.chapterId,
      );
      chapter = {
        id: item.chapterId,
        documentId: '',
        title: item.chapterTitle,
        orderIndex: meta?.orderIndex ?? byChapter.size,
        startPage: item.page ?? 1,
        paragraphs: [],
      };
      byChapter.set(item.chapterId, chapter);
    }
    chapter.paragraphs.push({
      id: item.paragraphId,
      documentId: '',
      chapterId: item.chapterId,
      orderIndex: item.orderIndex,
      kind: item.kind,
      text: item.text,
      sourcePage: item.page ?? 1,
    });
  }
  return [...byChapter.values()];
}

/** Extracts exercises from the selected study material (context items). */
export function extractBookExercises(
  context: StudyContext,
  chapters: StoredChapter[] = [],
): BookExercise[] {
  const chapterOrder = chapterOrderMap(chapters);
  const contextChapterOrder = new Map<string, number>();
  context.items.forEach((item) => {
    if (!contextChapterOrder.has(item.chapterId)) {
      contextChapterOrder.set(item.chapterId, contextChapterOrder.size);
    }
  });
  const itemsByChapter = new Map<string, StudyContextItem[]>();
  for (const item of context.items) {
    if (item.kind === 'figure-caption') continue;
    const list = itemsByChapter.get(item.chapterId) ?? [];
    list.push(item);
    itemsByChapter.set(item.chapterId, list);
  }

  const exercises: BookExercise[] = [];
  for (const [chapterId, items] of itemsByChapter) {
    let active = false;
    let orderInChapter = 0;
    let pending: ExerciseBuilder[] = [];
    let current: ExerciseBuilder | null = null;
    let solutionMode = false;

    const flushPending = () => {
      for (const [index, builder] of pending.entries()) {
        builder.chapterOrder =
          chapterOrder.get(chapterId) ??
          contextChapterOrder.get(chapterId) ??
          0;
        const finalized = finalizeExercise(builder, exercises.length + index);
        if (finalized.prompt) exercises.push(finalized);
      }
      pending = [];
      current = null;
    };
    const endSection = () => {
      flushPending();
      active = false;
      solutionMode = false;
    };

    for (const item of items) {
      const text = item.text.trim();
      if (!text) continue;
      const heading =
        item.kind === 'heading' ||
        looksLikeHeadingText(text);
      const inlineSolution =
        active && current
          ? item.kind === 'heading'
            ? /^(?:worked\s+|full\s+|sample\s+)?(?:solution|answer|explanation)$/i.test(
                normalizeExerciseHeading(text),
              )
              ? ''
              : null
            : SOLUTION_LABEL_RE.exec(text)?.[1] ?? null
          : null;
      if (inlineSolution !== null) {
        current!.solution = {
          text: appendLine(current!.solution?.text ?? '', inlineSolution.trim()),
          ...(current!.solution?.code ? { code: current!.solution.code } : {}),
          paragraphId: item.paragraphId,
          chapterId: item.chapterId,
        };
        if (!current!.paragraphIds.includes(item.paragraphId)) {
          current!.paragraphIds.push(item.paragraphId);
        }
        solutionMode = true;
        continue;
      }

      const explicitHeading =
        EXPLICIT_ITEM_RE.exec(text) ?? EXPLICIT_ITEM_ONLY_RE.exec(text);
      if (explicitHeading) {
        active = true;
        solutionMode = false;
        const parsedItems = parseItemLines(text, false);
        const items =
          parsedItems.length > 0
            ? parsedItems
            : [
                {
                  number: explicitHeading[1],
                  text: EXPLICIT_ITEM_RE.exec(text)?.[2] ?? '',
                },
              ];
        for (const parsed of items) {
          const builder = makeBuilder(item, parsed, orderInChapter);
          orderInChapter += 1;
          pending.push(builder);
          current = builder;
        }
        continue;
      }
      if (isSolutionHeading(text)) {
        endSection();
        continue;
      }
      if (isExerciseHeading(text)) {
        endSection();
        active = true;
        continue;
      }
      if (heading) {
        if (active) endSection();
        continue;
      }

      if (!active) continue;

      if (active) {
        if (item.kind === 'code') {
          if (!current) continue;
          if (!current.paragraphIds.includes(item.paragraphId)) {
            current.paragraphIds.push(item.paragraphId);
          }
          if (solutionMode) {
            current.solution = {
              text: current.solution?.text ?? '',
              code: appendCode(current.solution?.code, text),
              paragraphId:
                current.solution?.paragraphId ?? item.paragraphId,
              chapterId: current.solution?.chapterId ?? item.chapterId,
            };
          } else {
            current.hasCode = true;
            current.starterCode = appendCode(current.starterCode, text);
          }
          continue;
        }
        const parsedItems = parseItemLines(text, true);
        if (parsedItems.length > 0) {
          solutionMode = false;
          for (const parsed of parsedItems) {
            const builder = makeBuilder(item, parsed, orderInChapter);
            orderInChapter += 1;
            pending.push(builder);
            current = builder;
          }
          continue;
        }
        if (!current) continue;
        if (!current.paragraphIds.includes(item.paragraphId)) {
          current.paragraphIds.push(item.paragraphId);
        }
        if (solutionMode) {
          current.solution = {
            text: appendLine(current.solution?.text ?? '', text),
            ...(current.solution?.code ? { code: current.solution.code } : {}),
            paragraphId:
              current.solution?.paragraphId ?? item.paragraphId,
            chapterId: current.solution?.chapterId ?? item.chapterId,
          };
        } else {
          current.prompt = appendLine(current.prompt, text);
        }
      }
    }
    endSection();
  }

  const solutionChapters =
    chapters.length > 0 ? chapters : chaptersFromContext(context);
  if (solutionChapters.length > 0) {
    const solutions = extractBookSolutions(solutionChapters);
    matchBookSolutions(exercises, solutions, solutionChapters);
  }
  return exercises;
}

interface RawSolution {
  id: string;
  number?: string;
  text: string;
  code?: string;
  chapterId: string;
  chapterOrder: number;
  groupKey: string;
  groupChapterNumber?: number;
  groupLabel: string;
  orderInGroup: number;
}

function chapterNumberFromTitle(title: string): number | undefined {
  const match =
    /\b(?:chapter|unit|part|section)\s+(\d+)\b/i.exec(title) ??
    /^\s*(\d+)\b/.exec(title);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Scans every chapter for dedicated solutions/answers sections and numbered
 * answer lists. Back-matter answer keys are found even when they sit outside
 * the exercise chapter.
 */
export function extractBookSolutions(chapters: StoredChapter[]): RawSolution[] {
  const solutions: RawSolution[] = [];
  for (const [chapterIndex, chapter] of chapters.entries()) {
    const chapterOrder = Number.isFinite(chapter.orderIndex)
      ? chapter.orderIndex
      : chapterIndex;
    let active = false;
    let sectionCounter = 0;
    let groupKey = `hidden`;
    let groupLabel = '';
    let groupChapterNumber: number | undefined;
    let orderInGroup = 0;
    let current: RawSolution | null = null;

    const pushCurrent = () => {
      if (!current) return;
      current.text = current.text.trim();
      if (current.text || current.code?.trim()) solutions.push(current);
      current = null;
    };
    const startGroup = (label: string, headingText: string) => {
      pushCurrent();
      sectionCounter += 1;
      groupKey = `${chapter.id}-${sectionCounter}`;
      groupLabel = label;
      const explicitNumber =
        /\bchapter\s+(\d+)\b/i.exec(headingText)?.[1] ??
        /\bunit\s+(\d+)\b/i.exec(headingText)?.[1];
      groupChapterNumber = explicitNumber ? Number(explicitNumber) : undefined;
      orderInGroup = 0;
    };

    for (const paragraph of chapter.paragraphs) {
      const text = paragraph.text.trim();
      if (!text) continue;
      const heading =
        paragraph.kind === 'heading' || looksLikeHeadingText(text);
      if (isSolutionHeading(text)) {
        active = true;
        startGroup(text, text);
        continue;
      }
      if (active && heading) {
        const explicitHeading =
          EXPLICIT_ITEM_RE.exec(text) ?? EXPLICIT_ITEM_ONLY_RE.exec(text);
        if (explicitHeading) {
          pushCurrent();
          const remainder = EXPLICIT_ITEM_RE.exec(text)?.[2]?.trim() ?? '';
          current = {
            id: `${chapter.id}-${paragraph.id}-${orderInGroup}`,
            ...(normalizeItemNumber(explicitHeading[1])
              ? { number: normalizeItemNumber(explicitHeading[1]) }
              : {}),
            text: remainder,
            chapterId: chapter.id,
            chapterOrder,
            groupKey,
            ...(groupChapterNumber !== undefined
              ? { groupChapterNumber }
              : {}),
            groupLabel,
            orderInGroup,
          };
          orderInGroup += 1;
          continue;
        }
        const groupHeading =
          /^(?:chapter|unit|part|section|set|exercise\s+set)\b/i.test(text) ||
          isExerciseHeading(text) ||
          /^(?:odd|even|selected|review|practice|exercises?)\b/i.test(text);
        if (groupHeading) {
          startGroup(text, text);
          continue;
        }
        pushCurrent();
        active = false;
        continue;
      }
      if (!active) continue;
      if (paragraph.kind === 'code') {
        if (current) {
          current.code = appendCode(current.code, text);
        }
        continue;
      }
      const parsedItems = parseItemLines(text, true);
      if (parsedItems.length > 0) {
        for (const parsed of parsedItems) {
          pushCurrent();
          const entry: RawSolution = {
            id: `${chapter.id}-${paragraph.id}-${orderInGroup}`,
            ...(normalizeItemNumber(parsed.number)
              ? { number: normalizeItemNumber(parsed.number) }
              : {}),
            text: parsed.text,
            chapterId: chapter.id,
            chapterOrder,
            groupKey,
            ...(groupChapterNumber !== undefined
              ? { groupChapterNumber }
              : {}),
            groupLabel,
            orderInGroup,
          };
          orderInGroup += 1;
          current = entry;
        }
        continue;
      }
      if (current) {
        current.text = appendLine(current.text, text);
      }
    }
    pushCurrent();
  }
  return solutions;
}

function normalizedTitlePrefix(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
}

function solutionScoreForExercise(
  exercise: BookExercise,
  solution: RawSolution,
  chapters: StoredChapter[],
): number {
  const exerciseChapter = chapters.find(
    (chapter) => chapter.id === exercise.chapterId,
  );
  const exerciseChapterNumber =
    chapterNumberFromTitle(exerciseChapter?.title ?? exercise.chapterTitle) ??
    exercise.chapterOrder + 1;
  const exerciseOrder = exercise.chapterOrder + 1;
  const exerciseNumber = normalizeItemNumber(exercise.number);
  const solutionNumber = normalizeItemNumber(solution.number);
  let score = 0;

  const groupMatchesChapter =
    solution.groupChapterNumber === exerciseChapterNumber ||
    solution.groupChapterNumber === exerciseOrder ||
    (solution.groupLabel.length > 0 &&
      normalizeStudyHeading(solution.groupLabel).includes(
        normalizeStudyHeading(exercise.chapterTitle),
      ))
      ? true
      : false;
  const sameChapter = solution.chapterId === exercise.chapterId;

  if (exerciseNumber && solutionNumber) {
    if (exerciseNumber === solutionNumber) {
      score = Math.max(score, sameChapter ? 120 : groupMatchesChapter ? 110 : 90);
    }
    const prefixed = [
      `${exerciseChapterNumber}.${exerciseNumber}`,
      `${exerciseOrder}.${exerciseNumber}`,
      `${exerciseChapterNumber}-${exerciseNumber}`,
    ];
    if (prefixed.includes(solutionNumber)) {
      score = Math.max(score, groupMatchesChapter ? 105 : 100);
    }
    // Chapter-prefixed exercise numbers (chapter 2, exercise 1) can also
    // match a global answer numbered "2.1" when the chapter is chapter 2.
    const solutionTail = solutionNumber.includes('.')
      ? solutionNumber.split('.').slice(1).join('.')
      : undefined;
    if (
      solutionTail &&
      groupMatchesChapter &&
      solutionTail === exerciseNumber
    ) {
      score = Math.max(score, 95);
    }
  }

  const exercisePrefix = normalizedTitlePrefix(exercise.prompt);
  const solutionPrefix = normalizedTitlePrefix(solution.text);
  if (
    exercisePrefix.length >= 16 &&
    solutionPrefix.length >= 16 &&
    (exercisePrefix === solutionPrefix ||
      solutionPrefix.startsWith(exercisePrefix) ||
      exercisePrefix.startsWith(solutionPrefix))
  ) {
    score = Math.max(score, 80);
  }

  const sameOrderInChapter =
    sameChapter && solution.orderInGroup === exercise.orderInChapter;
  if (sameOrderInChapter) {
    score = Math.max(score, exerciseNumber || solutionNumber ? 45 : 75);
  }
  if (groupMatchesChapter && solution.orderInGroup === exercise.orderInChapter) {
    score = Math.max(score, exerciseNumber || solutionNumber ? 40 : 68);
  }
  return score;
}

function matchBookSolutions(
  exercises: BookExercise[],
  solutions: RawSolution[],
  chapters: StoredChapter[],
): void {
  if (solutions.length === 0) return;
  const used = new Set<string>();
  for (const exercise of exercises) {
    if (exercise.solution) continue;
    let best: RawSolution | null = null;
    let bestScore = 0;
    for (const solution of solutions) {
      if (used.has(solution.id)) continue;
      const score = solutionScoreForExercise(exercise, solution, chapters);
      if (score > bestScore) {
        best = solution;
        bestScore = score;
      }
    }
    if (!best || bestScore < 40) continue;
    used.add(best.id);
    exercise.solution = {
      text: best.text,
      ...(best.code?.trim() ? { code: best.code.trimEnd() } : {}),
      chapterId: best.chapterId,
    };
  }
}

/** Formats extracted exercises and any book solutions for the Study prompt. */
export function formatBookExercisesForPrompt(
  exercises: BookExercise[],
): string {
  if (exercises.length === 0) return '';
  const lines: string[] = [
    'Document exercises already present in this material (PRIMARY question source; adapt these first):',
  ];
  for (const exercise of exercises) {
    const number = exercise.number ? ` ${exercise.number}` : '';
    const kind = exercise.isCode ? ' (code-bearing exercise)' : '';
    lines.push(
      '',
      `- Exercise${number} [${exercise.contextItemId}] in chapter "${exercise.chapterTitle}"${kind}:`,
      exercise.prompt,
    );
    if (exercise.starterCode?.trim()) {
      lines.push('Starter code:', '```', exercise.starterCode.trimEnd(), '```');
    }
    if (exercise.solution) {
      lines.push(
        'Document solution (use this as the reference answer/solution and explanation; do not invent a different one):',
      );
      if (exercise.solution.text.trim()) {
        lines.push(exercise.solution.text.trim());
      }
      if (exercise.solution.code?.trim()) {
        lines.push('```', exercise.solution.code.trimEnd(), '```');
      }
    }
  }
  return lines.join('\n');
}

/** Real paragraph ids containing book exercises in the context. */
export function exerciseParagraphIds(exercises: BookExercise[]): string[] {
  const ids = new Set<string>();
  for (const exercise of exercises) {
    ids.add(exercise.paragraphId);
    for (const id of exercise.paragraphIds) ids.add(id);
  }
  return [...ids];
}

export function exercisesForChunk(
  exercises: BookExercise[],
  context: StudyContext,
): BookExercise[] {
  const itemIds = new Set(context.items.map((item) => item.id));
  const paragraphIds = new Set(
    context.items.map((item) => item.paragraphId),
  );
  return exercises.filter(
    (exercise) =>
      itemIds.has(exercise.contextItemId) ||
      paragraphIds.has(exercise.paragraphId),
  );
}
