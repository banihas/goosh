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
  documentId: string;
  chapterId: string;
  orderIndex: number;
  kind: ParagraphKind;
  text: string;
  sourcePage: number;
  layout?: ParagraphLayout;
  /** Stable block identifier (for example an Obsidian `^block-id` suffix). */
  blockId?: string;
}

export interface StoredChapter {
  id: string;
  documentId: string;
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
  documentId: string;
  chapterId: string;
  orderIndex: number;
  beforeParagraphId: string | null;
  sourcePage: number;
  caption: string;
  dataUrl: string;
  width: number;
  height: number;
}

export type DocumentFormat =
  | 'pdf'
  | 'epub'
  | 'markdown'
  | 'html'
  | 'docx'
  | 'text'
  | 'image';

export const DOCUMENT_FORMATS: DocumentFormat[] = [
  'pdf',
  'epub',
  'markdown',
  'html',
  'docx',
  'text',
  'image',
];

/** Stable anchor pointing a note back to a passage in another document. */
export interface NoteSourceRef {
  documentId: string;
  chapterId: string;
  paragraphId: string;
  start: number;
  end: number;
  page?: number;
}

/* ---------- Links, tags & local knowledge graph (derived, rebuildable) ---------- */

export type LinkKind = 'wikilink' | 'mention' | 'extract';

/**
 * A derived link between documents. Wikilinks come from Markdown source;
 * extracts come from note `sourceRefs`; mentions are optional unlinked
 * mentions. Every row is derived from document content and can be rebuilt.
 */
export interface Link {
  id: string;
  fromDocumentId: string;
  fromChapterId?: string;
  fromParagraphId?: string;
  fromBlockId?: string;
  targetDocumentId?: string;
  targetTitle: string;
  targetHeading?: string;
  targetBlockId?: string;
  anchor?: string;
  label?: string;
  kind: LinkKind;
  contextSnippet?: string;
  /** Folded target used for resolution/backlinks when unresolved. */
  targetKey: string;
  /** True when several documents share the target title/alias. */
  ambiguous?: boolean;
  /** Source offset of the occurrence inside the source document content. */
  fromOffset?: number;
  /** Source passage anchors for extract links. */
  targetChapterId?: string;
  targetParagraphId?: string;
  start?: number;
  end?: number;
  page?: number;
  createdAt: number;
  updatedAt: number;
}

export type GraphEntityKind =
  | 'document'
  | 'heading'
  | 'tag'
  | 'alias'
  | 'acronym'
  | 'person'
  | 'org'
  | 'place'
  | 'concept'
  | 'term';

export interface GraphEvidenceItem {
  documentId: string;
  chapterId?: string;
  paragraphId?: string;
  blockId?: string;
  snippet: string;
}

export interface GraphEvidenceRecord extends GraphEvidenceItem {
  id: string;
  relationId?: string;
  entityId?: string;
}

export interface GraphEntity {
  id: string;
  normalizedName: string;
  displayName: string;
  kind: GraphEntityKind;
  aliases?: string[];
  documentIds?: string[];
  occurrences: number;
  evidence?: GraphEvidenceItem[];
}

export type GraphRelationKind =
  | 'links_to'
  | 'has_heading'
  | 'has_tag'
  | 'has_alias'
  | 'extracts_from'
  | 'co_occurs_with'
  | 'is_a'
  | 'refers_to'
  | 'described_in';

export interface GraphRelation {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  kind: GraphRelationKind;
  weight: number;
  evidence: GraphEvidenceItem[];
}

export interface DerivedTag {
  id: string;
  name: string;
  normalized: string;
  documentIds: string[];
  occurrences: number;
  inline: boolean;
}

/** Per-document derived graph snapshot used for incremental updates. */
export interface KnowledgeDocSnapshot {
  id: string;
  documentId: string;
  title: string;
  aliases: string[];
  updatedAt: number;
  contentHash: string;
  tags: string[];
  inlineTags: string[];
  entities: GraphEntity[];
  relations: GraphRelation[];
}

export interface KnowledgeMeta {
  version: number;
  indexedDocuments: number;
  totalDocuments: number;
  entities: number;
  relations: number;
  links: number;
  tags: number;
  builtAt: number;
}

export interface KnowledgeState {
  version: number;
  links: Link[];
  entities: GraphEntity[];
  relations: GraphRelation[];
  evidence: GraphEvidenceRecord[];
  tags: DerivedTag[];
  docs: KnowledgeDocSnapshot[];
  meta: KnowledgeMeta;
}

