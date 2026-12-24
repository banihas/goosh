import type {
  Figure,
  Paragraph,
  ParagraphKind,
  StoredChapter,
  StudyScope,
  TocEntry,
} from '../../types';
import { textLooksLikeCode } from '../codeDetection';
import {
  isStudyableChapter,
  studyableChapterParagraphs,
} from './material';
import { extractChapterObjectives, type StudyObjective } from './objectives';
import { studySectionRange } from './targets';

export const STUDY_DEFAULT_CHAR_BUDGET = 24_000;
/** Upper bound for one paragraph or caption so a single item cannot dominate. */
export const STUDY_MAX_ITEM_CHARS = 4_000;

export interface StudyContextItem {
  /** Short stable id shared with the model for citation (s1, s2, ...). */
  id: string;
  /** Real reader paragraph or figure id this item was built from. */
  sourceId: string;
  /** Reader paragraph id used for source deep links. */
  paragraphId: string;
  chapterId: string;
  chapterTitle: string;
  kind: ParagraphKind | 'figure-caption';
  text: string;
  orderIndex: number;
  page?: number;
  /** True when a pathologically long item was shortened to the per-item cap. */
  clipped?: boolean;
}

export interface StudyContextChapter {
  id: string;
  title: string;
  orderIndex: number;
  included: boolean;
  truncated: boolean;
  includedCharacterCount: number;
}

export interface StudyContext {
  scope: StudyScope;
  targetChapterId: string;
  /** Paragraph anchor when the scope targets one section rather than a chapter. */
  targetParagraphId?: string;
  /** Display title of the target section. */
  targetTitle?: string;
  charBudget: number | null;
  includedCharacters: number;
  /** In chronological reading order: oldest chapter first, target chapter last. */
  items: StudyContextItem[];
  /** Author-stated objectives/key takeaways for the chapters in scope. */
  objectives: StudyObjective[];
  /** All chapters in scope, oldest to newest, with inclusion status. */
  chapters: StudyContextChapter[];
  includedChapterIds: string[];
  omittedChapterIds: string[];
  truncated: boolean;
  currentChapterTruncated: boolean;
  omittedEarlierMaterial: boolean;
}

export interface StudyContextInput {
  chapters: StoredChapter[];
  figures?: Figure[];
  targetChapterId: string;
  /** Optional section anchor inside the target chapter. */
  targetParagraphId?: string;
  targetTitle?: string;
  toc?: TocEntry[];
  scope: StudyScope;
  charBudget?: number;
}

function isReadableParagraph(paragraph: Paragraph): boolean {
  return paragraph.kind !== 'pagePlaceholder' && paragraph.text.trim().length > 0;
}

function clampItemText(text: string): { text: string; clipped: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= STUDY_MAX_ITEM_CHARS) {
    return { text: trimmed, clipped: false };
  }
  return {
    text: `${trimmed.slice(0, STUDY_MAX_ITEM_CHARS - 1).trimEnd()}…`,
    clipped: true,
  };
}

type UnnumberedContextItem = Omit<StudyContextItem, 'id'>;

function itemsForChapter(
  chapter: StoredChapter,
  figures: Figure[],
  range?: { startIndex: number; endIndex: number },
): UnnumberedContextItem[] {
  if (!isStudyableChapter(chapter)) return [];
  const studyableIds = new Set(
    studyableChapterParagraphs(chapter).map((paragraph) => paragraph.id),
  );
  const captionsByParagraph = new Map<string, Figure[]>();
  const chapterFigures = figures
    .filter(
      (figure) =>
        figure.chapterId === chapter.id &&
        figure.caption.trim().length > 0 &&
        Boolean(figure.beforeParagraphId) &&
        studyableIds.has(figure.beforeParagraphId as string),
    )
    .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id));
  for (const figure of chapterFigures) {
    const anchorId = figure.beforeParagraphId as string;
    const list = captionsByParagraph.get(anchorId) ?? [];
    list.push(figure);
    captionsByParagraph.set(anchorId, list);
  }

  const startIndex = range?.startIndex ?? 0;
  const endIndex = range?.endIndex ?? chapter.paragraphs.length;
  const items: UnnumberedContextItem[] = [];
  chapter.paragraphs.forEach((paragraph, index) => {
    if (index < startIndex || index >= endIndex) return;
    if (studyableIds.has(paragraph.id) && isReadableParagraph(paragraph)) {
      const clamped = clampItemText(paragraph.text);
      items.push({
        sourceId: paragraph.id,
        paragraphId: paragraph.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        kind: paragraph.kind,
        text: clamped.text,
        orderIndex: index,
        page: paragraph.sourcePage,
        ...(clamped.clipped ? { clipped: true } : {}),
      });
    }
    for (const figure of captionsByParagraph.get(paragraph.id) ?? []) {
      const clamped = clampItemText(figure.caption);
      items.push({
        sourceId: figure.id,
        paragraphId: paragraph.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        kind: 'figure-caption',
        text: clamped.text,
        orderIndex: index,
        page: figure.sourcePage,
        ...(clamped.clipped ? { clipped: true } : {}),
      });
    }
  });
  return items;
}

