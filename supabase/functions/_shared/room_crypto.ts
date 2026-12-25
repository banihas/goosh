// Web-Crypto helpers for Goosh co-reading rooms (Phase 8c): invite tokens
// (raw 256-bit base64url + SHA-256 hex hash), HMAC-SHA256 guest session tokens,
// and deterministic room channel keys. No Node APIs.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8Encode(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function utf8Decode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecodeBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes as unknown as BufferSource,
  );
  const view = new Uint8Array(digest);
  return [...view].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256HexText(text: string): Promise<string> {
  return sha256HexBytes(utf8Encode(text));
}

function constantTimeEqual(a: string, b: string): boolean {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8Encode(secret) as unknown as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    utf8Encode(data) as unknown as BufferSource,
  );
  return base64UrlEncodeBytes(new Uint8Array(signature));
}

// ---------------------------------------------------------------------------
// Invite tokens (raw returned once; only SHA-256 hex stored)
// ---------------------------------------------------------------------------

export function generateRoomInviteToken(
  randomBytes: (length: number) => Uint8Array,
): string {
  const bytes = randomBytes(32);
  return base64UrlEncodeBytes(bytes);
}

export function isInviteTokenFormat(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function hashRoomInviteToken(token: string): Promise<string> {
  return sha256HexText(token);
}

// ---------------------------------------------------------------------------
// Guest session tokens: base64url(payload).base64url(HMAC-SHA256)
// ---------------------------------------------------------------------------

export interface RoomGuestTokenPayload {
  v: 1;
  typ: 'guest';
  roomId: string;
  guestId: string;
  iat: number;
  exp: number;
}

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export async function issueRoomGuestToken(
  options: {
    secret: string;
    nowMs: number;
    roomId: string;
    guestId: string;
    expiresAtMs: number;
  },
): Promise<string> {
  if (!options.secret) throw new Error('missing_token_secret');
  if (!isUuid(options.roomId) || !isUuid(options.guestId)) {
    throw new Error('invalid_token_subject');
  }
  const iat = Math.floor(options.nowMs / 1000);
  const exp = Math.floor(options.expiresAtMs / 1000);
  if (!Number.isFinite(exp) || exp <= iat) {
    throw new Error('invalid_token_expiry');
  }
  const payload: RoomGuestTokenPayload = {
    v: 1,
    typ: 'guest',
    roomId: options.roomId,
    guestId: options.guestId,
    iat,
    exp,
  };
  const encoded = base64UrlEncodeBytes(utf8Encode(JSON.stringify(payload)));
  const signature = await hmacSign(options.secret, `room.guest.${encoded}`);
  return `${encoded}.${signature}`;
}

export type GuestTokenFailure =
  | 'missing_secret'
  | 'malformed'
  | 'bad_signature'
  | 'wrong_room'
  | 'expired'
  | 'invalid_payload'
  | 'expired_session';

export type GuestTokenResult =
  | { ok: true; payload: RoomGuestTokenPayload }
  | { ok: false; reason: GuestTokenFailure };

export async function verifyRoomGuestToken(
  token: unknown,
  options: { secret: string; nowMs: number; roomId?: string },
): Promise<GuestTokenResult> {
  if (!options.secret) return { ok: false, reason: 'missing_secret' };
  if (typeof token !== 'string' || token.length < 8 || token.length > 1024) {
    return { ok: false, reason: 'malformed' };
  }
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) {
    return { ok: false, reason: 'malformed' };
  }
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!encoded || !signature) return { ok: false, reason: 'malformed' };
  let expected: string;
  try {
    expected = await hmacSign(options.secret, `room.guest.${encoded}`);
  } catch {
    return { ok: false, reason: 'missing_secret' };
  }
  if (!constantTimeEqual(signature, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  const bytes = base64UrlDecodeBytes(encoded);
  if (!bytes) return { ok: false, reason: 'malformed' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes)) as unknown;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.v !== 1 ||
    record.typ !== 'guest' ||
    !isUuid(record.roomId) ||
    !isUuid(record.guestId) ||
    typeof record.iat !== 'number' ||
    !Number.isFinite(record.iat) ||
    typeof record.exp !== 'number' ||
    !Number.isFinite(record.exp)
  ) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (options.roomId && record.roomId !== options.roomId) {
    return { ok: false, reason: 'wrong_room' };
  }
  const nowSec = Math.floor(options.nowMs / 1000);
  if (record.exp <= nowSec) return { ok: false, reason: 'expired' };
  if (record.iat > nowSec + 300) {
    return { ok: false, reason: 'invalid_payload' };
  }
  return {
    ok: true,
    payload: record as unknown as RoomGuestTokenPayload,
  };
}

// ---------------------------------------------------------------------------
// Channel key: base64url(HMAC-SHA256(secret, 'room.channel.<roomId>'))
// ---------------------------------------------------------------------------

export async function deriveRoomChannelKey(
  roomId: string,
  secret: string,
): Promise<string> {
  if (!secret) throw new Error('missing_channel_secret');
  if (!isUuid(roomId)) throw new Error('invalid_room_id');
  return hmacSign(secret, `room.channel.${roomId}`);
}

export function buildRoomTopic(roomId: string, channelKey: string): string {
  return `room:${roomId}:${channelKey}`;
}
