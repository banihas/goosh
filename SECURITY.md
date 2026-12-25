# Security Policy

## Supported versions

The `main` branch and the latest published release receive security fixes.
Older snapshots and forks are not guaranteed to be patched.

| Version | Supported |
| --- | --- |
| `main` / latest `0.x` | Yes |
| Older releases | No |

## Reporting a vulnerability

Please do **not** open a public issue, discussion, or PR for a security problem.
Report it privately through GitHub's Private Vulnerability Reporting:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the impact, affected surface (browser/web, desktop/Tauri,
   Rust core, Supabase schema, docs site), reproduction steps, and the affected
   version/commit. Flutter/Android sources are frozen and out of current scope.

If private vulnerability reporting is unavailable to you, contact the
maintainer privately through GitHub (`banihas`) and ask for a secure channel
without including exploit details in a public thread.

We aim to acknowledge reports within a few days, agree on a disclosure timeline
with you, and credit reporters in the fix/advisory unless you prefer otherwise.

## Scope

In scope includes, for example:

- Authentication/sync issues in `apps/web/src/lib/sync/` or the Supabase
  RLS policies/migrations in `supabase/`.
- Local data exposure or key leakage in browser storage, desktop SQLite/OS
  keychain, backups, exports, or logs.
- Path traversal or command injection in Tauri commands (`apps/desktop/src-tauri`).
- XSS/HTML injection, CSP/service-worker issues, or unsafe import handling in the
  web app.
- Unsafe HTML/Markdown handling, over-broad permissions, remote code, or
  payload handling issues in the Goosh Web Clipper extension
  (`apps/extension`, `packages/clip-format`) or the `/import` clip receiver
  (`apps/web/src/pages/ClipImportPage.tsx`).
- Supply-chain or CI issues in `.github/workflows/`.

## No secrets in the repository

- Never commit `.env` files, API keys, tokens, private keys, keystores, or
  Supabase `service_role` keys. Local env templates are `apps/web/.env.example`
  and `env/example.json`, which contain placeholders only.
- Client builds use only the Supabase URL and anon/publishable key. The
  `service_role` key must never ship to a client.
- TTS provider keys are user-supplied at runtime and stored in the OS keychain
  (desktop) or AES-GCM local storage (browser). They are
  never written to SQLite/IndexedDB settings, sync payloads, backups, or logs.
- Run `scripts/secret-scan.sh` before opening a PR.

## If a secret is exposed

Assume any committed credential is compromised: revoke/rotate it immediately,
remove it from the working tree, and report the exposure privately. History
rewrites alone are not a fix.

## Self-hosting notes

See [`docs/self-hosting.md`](docs/self-hosting.md) for secure Supabase setup
(email OTP, redirect allow-list, SMTP, RLS verification, and client env vars).
Reporters testing a self-hosted deployment should use their own project and
avoid impacting other users.
