/**
 * Shared quick-capture logic: title/tag derivation, draft persistence and the
 * standalone save path used by the desktop quick-capture window. The standalone
 * path goes through the normal document store + search/knowledge/retrieval
 * indexing so captured notes appear immediately in the main library.
 */

import type { Document, StoredChapter } from '../types';
import { putDocumentDetails } from './storage';
import { indexDocument } from './search/api';
import { updateDocumentKnowledge } from './knowledge';
import { updateRetrievalDocument } from './retrieval/api';
import { normalizeTag } from './knowledge/tags';
import { countNoteWords, createNoteDocument, deriveNoteChapters } from './notes';

export const QUICK_CAPTURE_TAG = 'quick-capture';
export const QUICK_CAPTURE_DRAFT_KEY = 'goosh.quickCaptureDraft.v1';

export interface QuickCaptureInput {
  title: string;
  body: string;
  tags: string;
}

export interface PreparedQuickCapture {
  title: string;
  content: string;
  tags: string[];
}

export interface QuickCaptureDraft {
  title: string;
  body: string;
  tags: string;
}

export class QuickCaptureValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuickCaptureValidationError';
  }
}

export function parseQuickCaptureTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of value.split(/[,\s]+/)) {
    const tag = part.trim().replace(/^#+/, '');
    if (!tag) continue;
    const key = normalizeTag(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 50) break;
  }
  return tags;
}

function localStamp(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function titleFromBody(body: string, now: number): string {
  for (const line of body.split('\n')) {
    const cleaned = line
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/^>\s*/, '')
      .trim();
    if (cleaned) {
      return Array.from(cleaned).slice(0, 80).join('').trim() || cleaned.slice(0, 80);
    }
  }
  return `Quick capture ${localStamp(now)}`;
}

/** Validates and normalizes quick-capture input. Empty title + body fails. */
export function prepareQuickCapture(
  input: QuickCaptureInput,
  now = Date.now(),
): PreparedQuickCapture {
  const title = input.title.replace(/\s+/g, ' ').trim();
  const content = input.body.replace(/\r\n?/g, '\n').trim();
  if (!title && !content) {
    throw new QuickCaptureValidationError('Add a title or some text before saving.');
  }
  const finalTitle = title || titleFromBody(content, now);
  const tags = parseQuickCaptureTags(input.tags);
  if (!tags.some((tag) => normalizeTag(tag) === QUICK_CAPTURE_TAG)) {
    tags.push(QUICK_CAPTURE_TAG);
  }
  return { title: finalTitle, content, tags };
}

export interface QuickCaptureRuntime {
  putDocumentDetails(
    document: Document,
    chapters: StoredChapter[],
    figures: [],
  ): Promise<void>;
  indexDocument(id: string): Promise<void>;
  updateDocumentKnowledge(id: string): Promise<void>;
  updateRetrievalDocument(id: string): Promise<void>;
}

const defaultRuntime: QuickCaptureRuntime = {
  putDocumentDetails,
  indexDocument,
  updateDocumentKnowledge,
  updateRetrievalDocument,
};

export async function saveQuickCapturePrepared(
  prepared: PreparedQuickCapture,
  options: { now?: number; runtime?: QuickCaptureRuntime } = {},
): Promise<{ document: Document; title: string; documentId: string }> {
  const now = options.now ?? Date.now();
  const runtime = options.runtime ?? defaultRuntime;
  const document = createNoteDocument({
    title: prepared.title,
    content: prepared.content,
    tags: prepared.tags,
    now,
  });
  document.wordCount = countNoteWords(prepared.content);
  await runtime.putDocumentDetails(
    document,
    deriveNoteChapters(document.id, prepared.content, prepared.title),
    [],
  );
  await runtime.indexDocument(document.id).catch(() => undefined);
  await runtime.updateDocumentKnowledge(document.id).catch(() => undefined);
  void runtime.updateRetrievalDocument(document.id).catch(() => undefined);
  return { document, title: document.title, documentId: document.id };
}

export async function saveQuickCaptureNote(
  input: QuickCaptureInput,
  options: { now?: number; runtime?: QuickCaptureRuntime } = {},
): Promise<{ document: Document; title: string; documentId: string }> {
  const now = options.now ?? Date.now();
  return saveQuickCapturePrepared(prepareQuickCapture(input, now), {
    ...options,
    now,
  });
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function safeStorage(storage?: DraftStorage | null): DraftStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadQuickCaptureDraft(storage?: DraftStorage | null): QuickCaptureDraft {
  const target = safeStorage(storage);
  if (!target) return { title: '', body: '', tags: '' };
  try {
    const raw = target.getItem(QUICK_CAPTURE_DRAFT_KEY);
    if (!raw) return { title: '', body: '', tags: '' };
    const parsed = JSON.parse(raw) as Partial<QuickCaptureDraft> | null;
    return {
      title: typeof parsed?.title === 'string' ? parsed.title : '',
      body: typeof parsed?.body === 'string' ? parsed.body : '',
      tags: typeof parsed?.tags === 'string' ? parsed.tags : '',
    };
  } catch {
    return { title: '', body: '', tags: '' };
  }
}

export function saveQuickCaptureDraft(
  draft: QuickCaptureDraft,
  storage?: DraftStorage | null,
): void {
  const target = safeStorage(storage);
  if (!target) return;
  try {
    if (!draft.title && !draft.body && !draft.tags) {
      target.removeItem(QUICK_CAPTURE_DRAFT_KEY);
      return;
    }
    target.setItem(QUICK_CAPTURE_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage can be unavailable or full; drafts are best effort.
  }
}

export function clearQuickCaptureDraft(storage?: DraftStorage | null): void {
  const target = safeStorage(storage);
  if (!target) return;
  try {
    target.removeItem(QUICK_CAPTURE_DRAFT_KEY);
  } catch {
    // Ignore.
  }
}
