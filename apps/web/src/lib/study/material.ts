import type { Paragraph, StoredChapter } from '../../types';

/**
 * Deterministic study-material eligibility.
 *
 * Front/back matter and non-instructional placeholders must never be offered
 * for a chapter check or included in "Everything up to here" material. Titles
 * are matched exactly after normalizing numbering/punctuation, and content
 * signals catch TOC/copyright/image-only material when the title is ambiguous.
 * Genuine instructional titles (Introduction, Summary, Appendices) stay
 * studyable.
 */

const NON_MATERIAL_TITLE_PATTERNS: RegExp[] = [
  /^(?:front\s?matter|frontmatter)$/,
  /^(?:cover(?:\s+page)?|front\s+cover|book\s+cover|back\s+cover|title(?:\s+page)?|half(?:\s+|-)?title(?:\s+page)?|frontispiece)$/,
  /^(?:copyright(?:\s+(?:page|notice|information))?|copyright\s*(?:©|\(c\))?\s*\d{4}|publication\s+(?:data|details|information)|publishing\s+(?:data|details)|publisher(?:'s)?\s+note|imprint|colophon|isbn|library\s+of\s+congress(?:\s+cataloging.*)?)$/,
  /^(?:(?:table\s+of\s+)?contents(?:\s+at\s+a\s+glance)?|brief\s+contents|detailed\s+contents|toc)$/,
  /^(?:list\s+of\s+(?:figures|tables|illustrations|abbreviations|symbols|maps|plates).*)$/,
  /^(?:dedication|dedications)$/,
  /^(?:acknowledg(?:e)?ments?|acknowledg(?:e)?ment(?:\s+page)?)(?:\s+.*)?$/,
  /^(?:preface|prefaces|foreword|forewords|prefatory\s+note|editor'?s\s+preface|author'?s\s+preface|translator'?s\s+preface)(?:\s+.*)?$/,
  /^(?:about\s+the\s+(?:author|authors|author's|editor|editors|contributors?|book)|about\s+(?:this|the)\s+book|notes?\s+on\s+(?:the\s+)?contributors?|contributors?|author(?:'s)?\s+(?:bio(?:graphy)?|note))$/,
  /^(?:index|indexes|indices|subject\s+index|author\s+index|name\s+index|title\s+index)(?:\s+.*)?$/,
  /^(?:bibliography|bibliographies|references|works\s+cited|selected\s+references|further\s+reading|suggested\s+reading|sources)(?:\s+.*)?$/,
  /^(?:blank(?:\s+page)?|this\s+page\s+intentionally\s+left\s+blank)$/,
  /^(?:praise\s+for.*|also\s+by.*|other\s+documents\s+by.*|permissions?|credits|illustration\s+credits|image\s+credits)$/,
];

const TOC_LINE_RE = /(?:\.{3,}|…{2,}|·{3,})\s*\d+\b|\t+\s*\d+\s*$/;
const PLACEHOLDER_RE =
  /^(?:\[\s*(?:image|photo|figure|illustration|blank|blank page|page intentionally left blank)\s*\]|image|photo|figure|illustration|blank page|this page intentionally left blank)$/i;
const COPYRIGHT_NOTICE_RE =
  /\bISBN(?:-1[03])?\b/i;
const PUBLICATION_SIGNAL_RE =
  /\b(?:isbn(?:-1[03])?|all rights reserved|copyright\s*(?:©|\(c\))?\s*\d{4}|©\s*\d{4}|library of congress|printed in|published by|university press|publishing)\b/i;

/** Normalizes a heading/chapter title for exact non-material matching. */
export function normalizeStudyHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/^\s*(?:chapter|part|section|unit)\s+(?:\d+(?:\.\d+)*|[ivxlcdm]+)(?:\s*[:.\-]\s*|\s+)/i, '')
    .replace(/^\s*\d+(?:\.\d+)*[.):\-]?\s+/i, '')
    .replace(/^\s*[ivxlcdm]+[.):\-]\s+/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.:;]+$/g, '')
    .trim();
}

/** True when a title/heading names front/back matter or a non-instructional place. */
export function isNonMaterialHeading(text: string): boolean {
  if (!text || !text.trim()) return false;
  const normalized = normalizeStudyHeading(text);
  if (!normalized) return false;
  return NON_MATERIAL_TITLE_PATTERNS.some((pattern) => pattern.test(normalized));
}

