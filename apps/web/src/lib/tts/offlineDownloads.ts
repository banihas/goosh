import type {
  PronunciationEntry,
  StoredChapter,
  TextFilterSettings,
  TtsProviderId,
  TtsSegment,
  TtsSettings,
} from '../../types';
import { buildTtsSegments } from './chunking';
import { pronounceText } from './pronunciation';
import { ttsProviderLabel } from './settings';

export interface OfflineDownloadJob {
  documentId: string;
  bookTitle: string;
  scopeLabel: string;
  providerId: TtsProviderId;
  providerLabel: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  totalClips: number;
  totalCharacters: number;
  processedClips: number;
  synthesizedClips: number;
  cachedClips: number;
  errorMessage: string | null;
}

export function narrationSegmentsForBook(
  documentId: string,
  chapters: StoredChapter[],
  textFilter: TextFilterSettings,
  chapterId?: string | null,
): TtsSegment[] {
  const all = buildTtsSegments(documentId, chapters, textFilter);
  if (!chapterId) return all;
  return all.filter((segment) => segment.chapterId === chapterId);
}

export function estimateOfflineCharacters(
  segments: TtsSegment[],
  pronunciations: PronunciationEntry[],
): number {
  const enabled = pronunciations.filter((entry) => entry.enabled);
  return segments.reduce(
    (sum, segment) => sum + pronounceText(segment.text, enabled).text.length,
    0,
  );
}

export function offlineJobScopeLabel(
  chapters: StoredChapter[],
  chapterId?: string | null,
): string {
  if (!chapterId) return 'Entire book';
  const chapter = chapters.find((item) => item.id === chapterId);
  return `Chapter: ${chapter?.title ?? chapterId}`;
}

export function offlineJobMeta(settings: TtsSettings, modelName: string): string {
  return `${ttsProviderLabel(settings.providerId)}${modelName ? ` · ${modelName}` : ''}`;
}
