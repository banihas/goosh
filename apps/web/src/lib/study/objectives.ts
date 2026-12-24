import type { Paragraph, StoredChapter } from '../../types';
import {
  isStudyableChapter,
  normalizeStudyHeading,
  studyableChapterParagraphs,
} from './material';

export interface StudyObjective {
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  text: string;
}

const MAX_OBJECTIVES_PER_CHAPTER = 12;
const MAX_OBJECTIVE_CHARS = 320;

const OBJECTIVE_HEADING_PATTERNS: RegExp[] = [
  /^(?:(?:learning|chapter|section|unit)\s+)*objectives?$/,
  /^(?:(?:learning|chapter|section|unit)\s+)*goals?$/,
  /^what you will learn$/,
  /^in this chapter$/,
  /^key\s+(?:concepts?|points?|ideas?|takeaways?|terms?)$/,
  /^(?:chapter\s+)?summary$/,
  /^(?:chapter\s+)?summary\s*(?:and|&)\s*(?:key\s+)?takeaways?$/,
  /^(?:chapter\s+)?(?:key\s+)?takeaways?$/,
  /^(?:chapter\s+)?recap$/,
];

const INLINE_OBJECTIVE_LABEL_RE =
  /^(?:learning\s+)?(?:objectives?|goals?|key\s+(?:concepts?|points?|takeaways?)|takeaways?|what\s+you\s+will\s+learn)\s*[:\-]\s*(.+)$/i;

const OBJECTIVE_INTRO_RE =
  /\b(?:after\s+(?:reading|studying|completing|finishing)\s+this\s+(?:chapter|section|unit)|by\s+the\s+end\s+of\s+this\s+(?:chapter|section|unit)|in\s+this\s+(?:chapter|section|unit)|this\s+(?:chapter|section|unit)\s+(?:will|is\s+designed\s+to|aims\s+to)|you\s+will\s+(?:be\s+able\s+to|learn(?:\s+how\s+to|\s+about)?|understand\s+how|understand\s+the|know\s+how|discover|explore))\b/i;

const BULLET_LINE_RE =
  /^(?:[•●▪◦‣·*\-–—]|(?:\d{1,2}|[a-z]|[ivxlcdm]{1,5})[.)])\s+(.+)$/i;

function clipObjective(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_OBJECTIVE_CHARS) return normalized;
  return `${normalized.slice(0, MAX_OBJECTIVE_CHARS - 1).trimEnd()}…`;
}

function objectiveKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isObjectiveHeading(text: string): boolean {
  const normalized = normalizeStudyHeading(text);
  if (!normalized) return false;
  return OBJECTIVE_HEADING_PATTERNS.some((pattern) => pattern.test(normalized));
}

function bulletLines(text: string): string[] | null {
  const lines = text.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0);
  if (!firstNonEmpty || !BULLET_LINE_RE.test(firstNonEmpty.trim())) return null;
  const items: string[] = [];
  let current: string | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = BULLET_LINE_RE.exec(trimmed);
    if (match) {
      if (current) items.push(current);
      current = match[1].trim();
    } else if (current) {
      current = `${current} ${trimmed}`;
    }
  }
  if (current) items.push(current);
  return items.length > 0 ? items : null;
}

function listItems(paragraph: Paragraph): string[] | null {
  const bullets = bulletLines(paragraph.text);
  if (bullets) return bullets;
  if (paragraph.kind === 'listItem') {
    const text = paragraph.text.replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const fragments = splitObjectiveFragments(text);
    return fragments.length > 0 ? fragments : [text];
  }
  return null;
}