export type GraphState = 'idle' | 'building' | 'ready' | 'stale' | 'error';

export interface GraphStatus {
  state: GraphState;
  version: number;
  indexedDocuments: number;
  totalDocuments: number;
  entities: number;
  relations: number;
  links: number;
  tags: number;
  builtAt: number | null;
  error: string | null;
  progress?: number;
}

export interface Document {
  id: string;
  format: DocumentFormat;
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
  /** Original bytes for PDF documents; empty for notes and extracted formats. */
  pdfBytes: ArrayBuffer;
  toc: TocEntry[];
  progressPercent: number;
  progressChapterTitle: string | null;
  finished?: boolean;
  sample: boolean;
  /** Sync bookkeeping. Device-local; never exported or shown as a conflict. */
  dirty?: boolean;
  deletedAt?: number | null;
  /** False for metadata-only documents attached from another device. */
  hasLocalPdf?: boolean;
  /** Markdown source for note documents. */
  content?: string;
  /** Digest of Markdown source in metadata-only listings (never persisted as source). */
  contentDigest?: string;
  wordCount?: number;
  /** Passage anchors attached by "Send to note". */
  sourceRefs?: NoteSourceRef[];
  /** Original web page URL for clipped documents. */
  sourceUrl?: string;
  /** Alternate titles / aliases from frontmatter or metadata. */
  aliases?: string[];
  /** BCP 47 language tag when known. */
  language?: string;
  /** OCR outcome for image documents. */
  ocrStatus?: 'text' | 'empty';
}

export type PositionKind = 'reading' | 'listening';

export interface ReadingPosition {
  id: string;
  documentId: string;
  kind: PositionKind;
  chapterId: string;
  paragraphId: string;
  pageIndex: number;
  percent: number;
  updatedAt: number;
  charOffset?: number;
  finished?: boolean;
  dirty?: boolean;
}

export type HighlightColor = 'amber' | 'rose' | 'teal' | 'violet';

export interface Highlight {
  id: string;
  documentId: string;
  chapterId: string;
  paragraphId: string;
  start: number;
  end: number;
  text: string;
  color: HighlightColor;
  note: string;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number | null;
  dirty?: boolean;
}

export interface Bookmark {
  id: string;
  documentId: string;
  chapterId: string;
  paragraphId: string;
  label: string;
  chapterTitle: string;
  createdAt: number;
}

export type ReaderTheme = 'rose-pine' | 'rose-pine-moon' | 'rose-pine-dawn';
export type ReaderLayout = 'single' | 'two-page' | 'continuous';
export type ReaderOrientation = 'auto' | 'portrait' | 'landscape';
export type ChromeTheme = 'dark' | 'light';

export interface NarrationStartTarget {
  paragraphId?: string | null;
  /** Zero-based sentence index within the target paragraph. */
  sentenceIndex?: number;
  /** Character offset within the target paragraph text. */
  characterOffset?: number;
}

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
  showNarrationHighlight: boolean;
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
  theme: 'rose-pine-moon',
  fontSize: 19,
  lineHeight: 1.65,
  measure: 66,
  layout: 'continuous',
  orientation: 'auto',
  fixedContents: false,
  ruler: false,
  showOriginal: false,
  showNarrationHighlight: true,
};

export type TtsProviderId = 'openrouter' | 'elevenlabs' | 'system';

export interface TtsVoice {
  id: string;
  name: string;
}

export type TtsModelPricing =
  | {
      kind: 'per-character';
      /** Estimated USD per 1,000 input characters. */
      usdPer1000Characters: number;
      /** Provider credits consumed per character when documented. */
      creditsPerCharacter?: number;
      source: 'catalog' | 'list-price';
      provider: TtsProviderId;
      asOf?: string;
    }
  | {
      kind: 'per-second';
      /** USD per second of generated audio. */
      usdPerSecond: number;
      source: 'catalog' | 'list-price';
      provider: TtsProviderId;
      asOf?: string;
    }
  | {
      kind: 'per-token';
      /** USD per 1,000,000 input text tokens. */
      usdPer1MInputTokens: number;
      /** USD per 1,000,000 output audio tokens. */
      usdPer1MOutputTokens: number;
      source: 'catalog' | 'list-price';
      provider: TtsProviderId;
      asOf?: string;
    }
  | {
      kind: 'free';
      source: 'catalog' | 'list-price';
      provider: TtsProviderId;
      asOf?: string;
    };

export interface TtsModel {
  id: string;
  name: string;
  supportedVoices: TtsVoice[];
  supportedFormats: string[];
  minSpeed?: number;
  maxSpeed?: number;
  pricing?: TtsModelPricing;
}