function looksLikeCopyrightNotice(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return false;
  if (
    COPYRIGHT_NOTICE_RE.test(compact) &&
    /(?:©|copyright|all rights reserved|published|publication|printed|library of congress)/i.test(
      compact,
    )
  ) {
    return true;
  }
  if (/©\s*(?:\d{4}|[A-Za-z])/.test(compact)) return true;
  if (/\bcopyright\s*(?:©|\(c\))?\s*\d{4}\b/i.test(compact)) return true;
  if (/\ball rights reserved\b/i.test(compact)) return true;
  if (/\bno part of this (?:publication|book|work) may be reproduced\b/i.test(compact)) {
    return true;
  }
  if (/\blibrary of congress catalog(?:ing|ue)?/i.test(compact)) return true;
  if (
    /\bprinted in (?:the )?(?:united states|u\.s\.a|usa|great britain|canada|australia|india|japan|germany)\b/i.test(
      compact,
    )
  ) {
    return true;
  }
  return false;
}

function looksLikeTocText(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const tocLines = lines.filter((line) => TOC_LINE_RE.test(line)).length;
  if (lines.length === 1) return tocLines === 1;
  return tocLines / lines.length >= 0.5;
}

function isContentsHeading(text: string): boolean {
  const normalized = normalizeStudyHeading(text);
  return /^(?:(?:table\s+of\s+)?contents(?:\s+at\s+a\s+glance)?|brief\s+contents|detailed\s+contents|toc)$/.test(
    normalized,
  );
}

/** True when a paragraph can contribute instructional material to a check. */
export function isStudyableParagraph(paragraph: Paragraph): boolean {
  if (paragraph.kind === 'pagePlaceholder') return false;
  const text = paragraph.text.trim();
  if (!text) return false;
  if (paragraph.kind === 'heading' && isNonMaterialHeading(text)) return false;
  if (PLACEHOLDER_RE.test(text)) return false;
  if (looksLikeCopyrightNotice(text)) return false;
  if (looksLikeTocText(text)) return false;
  return true;
}

/**
 * Returns the chapter's paragraphs that belong in study material, skipping
 * front/back-matter blocks that sit under a non-material heading.
 */
export function studyableChapterParagraphs(chapter: StoredChapter): Paragraph[] {
  const kept: Paragraph[] = [];
  let skipSection = false;
  let skipContents = false;
  for (const paragraph of chapter.paragraphs) {
    if (paragraph.kind === 'heading') {
      const heading = paragraph.text.trim();
      if (isNonMaterialHeading(heading)) {
        skipContents = isContentsHeading(heading);
        skipSection = !skipContents;
        continue;
      }
      skipSection = false;
      skipContents = false;
    }
    if (skipSection) continue;
    if (skipContents) {
      const text = paragraph.text.trim();
      if (looksLikeTocText(text) || PLACEHOLDER_RE.test(text)) continue;
      skipContents = false;
    }
    if (isStudyableParagraph(paragraph)) kept.push(paragraph);
  }
  return kept;
}

/** True when a chapter is substantive instructional material worth studying. */
export function isStudyableChapter(chapter: StoredChapter): boolean {
  if (isNonMaterialHeading(chapter.title ?? '')) return false;
  const paragraphs = studyableChapterParagraphs(chapter);
  if (paragraphs.length === 0) return false;
  const text = paragraphs.map((paragraph) => paragraph.text.trim()).join('\n');
  const meaningful = text.replace(/[\s\p{P}\p{S}]/gu, '');
  if (meaningful.length < 2) return false;

  // A heading-only chapter is a divider, cover, or image-only placeholder.
  const hasBody = paragraphs.some(
    (paragraph) => paragraph.kind !== 'heading' && paragraph.text.trim().length > 0,
  );
  if (!hasBody) return false;

  // Very short publication/title-page content is not instructional material.
  if (meaningful.length < 160 && PUBLICATION_SIGNAL_RE.test(text)) return false;

  // A chapter that is mostly dot-leader page references is a table of contents.
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length >= 3) {
    const tocLines = lines.filter((line) => TOC_LINE_RE.test(line)).length;
    if (tocLines / lines.length >= 0.5) return false;
  }
  return true;
}
