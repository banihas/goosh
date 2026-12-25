// Hybrid lexical + vector + graph + community retrieval over a workspace's
// indexed knowledge graph. Returns ranked snippets, graph context, citations,
// capabilities, warnings, timings, index state, and question usage.
import { handleKgRetrieve, parseKgConfig } from '../_shared/kg_handlers.ts';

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
  const result = await handleKgRetrieve({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parseKgConfig(Deno.env.toObject()),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  });
});