export type NarrationPauseMode = 'off' | 'short' | 'medium' | 'long';

export interface PronunciationEntry {
  id: string;
  source: string;
  replacement: string;
  enabled: boolean;
}

export type VoiceCastMode = 'off' | 'paragraph' | 'chapter';

export interface TtsSettings {
  providerId: TtsProviderId;
  modelId: string;
  voiceId: string;
  speed: number;
  pitch: number;
  pauseMode: NarrationPauseMode;
  secondaryVoiceId: string;
  voiceCastMode: VoiceCastMode;
  pronunciations: PronunciationEntry[];
}

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  providerId: 'system',
  modelId: '',
  voiceId: '',
  speed: 1,
  pitch: 1,
  pauseMode: 'off',
  secondaryVoiceId: '',
  voiceCastMode: 'off',
  pronunciations: [],
};

export interface CharacterTiming {
  characters: string[];
  startMs: number[];
  endMs: number[];
}

export interface TtsOffsetSpan {
  filteredStart: number;
  filteredEnd: number;
  originalStart: number;
  originalEnd: number;
}

export interface TtsSegment {
  id: string;
  documentId: string;
  paragraphId: string;
  chapterId: string;
  chapterTitle: string;
  sourcePage: number;
  startOffset: number;
  endOffset: number;
  text: string;
  offsetSpans: TtsOffsetSpan[];
}

export interface NarrationSentence {
  index: number;
  segmentIndex: number;
  localStart: number;
  localEnd: number;
  paragraphId: string;
  chapterId: string;
  chapterTitle: string;
  startOffset: number;
  endOffset: number;
  text: string;
}

export interface NarrationRange {
  paragraphId: string;
  start: number;
  end: number;
}

export type NarrationStatus = 'idle' | 'buffering' | 'playing' | 'paused' | 'error';

export type SleepTimerMode =
  | 'off'
  | 'fiveMinutes'
  | 'tenMinutes'
  | 'fifteenMinutes'
  | 'thirtyMinutes'
  | 'endOfSentence'
  | 'endOfChapter';

export type NarrationRepeatMode = 'off' | 'sentence' | 'paragraph' | 'chapter';

export const DEFAULT_STUDY_PROVIDER_BASE_URL = 'https://openrouter.ai/api/v1';

export interface StudySettings {
  providerBaseUrl: string;
  model: string;
}

export const DEFAULT_STUDY_SETTINGS: StudySettings = {
  providerBaseUrl: DEFAULT_STUDY_PROVIDER_BASE_URL,
  model: '',
};

export type StudyScope = 'chapter' | 'upToChapter';

export type StudyQuestionType =
  | 'multiple-choice'
  | 'true-false'
  | 'short-answer'
  | 'long-answer'
  | 'coding';

export type StudyCodingLanguage =
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'go'
  | 'rust'
  | 'sql';

export const STUDY_CODING_LANGUAGES: StudyCodingLanguage[] = [
  'javascript',
  'typescript',
  'python',
  'go',
  'rust',
  'sql',
];

export interface StudySourceAnchor {
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  excerpt: string;
  page?: number;
}

interface StudyQuestionBase {
  id: string;
  type: StudyQuestionType;
  prompt: string;
  explanation: string;
  commonMistake?: string;
  sourceAnchor: StudySourceAnchor;
}

export interface StudyMultipleChoiceQuestion extends StudyQuestionBase {
  type: 'multiple-choice';
  options: string[];
  correctOptionIndex: number;
}

export interface StudyTrueFalseQuestion extends StudyQuestionBase {
  type: 'true-false';
  correctAnswer: boolean;
}

export interface StudyShortAnswerQuestion extends StudyQuestionBase {
  type: 'short-answer';
  referenceAnswer: string;
  keyPoints: string[];
}

export interface StudyLongAnswerQuestion extends StudyQuestionBase {
  type: 'long-answer';
  referenceAnswer: string;
  /** Rubric criteria / key points a strong extended response should cover. */
  keyPoints: string[];
}

export type StudyWrittenResponseQuestion =
  | StudyShortAnswerQuestion
  | StudyLongAnswerQuestion;

export interface StudyCodingTest {
  id: string;
  name: string;
  hidden: boolean;
  /** Standard input for programming-language tests. */
  input?: string;
  /** Expected standard output for programming-language tests. */
  expectedOutput?: string;
}

export interface StudyCodingSqlDetails {
  /** Schema and seed SQL used to create a fresh in-memory database. */
  schemaSql: string;
  /** Reference query used to compute the expected rows deterministically. */
  referenceQuery: string;
}

