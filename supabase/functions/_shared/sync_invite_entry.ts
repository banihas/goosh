// Shared thin-wrapper helper for Goosh cloud-sync admin invite functions.
// Each function directory has a one-line Deno.serve wrapper around a handler in
// `_shared/sync_invite_handlers.ts`.

import {
  parseSyncInviteConfig,
} from './sync_invites.ts';
import type {
  HttpResult,
  SyncInviteHandlerInput,
} from './sync_invite_handlers.ts';

export const syncInviteCorsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export type SyncInviteJsonHandler = (
  input: SyncInviteHandlerInput,
) => Promise<HttpResult>;

export async function runSyncInviteJsonFunction(
  request: Request,
  handler: SyncInviteJsonHandler,
  env: Record<string, string | undefined>,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: syncInviteCorsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        ...syncInviteCorsHeaders,
        'content-type': 'application/json',
        allow: 'POST',
      },
    });
  }
  const result = await handler({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parseSyncInviteConfig(env),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      ...syncInviteCorsHeaders,
      'content-type': 'application/json',
      ...(result.headers ?? {}),
    },
  });
}
