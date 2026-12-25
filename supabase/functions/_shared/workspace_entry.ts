// Shared thin-wrapper helper for the Goosh shared-workspace JSON edge
// functions. Each function directory has a one-line Deno.serve wrapper around
// a handler in `_shared/workspace_handlers.ts`.

import {
  parseWorkspaceConfig,
  type HttpResult,
  type WorkspaceHandlerInput,
} from './workspace_handlers.ts';

export const workspaceCorsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export type WorkspaceJsonHandler = (
  input: WorkspaceHandlerInput,
) => Promise<HttpResult>;

export async function runWorkspaceJsonFunction(
  request: Request,
  handler: WorkspaceJsonHandler,
  env: Record<string, string | undefined>,
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: workspaceCorsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        ...workspaceCorsHeaders,
        'content-type': 'application/json',
        allow: 'POST',
      },
    });
  }
  const result = await handler({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parseWorkspaceConfig(env),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      ...workspaceCorsHeaders,
      'content-type': 'application/json',
      ...(result.headers ?? {}),
    },
  });
}
