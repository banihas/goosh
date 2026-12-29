// Deletes the signed-in user's hosted account: cancels an active Paddle
// subscription, removes cover and source-file objects, and purges the auth user
// (sync rows and entitlement cascade through foreign keys).
import { handleDeleteAccount, parseBillingConfig } from '../_shared/handlers.ts';

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json', allow: 'POST' },
    });
  }
  const result = await handleDeleteAccount({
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