export interface StudyCodingQuestion extends StudyQuestionBase {
  type: 'coding';
  language: StudyCodingLanguage;
  title: string;
  starterCode: string;
  referenceSolution: string;
  tests: StudyCodingTest[];
  sql?: StudyCodingSqlDetails;
}

export type StudyQuestion =
  | StudyMultipleChoiceQuestion
  | StudyTrueFalseQuestion
  | StudyShortAnswerQuestion
  | StudyLongAnswerQuestion
  | StudyCodingQuestion;

export interface StudyContextSummary {
  /** Character budget for cumulative checks; null when the whole chapter is sent. */
  charBudget: number | null;
  includedCharacters: number;
  includedChapterIds: string[];
  omittedChapterIds: string[];
  omittedEarlierMaterial: boolean;
  truncated: boolean;
}

export interface StudyAssessment {
  id: string;
  documentId: string;
  contentHash: string;
  scope: StudyScope;
  targetChapterId: string;
  targetChapterTitle: string;
  /** Paragraph anchor when the target is a section rather than a whole chapter. */
  targetParagraphId?: string;
  /** Display title of the selected section target, when narrower than its chapter. */
  targetTitle?: string;
  questions: StudyQuestion[];
  generator: {
    providerBaseUrl: string;
    model: string;
  };
  generatorVersion: string;
  contextSummary: StudyContextSummary;
  createdAt: number;
}

export interface StudyNotebookCell {
  id: string;
  kind: 'code' | 'markdown';
  content: string;
}

export interface StudyAnswerDraft {
  questionId: string;
  selectedOptionIndex: number | null;
  trueFalseAnswer: boolean | null;
  shortAnswerText: string;
  /** Latest editor code for a coding question. */
  codeText?: string;
  /** Scratchpad notebook cells for a coding question. */
  notebookCells?: StudyNotebookCell[];
}

export interface StudyCodingTestOutcome {
  testId: string;
  name: string;
  hidden: boolean;
  passed: boolean;
  stdout: string;
  stderr: string;
  input?: string;
  expectedOutput?: string;
  error?: string;
  timedOut?: boolean;
  truncated?: boolean;
  durationMs: number;
  /** SQL result rows (capped) and column names. */
  columns?: string[];
  rows?: unknown[][];
  rowsTruncated?: boolean;
}

export interface StudyCodingResult {
  questionId: string;
  language: StudyCodingLanguage;
  passed: boolean;
  compileError?: string;
  error?: string;
  results: StudyCodingTestOutcome[];
  ranAt: number;
  /** True for public sample runs made before we finalize a submission. */
  publicOnly?: boolean;
}

export interface StudyCodingReview {
  questionId: string;
  code: string;
  verdict: StudyFeedbackVerdict;
  feedback: string;
  whatWorks: string[];
  whatToFix: string[];
  approach?: string;
  complexity?: string;
  createdAt: number;
}

export type StudyFeedbackVerdict = 'strong' | 'partial' | 'weak';

export interface StudyShortAnswerFeedback {
  questionId: string;
  requestedText: string;
  verdict: StudyFeedbackVerdict;
  feedback: string;
  criteriaMet: string[];
  criteriaMissed: string[];
  referenceAnswer: string;
  createdAt: number;
}

export interface StudyAttempt {
  id: string;
  assessmentId: string;
  documentId: string;
  answers: Record<string, StudyAnswerDraft>;
  status: 'in-progress' | 'submitted';
  objectiveScore: number;
  objectiveTotal: number;
  objectiveAnswered: number;
  feedback: StudyShortAnswerFeedback[];
  /** Public sample runs, kept so a resumed quiz shows its latest sample results. */
  codingPreviews?: Record<string, StudyCodingResult>;
  /** Final graded coding runs, recorded during submission. */
  codingResults?: Record<string, StudyCodingResult>;
  /** Opt-in AI reviews of submitted coding answers. */
  codingReviews?: StudyCodingReview[];
  codingTotal?: number;
  codingSolved?: number;
  createdAt: number;
  updatedAt: number;
  submittedAt: number | null;
}

export interface AppSettings {
  sidebarCollapsed: boolean;
  sampleSeeded: boolean;
  sampleBypassed: boolean;
  activeDocumentId: string | null;
  reader: ReaderSettings;
  textFilter: TextFilterSettings;
  tts: TtsSettings;
  study: StudySettings;
  syncDirty?: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  sidebarCollapsed: false,
  sampleSeeded: false,
  sampleBypassed: false,
  activeDocumentId: null,
  reader: DEFAULT_READER_SETTINGS,
  textFilter: DEFAULT_TEXT_FILTER,
  tts: DEFAULT_TTS_SETTINGS,
  study: DEFAULT_STUDY_SETTINGS,
  syncDirty: false,
};