function assignShortIds(
  items: UnnumberedContextItem[] | StudyContextItem[],
): StudyContextItem[] {
  return items.map((item, index) => ({
    ...item,
    id: `s${index + 1}`,
  }));
}

function sumCharacters(items: Array<{ text: string }>): number {
  let total = 0;
  for (const item of items) total += item.text.length;
  return total;
}

/**
 * Deterministic priority order over items: start, end, middle, then quarters,
 * and so on. Greedy selection in this order samples across the whole chapter
 * instead of only its beginning.
 */
function evenPriorityOrder(count: number): number[] {
  if (count <= 0) return [];
  const order: number[] = [];
  const chosen = new Array<boolean>(count).fill(false);
  const take = (index: number) => {
    chosen[index] = true;
    order.push(index);
  };
  take(0);
  while (order.length < count) {
    let bestIndex = -1;
    let bestDistance = -1;
    for (let index = 0; index < count; index += 1) {
      if (chosen[index]) continue;
      let nearest = Infinity;
      for (const picked of order) {
        const distance = Math.abs(index - picked);
        if (distance < nearest) nearest = distance;
      }
      if (nearest > bestDistance) {
        bestDistance = nearest;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) break;
    take(bestIndex);
  }
  return order;
}

function isCodeBearingItem(item: { text: string; kind?: string }): boolean {
  return textLooksLikeCode(item.text, item.kind);
}

/**
 * Prioritizes code-bearing paragraphs before the even spread so interactive
 * checks keep hands-on material under sampling and compact retries.
 */
function priorityOrderForItems(
  items: Array<{ text: string; kind?: string }>,
): number[] {
  const base = evenPriorityOrder(items.length);
  const codeIndices: number[] = [];
  items.forEach((item, index) => {
    if (isCodeBearingItem(item)) codeIndices.push(index);
  });
  if (codeIndices.length === 0) return base;
  const codeSet = new Set(codeIndices);
  return [...codeIndices, ...base.filter((index) => !codeSet.has(index))];
}

function selectItemsWithinBudget<T extends { text: string; kind?: string }>(
  items: T[],
  budget: number,
  priorityOrder?: number[],
): T[] {
  if (items.length === 0) return [];
  if (budget <= 0) return [];
  if (sumCharacters(items) <= budget) return items.slice();
  const order = priorityOrder ?? priorityOrderForItems(items);
  const chosen = new Set<number>();
  let used = 0;
  for (const index of order) {
    const length = items[index].text.length;
    if (used + length <= budget) {
      chosen.add(index);
      used += length;
    }
  }
  return items.filter((_, index) => chosen.has(index));
}

function distributeProportional(
  budget: number,
  entries: Array<{ id: string; weight: number; index: number }>,
): Map<string, number> {
  const result = new Map<string, number>();
  if (entries.length === 0) return result;
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  if (totalWeight <= 0) {
    for (const entry of entries) result.set(entry.id, 0);
    return result;
  }
  let allocated = 0;
  const fractions: Array<{ id: string; fraction: number; index: number }> = [];
  for (const entry of entries) {
    const exact = (budget * entry.weight) / totalWeight;
    const whole = Math.floor(exact);
    result.set(entry.id, whole);
    allocated += whole;
    fractions.push({ id: entry.id, fraction: exact - whole, index: entry.index });
  }
  let leftover = budget - allocated;
  fractions.sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let index = 0; leftover > 0 && index < fractions.length; index += 1) {
    const target = fractions[index];
    result.set(target.id, (result.get(target.id) ?? 0) + 1);
    leftover -= 1;
  }
  return result;
}

