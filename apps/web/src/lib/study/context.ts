import type {
  Figure,
  Paragraph,
  ParagraphKind,
  StoredChapter,
  StudyScope,
} from '../../types';

export const STUDY_DEFAULT_CHAR_BUDGET = 24_000;

export interface StudyContextItem {
  /** Stable id shared with the model for citation. */
  id: string;
  /** Reader paragraph id used for source deep links. */
  paragraphId: string;
  chapterId: string;
  chapterTitle: string;
  kind: ParagraphKind | 'figure-caption';
  text: string;
  orderIndex: number;
  page?: number;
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
  charBudget: number | null;
  includedCharacters: number;
  /** Target chapter items first, then earlier chapters nearest to oldest. */
  items: StudyContextItem[];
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
  scope: StudyScope;
  charBudget?: number;
}

function isReadableParagraph(paragraph: Paragraph): boolean {
  return paragraph.kind !== 'pagePlaceholder' && paragraph.text.trim().length > 0;
}

function itemsForChapter(
  chapter: StoredChapter,
  figures: Figure[],
): StudyContextItem[] {
  const paragraphIds = new Set(chapter.paragraphs.map((p) => p.id));
  const captionsByParagraph = new Map<string, Figure[]>();
  const chapterFigures = figures
    .filter(
      (figure) =>
        figure.chapterId === chapter.id &&
        figure.caption.trim().length > 0 &&
        Boolean(figure.beforeParagraphId) &&
        paragraphIds.has(figure.beforeParagraphId as string),
    )
    .sort((a, b) => a.orderIndex - b.orderIndex);
  for (const figure of chapterFigures) {
    const anchorId = figure.beforeParagraphId as string;
    const list = captionsByParagraph.get(anchorId) ?? [];
    list.push(figure);
    captionsByParagraph.set(anchorId, list);
  }

  const items: StudyContextItem[] = [];
  chapter.paragraphs.forEach((paragraph, index) => {
    if (isReadableParagraph(paragraph)) {
      items.push({
        id: paragraph.id,
        paragraphId: paragraph.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        kind: paragraph.kind,
        text: paragraph.text.trim(),
        orderIndex: index,
        page: paragraph.sourcePage,
      });
    }
    for (const figure of captionsByParagraph.get(paragraph.id) ?? []) {
      items.push({
        id: figure.id,
        paragraphId: paragraph.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        kind: 'figure-caption',
        text: figure.caption.trim(),
        orderIndex: index,
        page: figure.sourcePage,
      });
    }
  });
  return items;
}

function sumCharacters(items: StudyContextItem[]): number {
  let total = 0;
  for (const item of items) total += item.text.length;
  return total;
}

/**
 * Builds the material sent to the model. `chapter` includes the full current
 * chapter. `upToChapter` always takes the current chapter first, then earlier
 * chapters nearest-to-oldest within a deterministic character budget, cutting
 * only at paragraph boundaries. Chapter titles for the whole scope are kept.
 */
