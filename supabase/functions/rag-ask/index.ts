// Grounded Ask over indexed books: retrieves top chunks within a token
// budget, calls the configured chat model with a context-only prompt,
// enforces the monthly question quota, and returns cited answers + anchors.
import { handleRagAsk, parseRagConfig } from '../_shared/rag_handlers.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'content-type': 'application/json', allow: 'POST' },
    });
  }
  const result = await handleRagAsk({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parseRagConfig(Deno.env.toObject()),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  });
});