export interface NarrationUnit {
  index: number;
  documentId: string;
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
  | 'failed'
  | 'ocr-page-limit'
  | 'ocr-failed'
  | 'ocr-no-text'
  | 'unsupported'
  | 'too-large'
  | 'empty'
  | 'encrypted'
  | 'corrupt'
  | 'url-scheme'
  | 'url-failed'
  | 'url-too-large'
  | 'source-missing'
  | 'source-too-large'
  | 'source-download-failed'
  | 'source-unsupported';

export interface ImportErrorInfo {
  code: ImportErrorCode;
  title: string;
  message: string;
  actions: Array<'choose' | 'retry' | 'open' | 'back' | 'ocr'>;
  existingDocumentId?: string;
  ocrPageCount?: number;
}

export interface ImportProgress {
  stage: string;
  current: number;
  total: number;
}

/** What was extracted from an imported file, shown in the import queue. */
export interface ImportSummary {
  format: DocumentFormat;
  chapters: number;
  paragraphs: number;
  figures: number;
  words: number;
  ocr?: 'text' | 'empty';
  sourceUrl?: string;
}

export interface DocumentDetails {
  documentId: string;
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
  documentId: string | null;
  bookTitle: string | null;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  unitIndex: number;
  unitCount: number;
  playing: boolean;
  started: boolean;
  rate: number;
  activeText: string;
  activeChapterTitle: string;
  status: NarrationStatus;
  providerId: TtsProviderId | null;
  modelId: string | null;
  modelName: string | null;
  voiceId: string | null;
  voiceName: string | null;
  voiceModelLabel: string;
  speakingVoiceLabel: string | null;
  segmentIndex: number;
  segmentCount: number;
  sentenceIndex: number;
  sentenceCount: number;
  sentenceText: string;
  activeRange: NarrationRange | null;
  activeRanges: NarrationRange[];
  activeWordRange: NarrationRange | null;
  durationMs: number | null;
  positionMs: number;
  estimatedTotalMs: number;
  estimatedElapsedMs: number;
  sleepTimer: SleepTimerMode;
  repeatMode: NarrationRepeatMode;
  completed: boolean;
  error: string | null;
}

export const HIGHLIGHT_COLORS: HighlightColor[] = [
  'amber',
  'rose',
  'teal',
  'violet',
];

export interface Collection {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface CollectionDocument {
  id: string;
  collectionId: string;
  documentId: string;
  addedAt: number;
}

export interface ReadingQueueItem {
  documentId: string;
  position: number;
  addedAt: number;
}

export interface SyncState {
  userId: string | null;
  boundEmail: string;
  lastSyncedAt: number | null;
}

export interface CachedTtsAudio {
  cacheKey: string;
  documentId: string;
  providerId: TtsProviderId;
  modelId: string;
  voiceId: string;
  audioBytes: ArrayBuffer;
  timing: CharacterTiming | null;
  bytes: number;
  createdAt: number;
}

export interface TtsCacheUsage {
  documentId: string;
  bookTitle: string;
  clipCount: number;
  bytes: number;
}

export type LibrarySortKey = 'lastRead' | 'added' | 'title' | 'author' | 'unfinished';
export type LibraryFilterKey = 'all' | 'reading' | 'finished';

/** An unlinked mention of a document title/alias inside another note. */
export interface UnlinkedMention {
  id: string;
  documentId: string;
  documentTitle: string;
  targetDocumentId: string;
  targetName: string;
  start: number;
  end: number;
  matchedText: string;
  contextSnippet: string;
}

export interface BacklinkGroup {
  documentId: string;
  title: string;
  links: Link[];
}

export interface WikilinkNeighborhood {
  entity: GraphEntity;
  relations: GraphRelation[];
  entities: GraphEntity[];
}

export interface LibraryPrefs {
  sort: LibrarySortKey;
  filter: LibraryFilterKey;
  collectionId: string | null;
}

export const DEFAULT_LIBRARY_PREFS: LibraryPrefs = {
  sort: 'lastRead',
  filter: 'all',
  collectionId: null,
};

export interface BookmarkExportRecord {
  id: string;
  documentId: string;
  chapterId: string;
  paragraphId: string;
  charOffset: number;
  snippet: string;
  createdAt: number;
}
