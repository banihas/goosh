export type ParagraphKind =
  | 'body'
  | 'heading'
  | 'quote'
  | 'listItem'
  | 'code'
  | 'pagePlaceholder';

export type StructuralCategory =
  | 'headerFooterFootnote'
  | 'figureImage'
  | 'figureCaption'
  | 'tableChartGraph'
  | 'tableChartGraphCaption'
  | 'mathFormula';

export interface LayoutSpan {
  start: number;
  end: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LayoutRunFlag {
  start: number;
  end: number;
  kind: number;
}

export interface ParagraphLayout {
  bounds?: [number, number, number, number];
  spans?: LayoutSpan[];
  superSubRuns?: LayoutRunFlag[];
  verticalRuns?: LayoutRunFlag[];
  inlineCodeRuns?: LayoutRunFlag[];
  structural?: StructuralCategory[];
  fontSize?: number;
  wideGapLines?: number;
  lineCount?: number;
  vertical?: boolean;
}

export interface Paragraph {
  id: string;
  bookId: string;
  chapterId: string;
  orderIndex: number;
  kind: ParagraphKind;
  text: string;
  sourcePage: number;
  layout?: ParagraphLayout;
}

export interface StoredChapter {
  id: string;
  bookId: string;
  title: string;
  orderIndex: number;
  startPage: number;
  paragraphs: Paragraph[];
}

export interface TocEntry {
  id: string;
  parentId: string | null;
  title: string;
  depth: number;
  orderIndex: number;
  targetChapterId: string;
  targetParagraphId: string;
}

export interface Figure {
  id: string;
  bookId: string;
  chapterId: string;
  orderIndex: number;
  beforeParagraphId: string | null;
  sourcePage: number;
  caption: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  fileName: string;
  contentHash: string;
  pageCount: number;
  coverDataUrl: string | null;
  description: string;
  tags: string[];
  collection: string | null;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number | null;
  listenedAt: number | null;
  sizeBytes: number;
  pdfBytes: ArrayBuffer;
  toc: TocEntry[];
  progressPercent: number;
  progressChapterTitle: string | null;
  sample: boolean;
}

export type PositionKind = 'reading' | 'listening';

export interface ReadingPosition {
  id: string;
  bookId: string;
  kind: PositionKind;
  chapterId: string;
  paragraphId: string;
  pageIndex: number;
  percent: number;
  updatedAt: number;
}

export type HighlightColor = 'amber' | 'rose' | 'teal' | 'violet';

export interface Highlight {
  id: string;
  bookId: string;
  chapterId: string;
  paragraphId: string;
  start: number;
  end: number;
  text: string;
  color: HighlightColor;
  note: string;
  createdAt: number;
}

export interface Bookmark {
  id: string;
  bookId: string;
  chapterId: string;
  paragraphId: string;
  label: string;
  chapterTitle: string;
  createdAt: number;
}

export type ReaderTheme = 'paper' | 'sepia' | 'night';
export type ReaderLayout = 'single' | 'two-page' | 'continuous';
export type ReaderOrientation = 'auto' | 'portrait' | 'landscape';
export type ChromeTheme = 'dark' | 'light';

export interface ReaderSettings {
  theme: ReaderTheme;
  fontSize: number;
  lineHeight: number;
  measure: number;
  layout: ReaderLayout;
  orientation: ReaderOrientation;
  fixedContents: boolean;
  ruler: boolean;
  showOriginal: boolean;
}

export interface TextFilterSettings {
  skipRoundBrackets: boolean;
  skipSquareBrackets: boolean;
  skipCurlyBrackets: boolean;
  skipUrls: boolean;
  skipSuperscriptsSubscripts: boolean;
  skipVerticalText: boolean;
  skipHeadersFootersFootnotes: boolean;
  skipFiguresImages: boolean;
  skipFigureCaptions: boolean;
  skipTablesChartsGraphs: boolean;
  skipTableChartGraphCaptions: boolean;
  skipMathFormulas: boolean;
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
}

export const DEFAULT_TEXT_FILTER: TextFilterSettings = {
  skipRoundBrackets: false,
  skipSquareBrackets: false,
  skipCurlyBrackets: false,
  skipUrls: false,
  skipSuperscriptsSubscripts: false,
  skipVerticalText: false,
  skipHeadersFootersFootnotes: false,
  skipFiguresImages: false,
  skipFigureCaptions: false,
  skipTablesChartsGraphs: false,
  skipTableChartGraphCaptions: false,
  skipMathFormulas: false,
  marginTop: 0,
  marginBottom: 0,
  marginLeft: 0,
  marginRight: 0,
};

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  fontSize: 19,
  lineHeight: 1.65,
  measure: 66,
  layout: 'continuous',
  orientation: 'auto',
  fixedContents: false,
  ruler: false,
  showOriginal: false,
};

export interface AppSettings {
  chromeTheme: ChromeTheme;
  sidebarCollapsed: boolean;
  sampleSeeded: boolean;
  sampleBypassed: boolean;
  activeBookId: string | null;
  reader: ReaderSettings;
  textFilter: TextFilterSettings;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  chromeTheme: 'dark',
  sidebarCollapsed: false,
  sampleSeeded: false,
  sampleBypassed: false,
  activeBookId: null,
  reader: DEFAULT_READER_SETTINGS,
  textFilter: DEFAULT_TEXT_FILTER,
};

export interface NarrationUnit {
  index: number;
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  speakText: string;
  displayText: string;
  originalStart: number;
  originalEnd: number;
}

export type ImportErrorCode =
  | 'password'
  | 'scanned'
  | 'insufficient'
  | 'not-pdf'
  | 'duplicate'
  | 'failed';

export interface ImportErrorInfo {
  code: ImportErrorCode;
  title: string;
  message: string;
  actions: Array<'choose' | 'retry' | 'open'>;
  existingBookId?: string;
}

export interface ImportProgress {
  stage: string;
  current: number;
  total: number;
}

export interface BookDetails {
  bookId: string;
  chapters: StoredChapter[];
  figures: Figure[];
  readingPosition: ReadingPosition | null;
  listeningPosition: ReadingPosition | null;
  bookmarks: Bookmark[];
  highlights: Highlight[];
}

export interface Toast {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'default' | 'error' | 'success';
  durationMs?: number;
}

export interface NarrationState {
  supported: boolean;
  configured: boolean;
  statusMessage: string;
  bookId: string | null;
  bookTitle: string | null;
  chapterId: string | null;
  chapterTitle: string | null;
  unitIndex: number;
  unitCount: number;
  playing: boolean;
  started: boolean;
  rate: number;
  activeText: string;
  activeChapterTitle: string;
}

export const HIGHLIGHT_COLORS: HighlightColor[] = [
  'amber',
  'rose',
  'teal',
  'violet',
];