function selectBalancedByChapter(
  scopeChapters: StoredChapter[],
  itemsByChapter: Map<string, UnnumberedContextItem[]>,
  targetChapterId: string,
  budget: number,
): Map<string, UnnumberedContextItem[]> {
  let selected = new Map<string, UnnumberedContextItem[]>();
  const eligible = scopeChapters.filter(
    (chapter) => (itemsByChapter.get(chapter.id) ?? []).length > 0,
  );
  if (eligible.length === 0) return selected;

  const totalCharacters = eligible.reduce(
    (sum, chapter) =>
      sum + sumCharacters(itemsByChapter.get(chapter.id) ?? []),
    0,
  );
  if (totalCharacters <= budget) {
    for (const chapter of eligible) {
      selected.set(chapter.id, [...(itemsByChapter.get(chapter.id) ?? [])]);
    }
    return selected;
  }

  const entries = eligible.map((chapter, index) => ({
    id: chapter.id,
    weight: chapter.id === targetChapterId ? 2 : 1,
    index,
  }));

  const minimums = new Map<string, number>();
  let minimumTotal = 0;
  for (const chapter of eligible) {
    const items = itemsByChapter.get(chapter.id) ?? [];
    let shortest = Infinity;
    for (const item of items) shortest = Math.min(shortest, item.text.length);
    minimums.set(chapter.id, shortest);
    minimumTotal += shortest;
  }

  const caps = new Map<string, number>();
  if (minimumTotal <= budget) {
    // Every chapter with readable material reserves enough for at least its
    // shortest item, then the rest of the budget follows the chapter weights.
    for (const chapter of eligible) {
      caps.set(chapter.id, minimums.get(chapter.id) ?? 0);
    }
    const remaining = budget - minimumTotal;
    const extra = distributeProportional(remaining, entries);
    for (const chapter of eligible) {
      caps.set(chapter.id, (caps.get(chapter.id) ?? 0) + (extra.get(chapter.id) ?? 0));
    }
  } else {
    // The budget cannot hold one item from every chapter; fall back to a
    // weighted split so the allocation stays deterministic.
    const weighted = distributeProportional(budget, entries);
    for (const chapter of eligible) {
      caps.set(chapter.id, weighted.get(chapter.id) ?? 0);
    }
  }

  const priorityOrders = new Map<string, number[]>();
  for (const chapter of eligible) {
    priorityOrders.set(
      chapter.id,
      priorityOrderForItems(itemsByChapter.get(chapter.id) ?? []),
    );
  }

  let used = 0;
  for (const chapter of eligible) {
    const items = itemsByChapter.get(chapter.id) ?? [];
    const picked = selectItemsWithinBudget(
      items,
      caps.get(chapter.id) ?? 0,
      priorityOrders.get(chapter.id),
    );
    selected.set(chapter.id, picked);
    used += sumCharacters(picked);
  }

  let remaining = budget - used;
  if (remaining > 0) {
    // Spend leftover budget (caused by discrete paragraph lengths) evenly across
    // chapters, giving the current chapter a second turn each round.
    const schedules: StoredChapter[][] = [eligible];
    const targetChapter = eligible.find((chapter) => chapter.id === targetChapterId);
    if (targetChapter) schedules.push([targetChapter]);
    const cursors = new Map<string, number>();
    for (const chapter of eligible) {
      cursors.set(chapter.id, 0);
    }
    let progressed = true;
    while (remaining > 0 && progressed) {
      progressed = false;
      for (const schedule of schedules) {
        for (const chapter of schedule) {
          const items = itemsByChapter.get(chapter.id) ?? [];
          const picked = selected.get(chapter.id) ?? [];
          const pickedIds = new Set(picked.map((item) => item.sourceId));
          const order = priorityOrders.get(chapter.id) ?? [];
          let cursor = cursors.get(chapter.id) ?? 0;
          while (cursor < order.length) {
            const item = items[order[cursor]];
            cursor += 1;
            if (pickedIds.has(item.sourceId)) continue;
            if (item.text.length > remaining) continue;
            picked.push(item);
            pickedIds.add(item.sourceId);
            picked.sort((a, b) => a.orderIndex - b.orderIndex);
            selected.set(chapter.id, picked);
            remaining -= item.text.length;
            progressed = true;
            break;
          }
          cursors.set(chapter.id, cursor);
          if (remaining <= 0) break;
        }
        if (remaining <= 0) break;
      }
    }
  }

  // Guarantee code-bearing material survives balanced sampling when the
  // budget can hold it, so a coding exercise remains possible.
  const alreadyHasCode = eligible.some((chapter) =>
    (selected.get(chapter.id) ?? []).some(isCodeBearingItem),
  );
  if (!alreadyHasCode) {
    const chapterOrder = new Map(eligible.map((chapter, index) => [chapter.id, index]));
    const candidates: Array<{
      chapterId: string;
      item: UnnumberedContextItem;
    }> = [];
    for (const chapter of eligible) {
      for (const item of itemsByChapter.get(chapter.id) ?? []) {
        if (isCodeBearingItem(item)) {
          candidates.push({ chapterId: chapter.id, item });
        }
      }
    }
    candidates.sort((a, b) => {
      const targetDiff =
        Number(b.chapterId === targetChapterId) -
        Number(a.chapterId === targetChapterId);
      if (targetDiff !== 0) return targetDiff;
      const kindDiff =
        Number(b.item.kind === 'code') - Number(a.item.kind === 'code');
      if (kindDiff !== 0) return kindDiff;
      return (
        a.item.text.length - b.item.text.length ||
        (chapterOrder.get(a.chapterId) ?? 0) -
          (chapterOrder.get(b.chapterId) ?? 0) ||
        a.item.orderIndex - b.item.orderIndex
      );
    });
    let used = 0;
    for (const picked of selected.values()) used += sumCharacters(picked);
    for (const candidate of candidates) {
      const working = new Map(
        [...selected.entries()].map(([chapterId, items]) => [
          chapterId,
          items.map((item) => ({ ...item })),
        ]),
      );
      let workingUsed = used;
      if (workingUsed + candidate.item.text.length > budget) {
        const removable: Array<{
          chapterId: string;
          item: UnnumberedContextItem;
          chapterRank: number;
        }> = [];
        eligible.forEach((chapter, chapterRank) => {
          for (const item of working.get(chapter.id) ?? []) {
            if (!isCodeBearingItem(item)) {
              removable.push({ chapterId: chapter.id, item, chapterRank });
            }
          }
        });
        removable.sort((a, b) => {
          const targetDiff =
            Number(a.chapterId === targetChapterId) -
            Number(b.chapterId === targetChapterId);
          if (targetDiff !== 0) return targetDiff;
          return (
            b.item.text.length - a.item.text.length ||
            a.chapterRank - b.chapterRank ||
            a.item.orderIndex - b.item.orderIndex
          );
        });
        for (const removal of removable) {
          if (workingUsed + candidate.item.text.length <= budget) break;
          const list = working.get(removal.chapterId) ?? [];
          working.set(
            removal.chapterId,
            list.filter((item) => item.sourceId !== removal.item.sourceId),
          );
          workingUsed -= removal.item.text.length;
        }
      }
      if (workingUsed + candidate.item.text.length <= budget) {
        const list = working.get(candidate.chapterId) ?? [];
        list.push(candidate.item);
        list.sort((a, b) => a.orderIndex - b.orderIndex);
        working.set(candidate.chapterId, list);
        selected = working;
        break;
      }
    }
  }

  for (const chapter of eligible) {
    const picked = selected.get(chapter.id) ?? [];
    picked.sort((a, b) => a.orderIndex - b.orderIndex);
    selected.set(chapter.id, picked);
  }
  return selected;
}

