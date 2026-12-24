import type { StoredChapter, TocEntry } from '../../types';
import {
  isNonMaterialHeading,
  isStudyableChapter,
  isStudyableParagraph,
  normalizeStudyHeading,
  studyableChapterParagraphs,
} from './material';

export interface StudyTarget {
  key: string;
  chapterId: string;
  chapterTitle: string;
  /** Paragraph anchor for a section target; absent for a whole-chapter target. */
  paragraphId?: string;
  title: string;
  kind: 'chapter' | 'section';
  depth: number;
}

export function studyChapterTargetKey(chapterId: string): string {
  return `chapter:${chapterId}`;
}

export function studySectionTargetKey(
  chapterId: string,
  paragraphId: string,
): string {
  return `section:${chapterId}:${paragraphId}`;
}

export function isSectionStudyTarget(target: StudyTarget): boolean {
  return target.kind === 'section' && Boolean(target.paragraphId);
}

function paragraphIndexById(chapter: StoredChapter): Map<string, number> {
  return new Map(
    chapter.paragraphs.map((paragraph, index) => [paragraph.id, index]),
  );
}

function tocEntriesForChapter(
  chapter: StoredChapter,
  toc: TocEntry[] | undefined,
): TocEntry[] {
  if (!toc || toc.length === 0) return [];
  const indexById = paragraphIndexById(chapter);
  return toc
    .filter((entry) => entry.targetChapterId === chapter.id)
    .filter((entry) => indexById.has(entry.targetParagraphId))
    .sort(
      (a, b) =>
        (indexById.get(a.targetParagraphId) ?? 0) -
          (indexById.get(b.targetParagraphId) ?? 0) ||
        a.orderIndex - b.orderIndex,
    );
}

function isChapterLevelTocEntry(
  entry: TocEntry,
  chapter: StoredChapter,
): boolean {
  if (entry.depth > 0) return false;
  const normalizedTitle = normalizeStudyHeading(entry.title);
  const normalizedChapter = normalizeStudyHeading(chapter.title);
  if (normalizedTitle === normalizedChapter) return true;
  const anchorIndex = chapter.paragraphs.findIndex(
    (paragraph) => paragraph.id === entry.targetParagraphId,
  );
  if (anchorIndex !== 0) return false;
  const anchor = chapter.paragraphs[0];
  return (
    anchor?.kind === 'heading' &&
    normalizeStudyHeading(anchor.text) === normalizedChapter
  );
}

function sectionRangeHasMaterial(
  chapter: StoredChapter,
  targetParagraphId: string,
  toc: TocEntry[] | undefined,
): boolean {
  const range = studySectionRange(chapter, targetParagraphId, toc);
  if (!range) return false;
  const paragraphs = chapter.paragraphs
    .slice(range.startIndex, range.endIndex)
    .filter(isStudyableParagraph);
  return paragraphs.length > 0;
}

/**
 * Deterministic section span inside a chapter. The section starts at the
 * target paragraph and ends before the next heading/sibling TOC target at the
 * same or higher level (or at the end of the chapter).
 */
export function studySectionRange(
  chapter: StoredChapter,
  targetParagraphId: string,
  toc?: TocEntry[],
): { startIndex: number; endIndex: number } | null {
  const startIndex = chapter.paragraphs.findIndex(
    (paragraph) => paragraph.id === targetParagraphId,
  );
  if (startIndex < 0) return null;
  const entries = tocEntriesForChapter(chapter, toc);
  const selectedEntry = entries.find(
    (entry) => entry.targetParagraphId === targetParagraphId,
  );
  const targetDepth = selectedEntry?.depth;
  const indexById = paragraphIndexById(chapter);
  let endIndex = chapter.paragraphs.length;

  if (selectedEntry) {
    for (const entry of entries) {
      if (entry.id === selectedEntry.id) continue;
      if (entry.orderIndex <= selectedEntry.orderIndex) continue;
      const anchorIndex = indexById.get(entry.targetParagraphId);
      if (anchorIndex === undefined || anchorIndex <= startIndex) continue;
      if (targetDepth !== undefined && entry.depth <= targetDepth) {
        let boundary = anchorIndex;
        // TOC entries often anchor at the first body paragraph under a
        // heading; end the previous section before that heading.
        for (let index = anchorIndex; index > startIndex; index -= 1) {
          if (chapter.paragraphs[index].kind === 'heading') {
            boundary = index;
            break;
          }
        }
        endIndex = Math.min(endIndex, boundary);
        break;
      }
    }
  }

  const headingDepths = new Map<string, number>();
  for (const entry of entries) {
    const paragraph = chapter.paragraphs[indexById.get(entry.targetParagraphId) ?? -1];
    if (paragraph?.kind === 'heading') {
      const existing = headingDepths.get(entry.targetParagraphId);
      if (existing === undefined || entry.depth < existing) {
        headingDepths.set(entry.targetParagraphId, entry.depth);
      }
    }
  }

  for (let index = startIndex + 1; index < endIndex; index += 1) {
    const paragraph = chapter.paragraphs[index];
    if (paragraph.kind !== 'heading') continue;
    const depth = headingDepths.get(paragraph.id);
    if (targetDepth === undefined) {
      // Without TOC levels, the next heading closes the section.
      endIndex = index;
      break;
    }
    if (depth !== undefined && depth <= targetDepth) {
      endIndex = index;
      break;
    }
  }

  if (endIndex <= startIndex) return null;
  return { startIndex, endIndex };
}

