export interface SupabaseRuntimeConfig {
  url: string;
  anonKey: string;
  configured: boolean;
  hostedCloud: boolean;
  /** Self-hosted builds opt in to the Ask UI when their backend runs RAG. */
  askSelfHosted: boolean;
}

export function resolveSupabaseConfig(
  env: Record<string, string | undefined>,
): SupabaseRuntimeConfig {
  const url = (env.VITE_SUPABASE_URL ?? '').trim();
  const anonKey = (env.VITE_SUPABASE_ANON_KEY ?? '').trim();
  const hostedFlag = (env.VITE_GOOSH_HOSTED ?? '').trim().toLowerCase();
  const askFlag = (env.VITE_GOOSH_ASK_ENABLED ?? '').trim().toLowerCase();
  return {
    url,
    anonKey,
    configured: url.length > 0 && anonKey.length > 0,
    hostedCloud: hostedFlag === 'true' || hostedFlag === '1',
    askSelfHosted: askFlag === 'true' || askFlag === '1',
  };
}

export function getSupabaseConfig(): SupabaseRuntimeConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  return resolveSupabaseConfig(env);
}

export function supabaseEnvExample(): string {
  return [
    '# Goosh web runtime configuration. Copy to apps/web/.env.local and fill in values.',
    '# Leave these blank to run fully local-only (sync shows as not configured).',
    'VITE_SUPABASE_URL=http://127.0.0.1:54321',
    'VITE_SUPABASE_ANON_KEY=replace-with-local-or-project-anon-key',
    '# Set true only for the hosted Goosh Cloud project (shows plans/billing).',
    '# Self-hosted Supabase sync stays free with this false/unset.',
    'VITE_GOOSH_HOSTED=false',
    '# Set true on a self-hosted backend that runs the Goosh Ask RAG edge',
    '# functions (also set GOOSH_RAG_ALLOW_SELF_HOSTED=true server-side).',
    'VITE_GOOSH_ASK_ENABLED=false',
    '# Optional provider base URL overrides for local mock TTS endpoints.',
    'VITE_OPENROUTER_BASE_URL=https://openrouter.ai/api/v1',
    'VITE_ELEVENLABS_BASE_URL=https://api.elevenlabs.io',
  ].join('\n');
}
