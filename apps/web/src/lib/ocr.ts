import type {
  Document,
  Figure,
  Paragraph,
  StoredChapter,
  TocEntry,
} from '../types';

export const MAX_OCR_PAGES = 120;
export const OCR_PAGE_MAX_WIDTH = 1400;
export const OCR_COVER_MAX_WIDTH = 420;

export const OCR_COPY = {
  engineLabel: 'On-device Tesseract.js (browser)',
  engineNote:
    'Runs offline in your browser with bundled Tesseract.js and English traineddata. Best for clear English/Latin-script scans; low-resolution, rotated, handwritten, or complex multi-column pages may contain recognition errors. Imports are limited to the first 120 pages.',
  unavailable:
    "On-device OCR isn't available in this build or browser. Text-based PDFs still import normally.",
  pageLimit: (pageCount?: number) =>
    `This scanned PDF has ${pageCount ?? `more than ${MAX_OCR_PAGES}`} pages. On-device OCR is limited to the first ${MAX_OCR_PAGES} pages to keep memory and processing bounded.`,
  failed:
    "On-device OCR couldn't read this PDF. Try a clearer scan, retry, or choose another file.",
  noText:
    "On-device OCR couldn't find readable text in this PDF. Try a clearer, upright scan or choose another file.",
  scanned:
    'This looks like a scanned or image-only PDF. You can read it with on-device OCR, or choose a text-based PDF.',
  insufficient:
    "This PDF doesn't contain enough selectable text to import. You can try on-device OCR, or choose a text-based PDF.",
  password:
    'This PDF is password-protected. Remove its password and try again.',
};

export function endsSentence(line: string): boolean {
  let i = line.length - 1;
  while (i >= 0 && ['"', "'", ')', ']'].includes(line[i])) i--;
  if (i < 0) return false;
  return line[i] === '.' || line[i] === '!' || line[i] === '?';
}

/** Convert raw Tesseract text into paragraphs with hyphen joining and heading breaks. */
export function ocrTextToParagraphs(rawText: string): string[] {
  const lines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim());
  const paragraphs: string[] = [];
  let buffer = '';
  const flush = () => {
    const text = buffer.replace(/\s+/g, ' ').trim();
    if (text) paragraphs.push(text);
    buffer = '';
  };
  for (const line of lines) {
    if (!line) {
      flush();
      continue;
    }
    if (buffer) {
      if (buffer.endsWith('-') && buffer.length > 1 && !buffer.endsWith(' -')) {
        buffer = buffer.slice(0, -1) + line;
      } else {
        buffer = `${buffer} ${line}`;
      }
    } else {
      buffer = line;
    }
    const looksHeading =
      line.length <= 60 &&
      /[A-Za-z]/.test(line) &&
      line === line.toUpperCase();
    if (endsSentence(line) || looksHeading) flush();
  }
  flush();
  return paragraphs;
}

export interface OcrDocumentInput {
  file: File;
  contentHash: string;
  pageTexts: Array<string | null>;
  title: string;
  author: string;
  coverDataUrl: string | null;
  sizeBytes: number;
  onProgress?: (stage: string, current: number, total: number) => void;
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function buildOcrDocument(input: OcrDocumentInput): {
  book: Document;
  chapters: StoredChapter[];
  figures: Figure[];
} {
  const pageCount = input.pageTexts.length;
  const hashShort = input.contentHash.slice(0, 20);
  const documentId = `bk_${hashShort}`;
  const title =
    input.title.trim() || input.file.name.replace(/\.pdf$/i, '') || 'Scanned PDF';
  const author = input.author.trim() || 'Unknown author';
  const now = Date.now();
  const chapters: StoredChapter[] = [];
  const toc: TocEntry[] = [];
  let paragraphOrder = 0;
  let tocOrder = 0;
  let pagesWithText = 0;

  input.pageTexts.forEach((rawText, index) => {
    const page = index + 1;
    const chapterId = `c${String(page).padStart(4, '0')}`;
    const normalized = (rawText ?? '').trim();
    if (normalized) pagesWithText++;
    const parsed = normalized ? ocrTextToParagraphs(normalized) : [];
    const paragraphs: Paragraph[] = [];
    if (parsed.length === 0) {
      paragraphs.push({
        id: `p${String(paragraphOrder + 1).padStart(6, '0')}`,
        documentId,
        chapterId,
        orderIndex: paragraphOrder++,
        kind: 'pagePlaceholder',
        text: `Page ${page}`,
        sourcePage: page,
      });
      chapters.push({
        id: chapterId,
        documentId,
        title: `Page ${page}`,
        orderIndex: index,
        startPage: page,
        paragraphs,
      });
      return;
    }
    const first = parsed[0];
    const firstLine = firstNonEmptyLine(normalized);
    const looksHeading =
      first.length <= 80 &&
      first === firstLine &&
      (!endsSentence(first) || first === first.toUpperCase());
    const chapterTitle = looksHeading ? first : `Page ${page}`;
    const bodyStart = looksHeading ? 1 : 0;
    const headingId = `p${String(paragraphOrder + 1).padStart(6, '0')}`;
    paragraphs.push({
      id: headingId,
      documentId,
      chapterId,
      orderIndex: paragraphOrder++,
      kind: 'heading',
      text: looksHeading ? first : `Page ${page}`,
      sourcePage: page,
    });
    for (let i = bodyStart; i < parsed.length; i++) {
      paragraphs.push({
        id: `p${String(paragraphOrder + 1).padStart(6, '0')}`,
        documentId,
        chapterId,
        orderIndex: paragraphOrder++,
        kind: 'body',
        text: parsed[i],
        sourcePage: page,
      });
    }
    chapters.push({
      id: chapterId,
      documentId,
      title: chapterTitle,
      orderIndex: index,
      startPage: page,
      paragraphs,
    });
    toc.push({
      id: `t${String(tocOrder + 1).padStart(4, '0')}`,
      parentId: null,
      title: chapterTitle,
      depth: 0,
      orderIndex: tocOrder++,
      targetChapterId: chapterId,
      targetParagraphId: headingId,
    });
  });

  if (pagesWithText === 0) {
    throw new Error(OCR_COPY.noText);
  }

  const book: Document = {
    id: documentId,
    format: 'pdf',
    title,
    author,
    fileName: input.file.name,
    contentHash: input.contentHash,
    pageCount,
    coverDataUrl: input.coverDataUrl,
    description: '',
    tags: [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    listenedAt: null,
    sizeBytes: input.sizeBytes,
    pdfBytes: new ArrayBuffer(0),
    toc,
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: true,
  };
  return { book, chapters, figures: [] };
}
