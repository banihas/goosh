// Shared thin-wrapper helper for the Goosh co-reading-room JSON edge
// functions. Each `room-*` function directory is a one-line Deno.serve wrapper
// around a handler in `_shared/room_handlers.ts`.

import {
  parseRoomConfig,
  type HttpResult,
  type RoomHandlerInput,
} from './room_handlers.ts';

export const roomCorsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-room-guest-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export type RoomJsonHandler = (input: RoomHandlerInput) => Promise<HttpResult>;

export async function runRoomJsonFunction(
  request: Request,
  handler: RoomJsonHandler,
  env: Record<string, string | undefined>,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: roomCorsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        ...roomCorsHeaders,
        'content-type': 'application/json',
        allow: 'POST',
      },
    });
  }
  const result = await handler({
    authorization: request.headers.get('Authorization'),
    guestToken: request.headers.get('X-Room-Guest-Token'),
    bodyText: await request.text(),
    config: parseRoomConfig(env),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      ...roomCorsHeaders,
      'content-type': 'application/json',
      ...(result.headers ?? {}),
    },
  });
}