function sectionTargetTitle(
  chapter: StoredChapter,
  targetParagraphId: string,
  input: StudyContextInput,
): string {
  if (input.targetTitle?.trim()) return input.targetTitle.trim();
  const tocTitle = input.toc?.find(
    (entry) =>
      entry.targetChapterId === chapter.id &&
      entry.targetParagraphId === targetParagraphId,
  )?.title;
  if (tocTitle?.trim()) return tocTitle.trim();
  const paragraph = chapter.paragraphs.find(
    (item) => item.id === targetParagraphId,
  );
  if (paragraph?.kind === 'heading' && paragraph.text.trim()) {
    return paragraph.text.trim();
  }
  return chapter.title;
}

function objectivesWithinRange(
  chapter: StoredChapter,
  range: { startIndex: number; endIndex: number },
): StudyObjective[] {
  const indexByParagraph = new Map(
    chapter.paragraphs.map((paragraph, index) => [paragraph.id, index]),
  );
  return extractChapterObjectives(chapter).filter((objective) => {
    const index = indexByParagraph.get(objective.paragraphId);
    return (
      index !== undefined &&
      index >= range.startIndex &&
      index < range.endIndex
    );
  });
}

/**
 * Builds the material sent to the model. `chapter` includes the full current
 * chapter. With a `targetParagraphId` section target, only that section's
 * paragraphs are included (or everything through that section for cumulative
 * scopes). `upToChapter` distributes a deterministic character budget across
 * every in-scope chapter, weighting the current chapter more heavily and
 * sampling paragraphs evenly across each chapter. Material is emitted in
 * chronological reading order (oldest chapter first, current chapter last).
 */