function splitObjectiveFragments(text: string): string[] {
  const semicolonParts = text
    .split(/\s*;\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  const fragments: string[] = [];
  for (const part of semicolonParts) {
    const sentences = part
      .split(/(?<=[.!?])\s+(?=[A-Z0-9“"'(])/u)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    fragments.push(...sentences);
  }
  return fragments;
}

function introObjectives(paragraph: Paragraph): {
  items: string[];
  collectFollowing: boolean;
} | null {
  const text = paragraph.text.trim();
  const match = OBJECTIVE_INTRO_RE.exec(text);
  if (!match) return null;
  const withoutBullets = bulletLines(text);
  if (withoutBullets) {
    return { items: withoutBullets, collectFollowing: false };
  }
  const matchText = match[0].trim();
  const remainder = text.slice(match.index + matchText.length).trim();
  const colon = text.indexOf(':', match.index + matchText.length);
  if (colon >= 0) {
    const afterColon = text.slice(colon + 1).trim();
    if (!afterColon) {
      return { items: [], collectFollowing: true };
    }
    const items = splitObjectiveFragments(afterColon);
    if (items.length > 0) return { items, collectFollowing: false };
  }
  const normalized = remainder.replace(/^[,.:;\-–—]+\s*/, '').trim();
  if (!normalized) return { items: [], collectFollowing: true };
  const items = splitObjectiveFragments(normalized);
  return { items: items.length > 0 ? items : [normalized], collectFollowing: false };
}

function inlineObjective(paragraph: Paragraph): string[] | null {
  const text = paragraph.text.trim();
  if (/\r?\n/.test(text)) return null;
  const match = INLINE_OBJECTIVE_LABEL_RE.exec(text);
  if (!match) return null;
  const remainder = match[1].trim();
  if (!remainder) return null;
  if (/^$/u.test(remainder)) return null;
  const parts = splitObjectiveFragments(remainder);
  return parts.length > 0 ? parts : [remainder];
}

/**
 * Extracts author-stated learning objectives and key takeaways deterministically.
 * Handles objective/goal sections, "After reading this chapter..." leads,
 * "In this chapter"/"What you will learn" sections, key concepts, and summary
 * or takeaways bullet lists at the start or end of a chapter.
 */
export function extractChapterObjectives(chapter: StoredChapter): StudyObjective[] {
  if (!isStudyableChapter(chapter)) return [];
  const objectives: StudyObjective[] = [];
  const seen = new Set<string>();
  const push = (paragraph: Paragraph, raw: string) => {
    if (objectives.length >= MAX_OBJECTIVES_PER_CHAPTER) return;
    const text = clipObjective(raw);
    if (text.length < 3) return;
    const key = objectiveKey(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    objectives.push({
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      paragraphId: paragraph.id,
      text,
    });
  };

  let sectionActive = false;
  let sawSectionList = false;
  let pendingIntro = false;
  for (const paragraph of studyableChapterParagraphs(chapter)) {
    const text = paragraph.text.trim();
    if (!text) continue;
    const isHeading =
      paragraph.kind === 'heading' ||
      (text.length <= 72 && isObjectiveHeading(text));

    if (isHeading) {
      if (isObjectiveHeading(text)) {
        sectionActive = true;
        sawSectionList = false;
        pendingIntro = false;
      } else {
        sectionActive = false;
        sawSectionList = false;
        pendingIntro = false;
      }
      continue;
    }

    const inline = inlineObjective(paragraph);
    if (inline) {
      for (const item of inline) push(paragraph, item);
      pendingIntro = false;
      continue;
    }

    const intro = introObjectives(paragraph);
    if (intro) {
      if (intro.items.length > 0) {
        for (const item of intro.items) push(paragraph, item);
        pendingIntro = false;
      } else {
        pendingIntro = intro.collectFollowing;
      }
      sectionActive = false;
      continue;
    }

    if (pendingIntro) {
      const items = listItems(paragraph);
      if (items) {
        for (const item of items) push(paragraph, item);
      } else if (text.length <= 500) {
        for (const fragment of splitObjectiveFragments(text)) {
          push(paragraph, fragment);
        }
      }
      pendingIntro = false;
      continue;
    }

    if (sectionActive) {
      const items = listItems(paragraph);
      if (items) {
        for (const item of items) push(paragraph, item);
        sawSectionList = true;
      } else {
        // Once a bulleted objective list ends, following chapter prose is not
        // an objective. A single short prose paragraph under a goals/summary
        // heading is kept as the stated key point.
        if (!sawSectionList && text.length <= 480) {
          push(paragraph, text);
        }
        sectionActive = false;
        sawSectionList = false;
      }
    }
  }
  return objectives;
}
