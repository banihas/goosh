import type {
  CachedTtsAudio,
  TtsModel,
  TtsProviderId,
  TtsSegment,
  TtsVoice,
  TtsCacheUsage,
} from '../../types';
import {
  audioCacheUsageRaw,
  clearAudioCache,
  deleteAudioCacheForDocument,
  getCachedAudio,
  getCachedAudio as lookupCachedAudio,
  listDocuments,
  pruneAudioCache,
  putCachedAudio,
} from '../storage';
import { TtsProviderError, synthesizeCloud } from './providers';

export interface SynthesisRequest {
  documentId: string;
  providerId: TtsProviderId;
  apiKey: string;
  model: TtsModel;
  voice: TtsVoice | null;
  segment: TtsSegment;
  cacheKey: string;
  spokenText: string;
  speed: number;
  pitch: number;
  fetchImpl?: typeof fetch;
}

export async function lookupNarration(
  cacheKey: string,
): Promise<CachedTtsAudio | undefined> {
  return lookupCachedAudio(cacheKey);
}

export async function synthesizeAndStore(
  request: SynthesisRequest,
): Promise<{ audio: CachedTtsAudio; cached: boolean }> {
  const hit = await getCachedAudio(request.cacheKey);
  if (hit) return { audio: hit, cached: true };
  if (request.providerId === 'system') {
    throw new TtsProviderError('Device narration is synthesized by the browser.');
  }
  const result = await synthesizeCloud({
    providerId: request.providerId,
    apiKey: request.apiKey,
    model: request.model,
    voice: request.voice,
    text: request.spokenText,
    fetchImpl: request.fetchImpl,
  });
  const row: CachedTtsAudio = {
    cacheKey: request.cacheKey,
    documentId: request.documentId,
    providerId: request.providerId,
    modelId: request.model.id,
    voiceId: request.voice?.id ?? '',
    audioBytes: result.audioBytes,
    timing: result.timing,
    bytes: result.audioBytes.byteLength,
    createdAt: Date.now(),
  };
  try {
    await putCachedAudio(row);
  } catch (error) {
    console.warn('Could not store narration clip', error);
  }
  return { audio: row, cached: false };
}

export async function narrationCacheUsage(): Promise<TtsCacheUsage[]> {
  const [raw, documents] = await Promise.all([audioCacheUsageRaw(), listDocuments()]);
  const titles = new Map(documents.map((book) => [book.id, book.title]));
  return raw
    .map((entry) => ({
      documentId: entry.documentId,
      bookTitle: titles.get(entry.documentId) ?? 'Removed book',
      clipCount: entry.clipCount,
      bytes: entry.bytes,
    }))
    .sort(
      (a, b) =>
        b.bytes - a.bytes ||
        a.bookTitle.toLowerCase().localeCompare(b.bookTitle.toLowerCase()),
    );
}

export async function narrationCacheTotalBytes(): Promise<number> {
  const usage = await narrationCacheUsage();
  return usage.reduce((sum, item) => sum + item.bytes, 0);
}

export async function clearNarrationCache(): Promise<void> {
  await clearAudioCache();
}

export async function removeDocumentNarrationCache(documentId: string): Promise<number> {
  return deleteAudioCacheForDocument(documentId);
}

export async function pruneNarrationCache(): Promise<number> {
  const documents = await listDocuments();
  return pruneAudioCache(new Set(documents.map((book) => book.id)));
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function formatCharacterCount(count: number): string {
  return count.toLocaleString('en-US');
}
