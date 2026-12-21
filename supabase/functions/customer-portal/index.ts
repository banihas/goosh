// Creates a Paddle customer-portal URL so a user can manage/cancel their plan.
import { handleCustomerPortal, parseBillingConfig } from '../_shared/handlers.ts';

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json', allow: 'POST' },
    });
  }
  const result = await handleCustomerPortal({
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
