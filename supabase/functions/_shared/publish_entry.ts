// Shared thin-wrapper helpers for hosted publishing JSON edge functions.

import {
  parsePublishConfig,
  type HttpResult,
  type PublishHandlerInput,
} from './publish_handlers.ts';

export const publishCorsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export type PublishJsonHandler = (input: PublishHandlerInput) => Promise<HttpResult>;

export async function runPublishJsonFunction(
  request: Request,
  handler: PublishJsonHandler,
  env: Record<string, string | undefined>,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: publishCorsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        ...publishCorsHeaders,
        'content-type': 'application/json',
        allow: 'POST',
      },
    });
  }
  const result = await handler({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parsePublishConfig(env),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      ...publishCorsHeaders,
      'content-type': 'application/json',
      ...(result.headers ?? {}),
    },
  });
}