export function buildStudyContext(input: StudyContextInput): StudyContext {
  const { chapters, scope, targetChapterId } = input;
  const figures = input.figures ?? [];
  const targetIndex = chapters.findIndex((chapter) => chapter.id === targetChapterId);
  if (targetIndex < 0) {
    throw new Error('That chapter is not available for a chapter check.');
  }
  const target = chapters[targetIndex];
  const targetItems = itemsForChapter(target, figures);

  if (scope === 'chapter') {
    const characters = sumCharacters(targetItems);
    return {
      scope,
      targetChapterId,
      charBudget: null,
      includedCharacters: characters,
      items: targetItems,
      chapters: [
        {
          id: target.id,
          title: target.title,
          orderIndex: target.orderIndex,
          included: targetItems.length > 0,
          truncated: false,
          includedCharacterCount: characters,
        },
      ],
      includedChapterIds: targetItems.length > 0 ? [target.id] : [],
      omittedChapterIds: targetItems.length > 0 ? [] : [target.id],
      truncated: false,
      currentChapterTruncated: false,
      omittedEarlierMaterial: false,
    };
  }

  const budget = Math.max(1, Math.floor(input.charBudget ?? STUDY_DEFAULT_CHAR_BUDGET));
  const scopeChapters = chapters.slice(0, targetIndex + 1);
  const itemsByChapter = new Map<string, StudyContextItem[]>();
  for (const chapter of scopeChapters) {
    itemsByChapter.set(chapter.id, itemsForChapter(chapter, figures));
  }

  let used = 0;
  const takenByChapter = new Map<string, StudyContextItem[]>();
  const truncatedChapterIds = new Set<string>();

  const takePrefix = (chapterId: string, items: StudyContextItem[]) => {
    const taken: StudyContextItem[] = [];
    for (const item of items) {
      if (used + item.text.length > budget) {
        truncatedChapterIds.add(chapterId);
        break;
      }
      used += item.text.length;
      taken.push(item);
    }
    if (taken.length < items.length) truncatedChapterIds.add(chapterId);
    takenByChapter.set(chapterId, taken);
  };

  // Current chapter material always has first claim on the budget.
  takePrefix(target.id, targetItems);
  for (let index = targetIndex - 1; index >= 0; index -= 1) {
    const chapter = scopeChapters[index];
    const items = itemsByChapter.get(chapter.id) ?? [];
    if (used >= budget) {
      if (items.length > 0) truncatedChapterIds.add(chapter.id);
      continue;
    }
    takePrefix(chapter.id, items);
  }

  const items: StudyContextItem[] = [];
  for (const item of takenByChapter.get(target.id) ?? []) items.push(item);
  for (let index = targetIndex - 1; index >= 0; index -= 1) {
    for (const item of takenByChapter.get(scopeChapters[index].id) ?? []) {
      items.push(item);
    }
  }

  const chapterMeta: StudyContextChapter[] = scopeChapters.map((chapter) => {
    const taken = takenByChapter.get(chapter.id) ?? [];
    return {
      id: chapter.id,
      title: chapter.title,
      orderIndex: chapter.orderIndex,
      included: taken.length > 0,
      truncated: truncatedChapterIds.has(chapter.id),
      includedCharacterCount: sumCharacters(taken),
    };
  });

  const currentChapterTruncated = (takenByChapter.get(target.id) ?? []).length < targetItems.length;
  const omittedEarlierMaterial = scopeChapters
    .slice(0, targetIndex)
    .some(
      (chapter) =>
        (takenByChapter.get(chapter.id) ?? []).length <
        (itemsByChapter.get(chapter.id) ?? []).length,
    );
  const includedChapterIds = chapterMeta
    .filter((chapter) => chapter.included)
    .map((chapter) => chapter.id);
  const omittedChapterIds = chapterMeta
    .filter((chapter) => !chapter.included)
    .map((chapter) => chapter.id);

  return {
    scope,
    targetChapterId,
    charBudget: budget,
    includedCharacters: used,
    items,
    chapters: chapterMeta,
    includedChapterIds,
    omittedChapterIds,
    truncated: currentChapterTruncated || omittedEarlierMaterial,
    currentChapterTruncated,
    omittedEarlierMaterial,
  };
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
  if (context.omittedEarlierMaterial) {
    lines.push(
      'Note: some earlier material was left out to fit the length limit. Base every question only on the material supplied below.',
    );
  }
  if (context.currentChapterTruncated) {
    lines.push(
      'Note: the current chapter is long, so only its first part is supplied below. Base every question only on the material supplied below.',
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
    const label =
      item.kind === 'figure-caption'
        ? `${item.id} (figure caption, anchored to paragraph ${item.paragraphId})`
        : item.id;
    lines.push(`[${label}] ${item.text}`);
  }
  return lines.join('\n');
}
