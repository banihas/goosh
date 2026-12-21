// Paddle Billing webhook for Goosh Cloud. Deploy with JWT verification off:
//   supabase functions deploy paddle-webhook --no-verify-jwt
// Signatures are verified in code with PADDLE_WEBHOOK_SECRET.
import { handlePaddleWebhook, parseBillingConfig } from '../_shared/handlers.ts';

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json', allow: 'POST' },
    });
  }
  const result = await handlePaddleWebhook({
    bodyText: await request.text(),
    signatureHeader: request.headers.get('Paddle-Signature'),
    config: parseBillingConfig(Deno.env.toObject()),
    nowMs: Date.now(),
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json' },
  });
});
