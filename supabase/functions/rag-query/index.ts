// Hybrid library search over a user's opted-in Goosh Ask chunks.
// Returns ranked snippets with book/page/section/anchor metadata + usage.
import { handleRagQuery, parseRagConfig } from '../_shared/rag_handlers.ts';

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
  const result = await handleRagQuery({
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
