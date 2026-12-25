// Public hosted-publishing site server (no Supabase JWT verification):
// serves the active version's manifest-listed files with strict CSP/security
// headers, enforces public/unlisted/password/members visibility, gates
// passwords with hashed client-key rate limiting, and accepts signed member
// links/cookies from pub-member-link.
import {
  parsePublishConfig,
  handlePubSite,
  type PubSiteResult,
} from '../_shared/publish_handlers.ts';

function extractSlugAndPath(pathname: string): { slug: string; path: string } {
  const marker = '/pub-site';
  const index = pathname.indexOf(marker);
  let rest = index >= 0 ? pathname.slice(index + marker.length) : pathname;
  rest = rest.replace(/^\/+/, '');
  const slash = rest.indexOf('/');
  const rawSlug = slash >= 0 ? rest.slice(0, slash) : rest;
  const rawPath = slash >= 0 ? rest.slice(slash + 1) : '';
  let slug = rawSlug;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    slug = rawSlug;
  }
  return { slug, path: rawPath };
}

function clientKeyFromHeaders(headers: Record<string, string>): string {
  const direct = headers['cf-connecting-ip'] || headers['x-real-ip'];
  if (direct) return direct.split(',')[0].trim();
  const forwarded = headers['x-forwarded-for'];
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

Deno.serve(async (request) => {
  const url = new URL(request.url);
  const { slug, path } = extractSlugAndPath(url.pathname);
  const method = request.method.toUpperCase();
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  let bodyText: string | undefined;
  if (method === 'POST') {
    bodyText = await request.text();
  }
  const result: PubSiteResult = await handlePubSite({
    method,
    slug,
    path,
    basePath: `/functions/v1/pub-site/${encodeURIComponent(slug)}`,
    query: url.search,
    headers,
    bodyText,
    clientKey: clientKeyFromHeaders(headers),
    config: parsePublishConfig(Deno.env.toObject()),
    nowMs: Date.now(),
  });
  const body =
    method === 'HEAD'
      ? null
      : typeof result.body === 'string'
        ? result.body
        : (result.body as unknown as BodyInit);
  return new Response(body, {
    status: result.status,
    headers: result.headers,
  });
});