export function buildStudyContext(input: StudyContextInput): StudyContext {
  const { chapters, scope, targetChapterId } = input;
  const figures = input.figures ?? [];
  const targetIndex = chapters.findIndex((chapter) => chapter.id === targetChapterId);
  if (targetIndex < 0) {
    throw new Error('That chapter is not available for a chapter check.');
  }
  const target = chapters[targetIndex];
  if (!isStudyableChapter(target)) {
    throw new Error('This section is not studyable. Open a chapter and try again.');
  }
  const targetParagraphId = input.targetParagraphId;
  const sectionRange = targetParagraphId
    ? studySectionRange(target, targetParagraphId, input.toc)
    : null;
  if (targetParagraphId && !sectionRange) {
    throw new Error('That section is not available for a chapter check.');
  }
  const targetTitle = targetParagraphId
    ? sectionTargetTitle(target, targetParagraphId, input)
    : undefined;
  const targetItems = itemsForChapter(target, figures, sectionRange ?? undefined);

  if (scope === 'chapter') {
    const items = assignShortIds(targetItems);
    const characters = sumCharacters(items);
    const clipped = items.some((item) => item.clipped === true);
    return {
      scope,
      targetChapterId,
      ...(targetParagraphId ? { targetParagraphId } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      charBudget: null,
      includedCharacters: characters,
      items,
      objectives: sectionRange
        ? objectivesWithinRange(target, sectionRange)
        : extractChapterObjectives(target),
      chapters: [
        {
          id: target.id,
          title: target.title,
          orderIndex: target.orderIndex,
          included: items.length > 0,
          truncated: clipped,
          includedCharacterCount: characters,
        },
      ],
      includedChapterIds: items.length > 0 ? [target.id] : [],
      omittedChapterIds: items.length > 0 ? [] : [target.id],
      truncated: clipped,
      currentChapterTruncated: clipped,
      omittedEarlierMaterial: false,
    };
  }

  const budget = Math.max(1, Math.floor(input.charBudget ?? STUDY_DEFAULT_CHAR_BUDGET));
  // Front/back matter never enters "Everything up to here" context.
  const scopeChapters = chapters
    .slice(0, targetIndex + 1)
    .filter(isStudyableChapter);
  const itemsByChapter = new Map<string, UnnumberedContextItem[]>();
  for (const chapter of scopeChapters) {
    const range =
      chapter.id === target.id && sectionRange
        ? { startIndex: 0, endIndex: sectionRange.endIndex }
        : undefined;
    itemsByChapter.set(chapter.id, itemsForChapter(chapter, figures, range));
  }

  const selectedByChapter = selectBalancedByChapter(
    scopeChapters,
    itemsByChapter,
    target.id,
    budget,
  );

  // Emit material in reading order: oldest chapter first, target chapter last.
  const selectedRaw: UnnumberedContextItem[] = [];
  for (const chapter of scopeChapters) {
    selectedRaw.push(...(selectedByChapter.get(chapter.id) ?? []));
  }
  const items = assignShortIds(selectedRaw);

  const chapterMeta: StudyContextChapter[] = scopeChapters.map((chapter) => {
    const all = itemsByChapter.get(chapter.id) ?? [];
    const taken = selectedByChapter.get(chapter.id) ?? [];
    const clipped = taken.some((item) => item.clipped === true);
    return {
      id: chapter.id,
      title: chapter.title,
      orderIndex: chapter.orderIndex,
      included: taken.length > 0,
      truncated: taken.length < all.length || clipped,
      includedCharacterCount: sumCharacters(taken),
    };
  });

  const targetTaken = selectedByChapter.get(target.id) ?? [];
  const targetAll = itemsByChapter.get(target.id) ?? [];
  const currentChapterTruncated =
    targetTaken.length < targetAll.length ||
    targetTaken.some((item) => item.clipped === true);
  const omittedEarlierMaterial = scopeChapters
    .slice(0, targetIndex)
    .some((chapter) => {
      const taken = selectedByChapter.get(chapter.id) ?? [];
      const all = itemsByChapter.get(chapter.id) ?? [];
      return (
        taken.length < all.length ||
        taken.some((item) => item.clipped === true)
      );
    });
  const includedChapterIds = chapterMeta
    .filter((chapter) => chapter.included)
    .map((chapter) => chapter.id);
  const omittedChapterIds = chapterMeta
    .filter((chapter) => !chapter.included)
    .map((chapter) => chapter.id);

  return {
    scope,
    targetChapterId,
    ...(targetParagraphId ? { targetParagraphId } : {}),
    ...(targetTitle ? { targetTitle } : {}),
    charBudget: budget,
    includedCharacters: sumCharacters(items),
    items,
    objectives: scopeChapters.flatMap((chapter) =>
      chapter.id === target.id && sectionRange
        ? objectivesWithinRange(chapter, {
            startIndex: 0,
            endIndex: sectionRange.endIndex,
          })
        : extractChapterObjectives(chapter),
    ),
    chapters: chapterMeta,
    includedChapterIds,
    omittedChapterIds,
    truncated: currentChapterTruncated || omittedEarlierMaterial,
    currentChapterTruncated,
    omittedEarlierMaterial,
  };
}

function contextFromItems(
  base: StudyContext,
  items: StudyContextItem[],
): StudyContext {
  const orderBySourceId = new Map(
    base.items.map((item, index) => [item.sourceId, index]),
  );
  const numbered = [...items].sort(
    (a, b) => (orderBySourceId.get(a.sourceId) ?? 0) - (orderBySourceId.get(b.sourceId) ?? 0),
  );
  const totalByChapter = new Map<string, number>();
  for (const item of base.items) {
    totalByChapter.set(item.chapterId, (totalByChapter.get(item.chapterId) ?? 0) + 1);
  }
  const selectedItemsByChapter = new Map<string, StudyContextItem[]>();
  for (const item of numbered) {
    const list = selectedItemsByChapter.get(item.chapterId) ?? [];
    list.push(item);
    selectedItemsByChapter.set(item.chapterId, list);
  }
  const chapters = base.chapters
    .filter((chapter) => selectedItemsByChapter.has(chapter.id))
    .map((chapter) => {
      const selectedItems = selectedItemsByChapter.get(chapter.id) ?? [];
      const total = totalByChapter.get(chapter.id) ?? selectedItems.length;
      return {
        ...chapter,
        included: selectedItems.length > 0,
        truncated:
          chapter.truncated ||
          selectedItems.length < total ||
          selectedItems.some((item) => item.clipped === true),
        includedCharacterCount: sumCharacters(selectedItems),
      };
    });
  const includedChapterIds = chapters
    .filter((chapter) => chapter.included)
    .map((chapter) => chapter.id);
  const targetChapter = chapters.find(
    (chapter) => chapter.id === base.targetChapterId,
  );
  const currentChapterTruncated = targetChapter?.truncated ?? false;
  const omittedEarlierMaterial = chapters.some(
    (chapter) =>
      chapter.id !== base.targetChapterId && chapter.truncated,
  );
  const includedIds = new Set(chapters.map((chapter) => chapter.id));
  const objectives = base.objectives.filter((objective) =>
    includedIds.has(objective.chapterId),
  );
  return {
    ...base,
    includedCharacters: sumCharacters(numbered),
    items: numbered,
    objectives,
    chapters,
    includedChapterIds,
    omittedChapterIds: [],
    truncated: currentChapterTruncated || omittedEarlierMaterial,
    currentChapterTruncated,
    omittedEarlierMaterial,
  };
}

/** Selects a whole-item subset evenly across the context for compact prompts. */
export function excerptStudyContext(
  context: StudyContext,
  maxCharacters: number,
): StudyContext {
  const items = selectItemsWithinBudget(context.items, Math.max(1, maxCharacters));
  return contextFromItems(context, items);
}

/** Builds a sub-context for one material chunk or retry excerpt. */
export function subsetStudyContext(
  context: StudyContext,
  items: StudyContextItem[],
): StudyContext {
  return contextFromItems(context, items);
}

export function formatStudyContextForPrompt(context: StudyContext): string {
  const lines: string[] = [];
  lines.push('Chapters in scope, oldest to newest:');
  for (const chapter of context.chapters) {
    const marker =
      chapter.id === context.targetChapterId ? ' (current chapter)' : '';
    const status = !chapter.included
      ? ' [not included]'
      : chapter.truncated
        ? ' [partly included]'
        : '';
    lines.push(`- ${chapter.title}${marker}${status}`);
  }
  if (context.targetParagraphId && context.targetTitle) {
    const targetChapter = context.chapters.find(
      (chapter) => chapter.id === context.targetChapterId,
    );
    lines.push(
      context.scope === 'chapter'
        ? `Target section: “${context.targetTitle}” in “${targetChapter?.title ?? ''}”. Only this section is in scope.`
        : `Target section: “${context.targetTitle}” in “${targetChapter?.title ?? ''}”. Material is included from the start through the end of this section.`,
    );
  }
  if (context.omittedEarlierMaterial) {
    lines.push(
      'Note: to fit the length limit, only part of the material in scope is supplied below; some earlier chapters or passages were left out. Base every question only on the material supplied below.',
    );
  }
  if (context.currentChapterTruncated) {
    lines.push(
      'Note: the current chapter is long, so only a bounded sample of its material is supplied below rather than every paragraph. Base every question only on the material supplied below.',
    );
  }
  if (context.objectives.length > 0) {
    lines.push('', 'Author-stated objectives and key takeaways:');
    for (const objective of context.objectives) {
      const marker =
        objective.chapterId === context.targetChapterId
          ? `${objective.chapterTitle}, current chapter`
          : objective.chapterTitle;
      lines.push(`- [${marker}] ${objective.text}`);
    }
    lines.push(
      'Use these stated objectives and takeaways as the blueprint for the questions: cover each listed objective proportionally when enough questions are requested.',
    );
  }

  lines.push('', 'Citation id legend:');
  for (const item of context.items) {
    const page =
      typeof item.page === 'number' && Number.isFinite(item.page)
        ? `, page ${item.page}`
        : '';
    const source =
      item.kind === 'figure-caption'
        ? `figure caption ${item.sourceId} (anchored to paragraph ${item.paragraphId})`
        : `paragraph ${item.sourceId}`;
    const clipped = item.clipped ? ', excerpted' : '';
    lines.push(
      `- ${item.id} = ${source}, chapter "${item.chapterTitle}"${page}${clipped}`,
    );
  }

  let lastChapterId: string | null = null;
  for (const item of context.items) {
    if (item.chapterId !== lastChapterId) {
      const isTarget = item.chapterId === context.targetChapterId;
      lines.push(
        '',
        `=== ${isTarget ? 'CURRENT CHAPTER' : 'EARLIER CHAPTER'}: ${item.chapterTitle} ===`,
      );
      lastChapterId = item.chapterId;
    }
    lines.push(`[${item.id}] ${item.text}`);
  }
  return lines.join('\n');
}
