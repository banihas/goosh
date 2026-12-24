import type { Document, DocumentDetails, Highlight, StoredChapter } from '../types';
import { searchSnippet } from './bookSearch';
import { saveTextFileNative } from './platform';

export type AnnotationExportFormat = 'markdown' | 'plainText' | 'html' | 'json';

export const ANNOTATION_FORMATS: Record<
  AnnotationExportFormat,
  { label: string; extension: string; mimeType: string }
> = {
  markdown: { label: 'Markdown', extension: 'md', mimeType: 'text/markdown' },
  plainText: { label: 'Plain text', extension: 'txt', mimeType: 'text/plain' },
  html: { label: 'HTML', extension: 'html', mimeType: 'text/html' },
  json: { label: 'JSON', extension: 'json', mimeType: 'application/json' },
};

export interface ExportHighlight {
  id: string;
  chapter: string;
  paragraphId: string;
  startOffset: number;
  endOffset: number;
  text: string;
  note?: string;
  createdAt: number;
}

export interface ExportNote {
  id: string;
  chapter: string;
  paragraphId: string;
  startOffset: number;
  endOffset: number;
  context: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExportBookmark {
  id: string;
  chapter: string;
  paragraphId: string;
  charOffset: number;
  snippet: string;
  createdAt: number;
}

export interface ExportPosition {
  chapter: string;
  paragraphId: string;
  charOffset: number;
  percent: number;
  finished?: boolean;
}

export interface AnnotationExportData {
  bookTitle: string;
  author: string;
  exportedAt: number;
  highlights: ExportHighlight[];
  notes: ExportNote[];
  bookmarks: ExportBookmark[];
  positions: {
    reading: ExportPosition | null;
    listening: ExportPosition | null;
  };
}

export interface AnnotationExportSections {
  includeHighlights: boolean;
  includeNotes: boolean;
  includeBookmarks: boolean;
  includePositions: boolean;
}

export const ALL_EXPORT_SECTIONS: AnnotationExportSections = {
  includeHighlights: true,
  includeNotes: true,
  includeBookmarks: true,
  includePositions: true,
};

function iso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

export function exportFileBaseName(bookTitle: string): string {
  const base = bookTitle
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'goosh-annotations';
}

export function annotationExportFileName(
  bookTitle: string,
  format: AnnotationExportFormat,
): string {
  return `${exportFileBaseName(bookTitle)}-annotations.${ANNOTATION_FORMATS[format].extension}`;
}

export function escapeHtmlText(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeMarkdownInline(input: string, singleLine = false): string {
  const base = singleLine ? input.replace(/\s+/g, ' ').trim() : input;
  return base
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([`*_[\]#|])/g, '\\$1');
}

export function escapeMarkdownBody(input: string): string {
  const normalized = input.replace(/\r\n?/g, '\n');
  return normalized
    .split('\n')
    .map((line) => {
      const escaped = escapeMarkdownInline(line, false);
      return escaped.replace(/^(\s*)([-+]|\d+[.)])(\s)/, '$1\\$2$3');
    })
    .join('\n');
}

function clampPercent(value: number): number {
  const normalized = Number.isFinite(value) ? value : 0;
  return Math.min(1, Math.max(0, normalized));
}

export function buildAnnotationExportData(
  book: Document,
  details: DocumentDetails,
  exportedAt = Date.now(),
): AnnotationExportData {
  const paragraphs = new Map<string, { text: string; chapterTitle: string }>();
  for (const chapter of details.chapters) {
    for (const paragraph of chapter.paragraphs) {
      paragraphs.set(paragraph.id, {
        text: paragraph.text,
        chapterTitle: chapter.title,
      });
    }
  }
  const chapterTitles = new Map(details.chapters.map((c) => [c.id, c.title]));

  const activeHighlights = [...details.highlights]
    .filter((highlight) => (highlight.deletedAt ?? null) === null)
    .sort((a, b) => a.createdAt - b.createdAt);
  const highlights: ExportHighlight[] = activeHighlights.map((highlight) => ({
    id: highlight.id,
    chapter: chapterTitles.get(highlight.chapterId) ?? '',
    paragraphId: highlight.paragraphId,
    startOffset: highlight.start,
    endOffset: highlight.end,
    text: highlight.text,
    ...(highlight.note.trim() ? { note: highlight.note.trim() } : {}),
    createdAt: highlight.createdAt,
  }));
  const notes: ExportNote[] = activeHighlights
    .filter((highlight) => highlight.note.trim().length > 0)
    .map((highlight) => {
      const paragraph = paragraphs.get(highlight.paragraphId);
      return {
        id: `note-${highlight.id}`,
        chapter: chapterTitles.get(highlight.chapterId) ?? '',
        paragraphId: highlight.paragraphId,
        startOffset: highlight.start,
        endOffset: highlight.end,
        context: paragraph
          ? searchSnippet(paragraph.text, highlight.start, highlight.end)
          : highlight.text,
        text: highlight.note.trim(),
        createdAt: highlight.createdAt,
        updatedAt: highlight.updatedAt ?? highlight.createdAt,
      };
    });

  const bookmarks: ExportBookmark[] = [...details.bookmarks]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((bookmark) => ({
      id: bookmark.id,
      chapter:
        chapterTitles.get(bookmark.chapterId) ?? bookmark.chapterTitle ?? '',
      paragraphId: bookmark.paragraphId,
      charOffset: 0,
      snippet: bookmark.label,
      createdAt: bookmark.createdAt,
    }));

  const toPosition = (
    position: DocumentDetails['readingPosition'],
    includeFinished: boolean,
  ): ExportPosition | null => {
    if (!position) return null;
    const paragraph = paragraphs.get(position.paragraphId);
    if (!paragraph) return null;
    const finished = includeFinished && position.finished === true;
    return {
      chapter: paragraph.chapterTitle,
      paragraphId: position.paragraphId,
      charOffset: position.charOffset ?? 0,
      percent: Number(clampPercent(position.percent / 100).toFixed(4)),
      ...(finished ? { finished: true } : {}),
    };
  };

  return {
    bookTitle: book.title.trim() || 'Untitled',
    author: book.author.trim(),
    exportedAt,
    highlights,
    notes,
    bookmarks,
    positions: {
      reading: toPosition(details.readingPosition, true),
      listening: toPosition(details.listeningPosition, false),
    },
  };
}

function positionLine(position: ExportPosition, finishedLabel: boolean): string {
  const label = position.chapter.trim() || 'Reading position';
  const percent = Math.round(clampPercent(position.percent) * 100);
  return `${escapeMarkdownInline(label, true)} (${percent}%${finishedLabel && position.finished ? ', finished' : ''})`;
}

export function buildAnnotationMarkdown(
  data: AnnotationExportData,
  sections: AnnotationExportSections = ALL_EXPORT_SECTIONS,
): string {
  const lines: string[] = [];
  lines.push(`# ${escapeMarkdownInline(data.bookTitle, true)}`);
  if (data.author.trim()) lines.push('', `_By ${escapeMarkdownInline(data.author, true)}_`);
  lines.push('', `_Exported ${iso(data.exportedAt)}_`);

  if (sections.includeHighlights) {
    lines.push('', '## Highlights', '');
    if (data.highlights.length === 0) lines.push('_None._');
    for (const highlight of data.highlights) {
      if (highlight.chapter.trim()) {
        lines.push(`### ${escapeMarkdownInline(highlight.chapter, true)}`, '');
      }
      lines.push(`> ${escapeMarkdownInline(highlight.text, true)}`);
      lines.push(`- Highlighted ${iso(highlight.createdAt)}`, '');
    }
  }
  if (sections.includeNotes) {
    lines.push('', '## Notes', '');
    if (data.notes.length === 0) lines.push('_None._');
    for (const note of data.notes) {
      if (note.chapter.trim()) {
        lines.push(`### ${escapeMarkdownInline(note.chapter, true)}`, '');
      }
      if (note.context.trim()) {
        lines.push(`> ${escapeMarkdownInline(note.context, true)}`, '');
      }
      lines.push(escapeMarkdownBody(note.text), '');
      lines.push(`- Written ${iso(note.updatedAt)}`, '');
    }
  }
  if (sections.includeBookmarks) {
    lines.push('', '## Bookmarks', '');
    if (data.bookmarks.length === 0) lines.push('_None._');
    for (const bookmark of data.bookmarks) {
      const chapter = bookmark.chapter.trim();
      lines.push(
        `- ${chapter ? `**${escapeMarkdownInline(chapter, true)}** ` : ''}${escapeMarkdownInline(bookmark.snippet, true)} (${iso(bookmark.createdAt)})`,
      );
    }
  }
  if (sections.includePositions) {
    lines.push('', '## Positions', '');
    const { reading, listening } = data.positions;
    if (!reading && !listening) lines.push('_No saved positions._');
    if (reading) lines.push(`- Reading: ${positionLine(reading, true)}`);
    if (listening) lines.push(`- Listening: ${positionLine(listening, false)}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function buildAnnotationJson(
  data: AnnotationExportData,
  sections: AnnotationExportSections = ALL_EXPORT_SECTIONS,
): string {
  const output: Record<string, unknown> = {
    format: 'goosh.annotations',
    version: 1,
    exportedAt: iso(data.exportedAt),
    book: { title: data.bookTitle, author: data.author },
  };
  if (sections.includeHighlights) {
    output.highlights = data.highlights.map((highlight) => ({
      id: highlight.id,
      chapter: highlight.chapter,
      paragraphId: highlight.paragraphId,
      startOffset: highlight.startOffset,
      endOffset: highlight.endOffset,
      text: highlight.text,
      ...(highlight.note ? { note: highlight.note } : {}),
      createdAt: iso(highlight.createdAt),
    }));
  }
  if (sections.includeNotes) {
    output.notes = data.notes.map((note) => ({
      id: note.id,
      chapter: note.chapter,
      paragraphId: note.paragraphId,
      startOffset: note.startOffset,
      endOffset: note.endOffset,
      context: note.context,
      text: note.text,
      createdAt: iso(note.createdAt),
      updatedAt: iso(note.updatedAt),
    }));
  }
  if (sections.includeBookmarks) {
    output.bookmarks = data.bookmarks.map((bookmark) => ({
      id: bookmark.id,
      chapter: bookmark.chapter,
      paragraphId: bookmark.paragraphId,
      charOffset: bookmark.charOffset,
      snippet: bookmark.snippet,
      createdAt: iso(bookmark.createdAt),
    }));
  }
  if (sections.includePositions) {
    const positions: Record<string, unknown> = {};
    if (data.positions.reading) positions.reading = data.positions.reading;
    if (data.positions.listening) positions.listening = data.positions.listening;
    output.positions = positions;
  }
  return JSON.stringify(output, null, 2);
}

export function buildAnnotationPlainText(
  data: AnnotationExportData,
  sections: AnnotationExportSections = ALL_EXPORT_SECTIONS,
): string {
  const lines: string[] = [data.bookTitle.trim() || 'Untitled'];
  if (data.author.trim()) lines.push(`By ${data.author}`);
  lines.push(`Exported ${iso(data.exportedAt)}`, '');
  if (sections.includeHighlights) {
    lines.push('HIGHLIGHTS');
    if (data.highlights.length === 0) lines.push('None.');
    for (const highlight of data.highlights) {
      if (highlight.chapter.trim()) lines.push(`[${highlight.chapter}]`);
      lines.push(`  "${highlight.text}"`, `  - Highlighted ${iso(highlight.createdAt)}`);
    }
    lines.push('');
  }
  if (sections.includeNotes) {
    lines.push('NOTES');
    if (data.notes.length === 0) lines.push('None.');
    for (const note of data.notes) {
      if (note.chapter.trim()) lines.push(`[${note.chapter}]`);
      if (note.context.trim()) lines.push(`  On: "${note.context}"`);
      for (const line of note.text.split('\n')) lines.push(`  ${line}`);
      lines.push(`  - Written ${iso(note.updatedAt)}`);
    }
    lines.push('');
  }
  if (sections.includeBookmarks) {
    lines.push('BOOKMARKS');
    if (data.bookmarks.length === 0) lines.push('None.');
    for (const bookmark of data.bookmarks) {
      const prefix = bookmark.chapter.trim() ? `${bookmark.chapter} — ` : '';
      lines.push(`  - ${prefix}${bookmark.snippet} (${iso(bookmark.createdAt)})`);
    }
    lines.push('');
  }
  if (sections.includePositions) {
    lines.push('POSITIONS');
    const { reading, listening } = data.positions;
    if (!reading && !listening) lines.push('No saved positions.');
    if (reading) {
      const percent = Math.round(clampPercent(reading.percent) * 100);
      lines.push(
        `  - Reading: ${reading.chapter || 'Reading position'} (${percent}%${reading.finished ? ', finished' : ''})`,
      );
    }
    if (listening) {
      const percent = Math.round(clampPercent(listening.percent) * 100);
      lines.push(
        `  - Listening: ${listening.chapter || 'Listening position'} (${percent}%)`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function buildAnnotationHtml(
  data: AnnotationExportData,
  sections: AnnotationExportSections = ALL_EXPORT_SECTIONS,
): string {
  const title = escapeHtmlText(data.bookTitle);
  const parts: string[] = [];
  parts.push(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Goosh annotations</title>
<style>body{font-family:Georgia,serif;max-width:44rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#464261;background:#faf4ed}h1,h2,h3{font-family:system-ui,sans-serif;line-height:1.2}blockquote{margin:.5rem 0;padding-left:1rem;border-left:3px solid #286983}li{margin:.35rem 0}small{color:#6f6189}</style>
</head>
<body>
<h1>${title}</h1>`);
  if (data.author.trim()) parts.push(`<p>By ${escapeHtmlText(data.author)}</p>`);
  parts.push(`<small>Exported ${escapeHtmlText(iso(data.exportedAt))}</small>`);
  if (sections.includeHighlights) {
    parts.push('<section><h2>Highlights</h2>');
    if (data.highlights.length === 0) parts.push('<p><em>None.</em></p>');
    for (const highlight of data.highlights) {
      if (highlight.chapter.trim()) parts.push(`<h3>${escapeHtmlText(highlight.chapter)}</h3>`);
      parts.push(
        `<blockquote>${escapeHtmlText(highlight.text)}</blockquote><small>Highlighted ${escapeHtmlText(iso(highlight.createdAt))}</small>`,
      );
    }
    parts.push('</section>');
  }
  if (sections.includeNotes) {
    parts.push('<section><h2>Notes</h2>');
    if (data.notes.length === 0) parts.push('<p><em>None.</em></p>');
    for (const note of data.notes) {
      if (note.chapter.trim()) parts.push(`<h3>${escapeHtmlText(note.chapter)}</h3>`);
      if (note.context.trim()) parts.push(`<blockquote>${escapeHtmlText(note.context)}</blockquote>`);
      parts.push(
        `<p>${escapeHtmlText(note.text).replace(/\n/g, '<br>')}</p><small>Written ${escapeHtmlText(iso(note.updatedAt))}</small>`,
      );
    }
    parts.push('</section>');
  }
  if (sections.includeBookmarks) {
    parts.push('<section><h2>Bookmarks</h2>');
    if (data.bookmarks.length === 0) parts.push('<p><em>None.</em></p>');
    else {
      parts.push('<ul>');
      for (const bookmark of data.bookmarks) {
        const chapter = bookmark.chapter.trim() ? `${escapeHtmlText(bookmark.chapter)} — ` : '';
        parts.push(
          `<li>${chapter}${escapeHtmlText(bookmark.snippet)} <small>(${escapeHtmlText(iso(bookmark.createdAt))})</small></li>`,
        );
      }
      parts.push('</ul>');
    }
    parts.push('</section>');
  }
  if (sections.includePositions) {
    parts.push('<section><h2>Positions</h2>');
    const { reading, listening } = data.positions;
    if (!reading && !listening) parts.push('<p><em>No saved positions.</em></p>');
    else {
      parts.push('<ul>');
      if (reading) {
        parts.push(
          `<li>Reading: ${escapeHtmlText(reading.chapter || 'Reading position')} (${Math.round(clampPercent(reading.percent) * 100)}%${reading.finished ? ', finished' : ''})</li>`,
        );
      }
      if (listening) {
        parts.push(
          `<li>Listening: ${escapeHtmlText(listening.chapter || 'Listening position')} (${Math.round(clampPercent(listening.percent) * 100)}%)</li>`,
        );
      }
      parts.push('</ul>');
    }
    parts.push('</section>');
  }
  parts.push('</body>\n</html>\n');
  return parts.join('\n');
}

export function serializeAnnotations(
  data: AnnotationExportData,
  format: AnnotationExportFormat,
  sections: AnnotationExportSections = ALL_EXPORT_SECTIONS,
): string {
  switch (format) {
    case 'markdown':
      return buildAnnotationMarkdown(data, sections);
    case 'json':
      return buildAnnotationJson(data, sections);
    case 'plainText':
      return buildAnnotationPlainText(data, sections);
    case 'html':
      return buildAnnotationHtml(data, sections);
  }
}

/**
 * Saves text to a file. On desktop this opens the native save dialog and
 * writes through Rust; in the browser it keeps the anchor-download path.
 * Resolves false only when the user cancels the native dialog.
 */
export async function downloadTextFile(
  fileName: string,
  content: string,
  mimeType: string,
): Promise<boolean> {
  const outcome = await saveTextFileNative(fileName, content, mimeType);
  if (outcome === 'saved') return true;
  if (outcome === 'cancelled') return false;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export function highlightsForExport(highlights: Highlight[]): ExportHighlight[] {
  return highlights
    .filter((highlight) => (highlight.deletedAt ?? null) === null)
    .map((highlight) => ({
      id: highlight.id,
      chapter: '',
      paragraphId: highlight.paragraphId,
      startOffset: highlight.start,
      endOffset: highlight.end,
      text: highlight.text,
      ...(highlight.note.trim() ? { note: highlight.note.trim() } : {}),
      createdAt: highlight.createdAt,
    }));
}

export function chapterTitleFor(
  chapters: StoredChapter[],
  chapterId: string,
): string {
  return chapters.find((chapter) => chapter.id === chapterId)?.title ?? '';
}