/**
 * Lists studyable targets for the Study picker: each genuine instructional
 * chapter plus its TOC/heading sections. Front matter and non-material
 * headings are excluded.
 */
export function listStudyTargets(
  chapters: StoredChapter[],
  toc?: TocEntry[],
): StudyTarget[] {
  const targets: StudyTarget[] = [];
  for (const chapter of chapters) {
    if (!isStudyableChapter(chapter)) continue;
    targets.push({
      key: studyChapterTargetKey(chapter.id),
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      title: chapter.title,
      kind: 'chapter',
      depth: 0,
    });

    const entries = tocEntriesForChapter(chapter, toc);
    const indexById = paragraphIndexById(chapter);
    const seenAnchors = new Set<string>();
    const seenSectionTitles = new Set<string>();
    const sections: Array<StudyTarget & { order: number; tie: number }> = [];

    entries.forEach((entry, tie) => {
      if (isChapterLevelTocEntry(entry, chapter)) return;
      if (isNonMaterialHeading(entry.title)) return;
      const anchorIndex = indexById.get(entry.targetParagraphId);
      if (anchorIndex === undefined) return;
      const key = studySectionTargetKey(
        chapter.id,
        entry.targetParagraphId,
      );
      if (seenAnchors.has(key)) return;
      if (!sectionRangeHasMaterial(chapter, entry.targetParagraphId, toc)) {
        return;
      }
      const titleKey = normalizeStudyHeading(entry.title);
      if (titleKey) seenSectionTitles.add(titleKey);
      seenAnchors.add(key);
      sections.push({
        key,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        paragraphId: entry.targetParagraphId,
        title: entry.title.trim() || chapter.title,
        kind: 'section',
        depth: entry.depth,
        order: anchorIndex,
        tie,
      });
    });

    const normalizedChapterTitle = normalizeStudyHeading(chapter.title);
    chapter.paragraphs.forEach((paragraph, index) => {
      if (paragraph.kind !== 'heading') return;
      const heading = paragraph.text.trim();
      if (!heading || isNonMaterialHeading(heading)) return;
      if (normalizeStudyHeading(heading) === normalizedChapterTitle) return;
      const key = studySectionTargetKey(chapter.id, paragraph.id);
      if (seenAnchors.has(key)) return;
      if (seenSectionTitles.has(normalizeStudyHeading(heading))) return;
      if (!sectionRangeHasMaterial(chapter, paragraph.id, toc)) return;
      const tocDepth = entries
        .filter((entry) => entry.targetParagraphId === paragraph.id)
        .reduce<number | undefined>(
          (current, entry) =>
            current === undefined || entry.depth < current
              ? entry.depth
              : current,
          undefined,
        );
      seenAnchors.add(key);
      sections.push({
        key,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        paragraphId: paragraph.id,
        title: heading,
        kind: 'section',
        depth: tocDepth ?? 0,
        order: index,
        tie: 1_000 + index,
      });
    });

    sections.sort((a, b) => a.order - b.order || a.tie - b.tie);
    for (const section of sections) {
      const { order: _order, tie: _tie, ...target } = section;
      targets.push(target);
    }
  }
  return targets;
}

export function findStudyTarget(
  targets: StudyTarget[],
  chapterId: string,
  paragraphId?: string,
): StudyTarget | null {
  if (paragraphId) {
    return (
      targets.find(
        (target) =>
          target.kind === 'section' &&
          target.chapterId === chapterId &&
          target.paragraphId === paragraphId,
      ) ?? null
    );
  }
  return (
    targets.find(
      (target) => target.kind === 'chapter' && target.chapterId === chapterId,
    ) ?? null
  );
}

function chapterIndex(chapters: StoredChapter[], chapterId: string): number {
  return chapters.findIndex((chapter) => chapter.id === chapterId);
}

/**
 * True when "Everything up to here" has earlier material for the selected
 * target. For a section target, earlier sections of the same chapter count.
 */
export function hasPriorStudyMaterial(
  chapters: StoredChapter[],
  target: StudyTarget,
  toc?: TocEntry[],
): boolean {
  const targetChapterIndex = chapterIndex(chapters, target.chapterId);
  if (targetChapterIndex < 0) return false;
  if (
    chapters
      .slice(0, targetChapterIndex)
      .some((chapter) => studyableChapterParagraphs(chapter).length > 0)
  ) {
    return true;
  }
  if (target.kind !== 'section' || !target.paragraphId) return false;
  const chapter = chapters[targetChapterIndex];
  const range = studySectionRange(chapter, target.paragraphId, toc);
  if (!range || range.startIndex <= 0) return false;
  const studyableIds = new Set(
    studyableChapterParagraphs(chapter).map((paragraph) => paragraph.id),
  );
  return chapter.paragraphs
    .slice(0, range.startIndex)
    .some((paragraph) => studyableIds.has(paragraph.id));
}
