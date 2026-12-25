import * as Y from 'yjs';
import { fnv1a32 } from '../hash';
import { base64ToBytes, bytesToBase64 } from './rpc';
import type { PresenceCursor, SharedPresencePayload } from './types';

// Presence colors come from existing Margin/Rosé Pine tokens, never literal
// colors, so themes stay consistent.
const PRESENCE_COLORS = [
  'var(--accent-text)',
  'var(--success)',
  'var(--warning)',
  'var(--info)',
  'var(--danger)',
  'var(--highlight-violet)',
] as const;

export function presenceColorForUser(userId: string): string {
  const index = fnv1a32(userId || 'anonymous') % PRESENCE_COLORS.length;
  return PRESENCE_COLORS[index];
}

function isPresenceColor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (PRESENCE_COLORS as readonly string[]).includes(value)
  );
}

export interface RelativeCursorPayload {
  anchor: string;
  head: string;
}

export function encodeRelativeCursor(
  ytext: Y.Text,
  anchorIndex: number,
  headIndex: number,
): RelativeCursorPayload {
  const anchor = Y.createRelativePositionFromTypeIndex(ytext, anchorIndex);
  const head = Y.createRelativePositionFromTypeIndex(ytext, headIndex);
  return {
    anchor: bytesToBase64(Y.encodeRelativePosition(anchor)),
    head: bytesToBase64(Y.encodeRelativePosition(head)),
  };
}

export function decodeRelativeCursor(
  doc: Y.Doc,
  ytext: Y.Text,
  raw: { anchor: string; head: string } | null | undefined,
): PresenceCursor | null {
  if (!raw || !raw.anchor || !raw.head) return null;
  try {
    const anchorRel = Y.decodeRelativePosition(base64ToBytes(raw.anchor));
    const headRel = Y.decodeRelativePosition(base64ToBytes(raw.head));
    const anchor = Y.createAbsolutePositionFromRelativePosition(anchorRel, doc);
    const head = Y.createAbsolutePositionFromRelativePosition(headRel, doc);
    if (!anchor || !head || anchor.type !== ytext || head.type !== ytext) {
      return null;
    }
    const length = ytext.length;
    const anchorIndex = Math.max(0, Math.min(length, anchor.index));
    const headIndex = Math.max(0, Math.min(length, head.index));
    return { anchor: anchorIndex, head: headIndex };
  } catch {
    return null;
  }
}

function parseCursor(value: unknown): { anchor: string; head: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!('anchor' in value) || !('head' in value)) return null;
  const anchor = value.anchor;
  const head = value.head;
  if (typeof anchor !== 'string' || typeof head !== 'string') return null;
  if (anchor.length === 0 || head.length === 0) return null;
  if (anchor.length > 2048 || head.length > 2048) return null;
  return { anchor, head };
}

/** Validate an untrusted realtime presence payload before rendering it. */
export function parsePresencePayload(raw: unknown): SharedPresencePayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const clientId = typeof record.clientId === 'string' ? record.clientId.slice(0, 120) : '';
  const userId = typeof record.userId === 'string' ? record.userId.slice(0, 80) : '';
  if (!clientId || !userId) return null;
  const displayNameRaw =
    typeof record.displayName === 'string' ? record.displayName : '';
  const displayName = displayNameRaw.trim().slice(0, 60) || 'Member';
  const color = isPresenceColor(record.color)
    ? record.color
    : presenceColorForUser(userId);
  return {
    clientId,
    userId,
    displayName,
    color,
    cursor: parseCursor(record.cursor),
    updatedAt:
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : Date.now(),
  };
}

export function presencePayloadFor(
  input: {
    clientId: string;
    userId: string;
    displayName: string;
    cursor: RelativeCursorPayload | null;
  },
): SharedPresencePayload {
  return {
    clientId: input.clientId,
    userId: input.userId,
    displayName: input.displayName.trim().slice(0, 60) || 'Member',
    color: presenceColorForUser(input.userId),
    cursor: input.cursor,
    updatedAt: Date.now(),
  };
}
