// Creates a Paddle hosted-checkout URL for the signed-in Goosh user.
import { handleCreateCheckout, parseBillingConfig } from '../_shared/handlers.ts';

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json', allow: 'POST' },
    });
  }
  const result = await handleCreateCheckout({
    authorization: request.headers.get('Authorization'),
    bodyText: await request.text(),
    config: parseBillingConfig(Deno.env.toObject()),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json' },
  });
});
