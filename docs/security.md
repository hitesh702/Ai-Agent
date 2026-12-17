# CallAI security checklist

What protects CallAI today, where it lives in the code, and what must be set up
before production. Run the checks with `npm test` (unit) and
`npm run test:security` (HTTP, needs `npm run dev` running).

## Authentication

- One auth system: email + password, signed session cookie `callai_session`
  (`lib/auth/session.ts`, `lib/auth/service.ts`).
- Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`, 7 days.
  The token is never readable by JavaScript and is not stored in localStorage.
- Token: HS256 JWT signed with `AUTH_SECRET`. Only the HS256 algorithm is accepted,
  `exp` is required, and only IDs are stored (`userId`, `businessId`, `sv`).
- Logout bumps `User.sessionVersion`, so every copy of the old cookie stops
  working on the server (logout signs the user out on all devices).
- Login errors are the same for unknown emails and wrong passwords, and both
  paths run bcrypt, so timing does not reveal which emails have accounts.
- `proxy.ts` only redirects signed-out visitors (UX). The real checks run on the
  server in every API route, page and server action.

## Passwords

- bcrypt, cost 12 (`lib/auth/password.ts`). Plain text is never stored or logged.
- Minimum 8 characters; maximum 72 bytes (bcrypt ignores anything longer).
- No API returns `passwordHash`.
- There is no password reset yet. When it is built it needs random single-use
  tokens stored hashed, a short expiry, and rate limiting.

## Authorization and tenant isolation (Phase 22)

- `lib/auth/tenant.ts` turns the session into the tenant: the business must exist,
  be owned by the session user, and the session version must match.
- API routes use `requireApiBusiness()`; pages and server actions use
  `getCurrentWorkspace()` / `requireOwnedBusiness()`.
- Every query filters by the tenant's `businessId`. A `businessId` sent by the
  browser is never used. Other businesses' records answer `404`.

## Input validation

- Zod schemas in `lib/api/schemas.ts` (and module schemas such as booking and
  analytics) validate every body and query before the database is touched.
- Route `[id]` params go through `parseId()` (400 on a malformed id).
- Text fields have maximum lengths, phone numbers and dates are checked, enums
  use the Prisma enums.
- JSON bodies are capped at 100 KB (`parseJsonBody`), webhooks at 2 MB, CSV
  uploads at 1 MB.

## SQL injection

- All queries use the Prisma query API (parameterised). There is no `$queryRaw`,
  `$executeRaw` or SQL built from strings; a unit test fails if one is added.

## Rate limiting

`lib/security/rate-limit.ts` keeps fixed-window counters in the app database
(`RateLimit` table), so limits survive restarts and are shared by every app
process that uses the same database. No Redis is needed for the current
single-database (SQLite) deployment.

| Action | Limit |
| --- | --- |
| Login | 10 / 15 min per email, 20 / 15 min per IP |
| Register | 5 / hour per IP |
| Start call (API + dashboard) | 30 / 10 min per business |
| Start / resume campaign | 10 / 10 min per business |
| CSV lead import (preview + confirm) | 30 / hour per business |
| Manual queue processing | 30 / 10 min per business |
| Webhooks failing verification | 30 / 10 min per IP, then blocked |

Normal dashboard reads are not limited. Blocked requests get `429` with a
`Retry-After` header. Automated campaign and follow-up calls are not throttled.

**Production requirement:** forwarded client IPs are ignored until
`TRUSTED_PROXY_HOPS` is set to the number of proxies that append
`X-Forwarded-For`. The client address is then that many hops from the right.
A caller-supplied first address is not used. Render's header behavior has not
been verified, so leave the variable unset until it is. Without a client IP the
per-IP limits are skipped (so one attacker cannot lock everyone out). Login,
registration, contact, and forgot-password stay limited by email. Password
reset and email verification are limited by a hash of that token. Those buckets
are not shared across people. A shared global counter is not used: a low shared
ceiling would let one client exhaust it and lock everyone else out, including
valid provider webhooks. Until `TRUSTED_PROXY_HOPS` is set, new email addresses
are not volume-capped. That is a launch blocker, not a reason to add a shared
lockout. If CallAI moves to several
servers with separate databases, move the counters to a shared store such as Redis.

## CSRF

- Sessions are cookies, so CSRF applies.
- `SameSite=Lax` stops browsers sending the cookie on cross-site POST/PUT/DELETE.
- Server Actions: Next.js checks `Origin` against `Host` itself.
- API routes: `proxy.ts` rejects (`403`) any write request to `/api/*` whose
  `Origin` is another site or whose `Sec-Fetch-Site` is `cross-site`. Requests
  without `Origin` (Vapi, cron jobs, curl) are not affected, and webhooks are
  excluded because they use per-call tokens, not cookies.

## Secrets and environment variables

- Secrets are only read on the server: `DATABASE_URL`, `AUTH_SECRET`,
  `SUPPRESSION_HMAC_SECRET`, `VAPI_API_KEY`, `VAPI_PHONE_NUMBER_ID`,
  `OPENAI_API_KEY`, `CRON_SECRET`, `OPS_MONITORING_SECRET`, `RESEND_API_KEY`,
  `SMTP_PASS`, `TELEGRAM_BOT_TOKEN`.
- There are no `NEXT_PUBLIC_*` variables. Never put a secret in one; anything
  `NEXT_PUBLIC_` is copied into the browser bundle.
- `.env*` files and `prisma/dev.db` are git-ignored. `.env.example` only has
  names and placeholders.
- `AUTH_SECRET` must be 32+ random characters in production (the app refuses
  to start sessions otherwise). Rotating it signs everyone out and breaks
  webhooks for calls that are still running.
- `SUPPRESSION_HMAC_SECRET` must be 32+ random characters and must not equal
  `AUTH_SECRET`. It keys business-scoped phone opt-out identities. Production
  boot refuses a missing or short value. Outbound calls fail closed when it
  is missing. Rotation keeps the old secret in `SUPPRESSION_HMAC_PREVIOUS`
  (`version:secret`). Old identities stay enforceable only while that secret
  is retained. The phone number is not stored and cannot be rebuilt from the
  HMAC.
- Tests check that client components do not read secret env vars and that
  secret values never appear in API responses or JavaScript bundles.

## XSS and security headers

- React escapes all text. There is no `dangerouslySetInnerHTML`; a unit test
  fails if one is added. Recording links point to our own route.
- `next.config.ts` sends on every response:
  `Content-Security-Policy` (our origin, Razorpay, and the Daily/Vapi call-object hosts; `worker-src` allows same-origin and blob workers; `object-src 'none'`; `frame-ancestors 'none'`), `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy` (camera and geolocation off, microphone only for this site, payment for Razorpay), and
  `Strict-Transport-Security` in production. `X-Powered-By` is removed and
  API responses are `Cache-Control: no-store`.
- The CSP allows `'unsafe-inline'` scripts because Next.js injects inline
  scripts. A nonce-based CSP would force every page to render dynamically; see
  the Next.js CSP guide if that trade-off is wanted later.

## Webhooks

- Vapi sends webhooks to a server URL that CallAI supplies in each call request.
  For that case Vapi's docs say the endpoint must authenticate the request itself
  using `server.headers`. CallAI puts a per-call token in that header:
  HMAC-SHA256(`AUTH_SECRET`, `call-webhook:<callId>`) (`lib/telephony/webhook-auth.ts`).
- Vapi's documented HMAC default is checked before the payload is used:
  header `x-signature`, HMAC-SHA256 of `{x-timestamp}.{raw body}`, hex, no prefix.
  `x-timestamp` is Unix milliseconds and must be within five minutes.
  The live dashboard credential has not been confirmed.
- The per-call token remains required after the signature check:
  HMAC-SHA256(`AUTH_SECRET`, `call-webhook:<callId>`) (`lib/telephony/webhook-auth.ts`).
- `applyVerifiedVapiWebhook` loads the call from our database, checks the
  provider call ID matches, and compares the token in constant time. Missing or
  wrong tokens and unknown calls all get `401`. `businessId`, `userId` and
  similar fields in the payload are never used.
- Appointment tool calls use a separate per-call token (`x-callai-call-token`).
- Bodies are size-limited and must be a JSON object before anything is read.
- Calls started before per-call tokens existed cannot authenticate webhooks;
  use "Refresh from provider" on the call page for those.

## Sensitive call data

- Phone numbers, names, transcripts, summaries, appointments and AI results are
  only returned to the owning business.
- **Recordings:** Vapi stores recordings privately. CallAI never sends the stored
  provider URL to the browser. Links go to `/api/calls/[id]/recording`, which
  checks ownership and redirects to a short-lived signed URL from
  `GET https://api.vapi.ai/call/{id}/mono-recording` (Vapi private API key, server-side).
- Nothing is written to `public/`.
- Logs contain IDs and short reasons only, never transcripts, phone numbers,
  passwords, tokens or full Prisma error messages.

## Logging

- `lib/security/log.ts` writes one JSON line per security event:
  `auth.login.success`, `auth.login.failure`, `auth.logout`, `auth.register`,
  `auth.forbidden`, `csrf.rejected`, `rate_limit.exceeded`, `webhook.rejected`,
  `cron.rejected`, `provider.error`, `server.error`.
- Field names that look sensitive (password, token, secret, phone, transcript,
  email, recording…) are replaced with `[redacted]`.
- Unexpected errors are logged on the server; the client only sees
  "Something went wrong. Please try again."
- Production: ship stdout to your host's log service and alert on bursts of
  `auth.login.failure`, `webhook.rejected` and `server.error`.

## Database

- `DATABASE_URL` comes from the environment and is never returned.
- Development uses SQLite (`prisma/dev.db`). Migrations are applied without
  resetting data (back up the file first, then apply the SQL in
  `prisma/migrations/`).

## Backups

**Automated backups are not configured.** The app has no backup code and
SQLite has no built-in backup service.

Before production:

1. Move to a managed PostgreSQL provider with automated daily backups and
   point-in-time recovery (for example Neon, Supabase, AWS RDS or Railway).
   Turn it on in the provider's dashboard; do not build backups into the app.
2. Keep at least 7 days of point-in-time recovery and 30 days of daily backups.
3. Restore a backup into a separate database at least once a month and check
   that the app starts against it and recent leads, calls and appointments are there.
4. Name the person responsible for backups and restores.

Until then, for a single SQLite server: copy the database file daily with
`sqlite3 prisma/dev.db ".backup 'backups/callai-$(date +%F).db'"` to storage
outside the server, keep 30 days, and test a restore monthly.

## Dependencies

- Run `npm audit` before each release.
- Next.js was upgraded to 16.3.8 for the critical `next/og` advisory
  (GHSA-vcvr-r3jv-pc5j).
- Open: `deepmerge-ts` (high) inside Prisma's config loader (`@prisma/config`).
  It only processes our own `prisma.config.ts`, never user input. npm's only
  suggested fix is a breaking Prisma downgrade, so it waits for a Prisma release.
- Open: `braces` (high) via `eslint-config-next` → `fast-glob` → `micromatch`.
  This is lint tooling only (dev dependency, not shipped to the server or
  browser). npm's only suggested fix downgrades `eslint-config-next` to 14.x,
  which does not match Next 16, so it waits for an upstream release.
  `npm audit --omit=dev` shows only the Prisma item above.

## Deployment checklist

- [ ] HTTPS only (HSTS and secure cookies turn on with `NODE_ENV=production`)
- [ ] `AUTH_SECRET` 32+ random characters, stored in the host's secret manager
- [ ] `APP_URL` set to the public HTTPS URL
- [ ] `CRON_SECRET` set if a scheduler calls the process endpoints
- [ ] `OPS_MONITORING_SECRET` 32+ characters, different from `CRON_SECRET` and `AUTH_SECRET`, used as `x-ops-secret` on `GET /api/ops/status`.
- [ ] `EMAIL_PROVIDER=resend` with `RESEND_API_KEY` only on the server. Authentication links use `APP_URL`. Do not enable `POST /api/test-email` in production.
- [ ] `TELEGRAM_ALERTS_ENABLED` stays false until `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set on the server. There is no public Telegram webhook. `ops_alert_claims` stores alert names and claim times only. Telegram uses explicit IPv4 HTTPS and verifies the certificate. The earlier production timeout was Node's 250ms dual-stack attempt while IPv6 was unreachable; explicit IPv4 delivery is verified. A provider log may include an allowlisted network code, not the token, chat id, or error text.
- [ ] Confirm how the host sets `X-Forwarded-For`, then set `TRUSTED_PROXY_HOPS`
- [ ] Managed database with automated backups and a tested restore
- [ ] Logs shipped and alerts on login failures, webhook rejections and 5xx
- [ ] `npm audit` reviewed
