# Phase 1 Security Remediation Report

CallAI — AI voice calling SaaS (Next.js 16, React 19, TypeScript, MongoDB/Mongoose, JWT session cookie, Razorpay, Vapi, Resend).

This pass inspected the running implementation and applied small security fixes. It does not claim the application is completely secure. A professional penetration test is still required before treating this as a finished security assessment.

Date of validation: 20 November 2026.

## What was tested

| Check | Result |
| --- | --- |
| `npm test` (unit and in-process security tests) | **191 passed, 0 failed** (33 suites, ~55s) |
| `npm run test:security` (HTTP against `next dev` on localhost) | **28 passed, 0 failed** after one stale billing assertion was updated (see below) |
| ESLint on the security files touched in this pass | **Clean** |
| `npm run lint` (whole project) | **Failed.** 3 errors and 3 warnings in files this pass did not change: `lib/models/prisma-client.ts`, `scripts/dry-run-sqlite-to-mongodb.ts`, `app/onboarding/business/page.tsx`, `lib/mongo-prisma.ts` |
| `tsc --noEmit` with an 8 GB heap | **Failed.** Process exited 134. V8 reported `Ineffective mark-compacts near heap limit` at about 8 GB. No type-error list was produced |
| `npm run build` with an 8 GB heap | **Compile succeeded in 4.2s, then the TypeScript step ran out of memory the same way.** The production bundle was not finished |

HTTP tests used synthetic `@example.com` accounts created by the suite. No customer records were used. The temporary dev server was stopped after the suite.

The HTTP billing assertion expected every business to look like plan `STARTER` even with no subscription. Current billing returns `plan: null` until a subscription is active, and ignores a client-supplied `businessId`. The test now expects that. Counts still prove Business A cannot see Business B's usage (A: 1 lead, B: 2 leads) or B's GROWTH subscription.

## Findings and fixes

### 1. Public email diagnostic — CRITICAL

- **Affected file:** `app/api/test-email/route.ts`
- **Root cause:** The route could send mail without an authenticated operator, and a caller could influence the request.
- **Fix:** Off in production unless `ENABLE_EMAIL_DIAGNOSTICS` is exactly `true`. Requires a non-empty `CRON_SECRET` (`x-cron-secret`, constant-time compare) and a signed-in business. Rate limit is 3 requests per business per hour. The body must be empty. The only recipient is `RESEND_TEST_EMAIL`. Provider errors are logged with secrets stripped and the client gets `Unable to send test email`.
- **Tests:** `lib/security/phase1-remediation.test.ts` (production 404, empty/wrong cron secret 401, body that names a recipient 400, response must not contain provider or secret text).

### 2. Public MongoDB diagnostic — CRITICAL

- **Affected file:** `app/api/mongodb-ts/route.ts`
- **Root cause:** An unauthenticated request could probe the database and risk leaking connection details in errors.
- **Fix:** Off in production unless `ENABLE_DB_DIAGNOSTICS` is exactly `true`. Same cron secret, session, and a rate limit of 10 per 10 minutes. Success body is only `{ ok, data: { status: "up" } }`. Failure is `503 Database check failed` with no host, URI, or credential text.
- **Tests:** same file as above, including unauthorized access.

### 3. Rate limiter failed open — HIGH

- **Affected files:** `lib/security/rate-limit.ts`, `lib/telephony/webhook-guard.ts`
- **Root cause:** A database error used to allow the request. A read-then-upsert also let concurrent requests reset the counter to 1 and pass the limit.
- **Fix:** The counter is one atomic MongoDB pipeline update (`findOneAndUpdate` with `updatePipeline: true`). If the store throws, `consumeRateLimit` and `isRateLimited` throw HTTP 503 `Security check temporarily unavailable`. A normal over-limit request is still HTTP 429. There is no in-memory allow list. Webhook signature failures stay 401 even if the rejection counter cannot be written. Cleanup of expired rows cannot turn a counted request into a 503.
- **Tests:** store throw returns 503 and the client message does not include the stubbed host; 12 concurrent consumes with a limit of 5 allow exactly 5.

### 4. Razorpay confirmation trusted too little server state — HIGH

- **Affected files:** `app/api/billing/verify/route.ts`, `lib/billing/razorpay/verification.ts`, `lib/billing/razorpay/subscription.ts`
- **Root cause:** A browser success payload is not proof of payment. Signature check alone does not prove amount, plan, or capture state.
- **Fix:** Checkout HMAC is still checked. The route then loads the subscription and payment from Razorpay. Activation requires status `active` or `authenticated`, payment `captured` or `authorized`, matching plan id, matching amount in paise (`monthlyPrice * 100`), and the payment's subscription id when Razorpay sends one. An already `ACTIVE` row is returned without being granted again. Any other non-`PENDING` row is HTTP 409. The client still receives `{ ok, data: { plan, status } }`.
- **Tests:** `assessRazorpayConfirmation` accepts a matching captured payment and rejects a wrong amount and a `created` payment.
- **Not done:** A live Razorpay charge was not placed. The stored billing period is still local +1 month, not Razorpay's `current_end`. A tax-inclusive charge that does not equal `monthlyPrice * 100` is rejected with `Payment could not be verified`.

### 5. Razorpay webhook was not a verified, idempotent endpoint — HIGH

- **Affected files:** `app/api/webhooks/razorpay/route.ts`, `lib/billing/razorpay/webhook-handler.ts`, `lib/billing/razorpay/webhook.ts`
- **Root cause:** Signature and replay handling were not mounted as the webhook the provider calls.
- **Fix:** `POST /api/webhooks/razorpay` reads the raw body (max 64 KB), verifies `x-razorpay-signature` with `RAZORPAY_WEBHOOK_SECRET` using a timing-safe compare, requires `x-razorpay-event-id`, and claims that id once in `rate_limits` (`rzp:<id>`, 30 days). A duplicate returns `{ ok: true, received: true, duplicate: true }`. Missing secret is HTTP 503 `Webhook is not configured`. Invalid signature is HTTP 400. The secret is not logged or returned.
- **Tests:** invalid signature 400, missing event id 400, first event 200, second event `duplicate: true`, response body has no secret.
- **Not implemented:** The webhook does **not** update subscription rows. Renewal, halt, and cancel are not implemented. HTTP 200 means "event accepted and recorded", not "billing state changed". Do not add those transitions without a separate billing design.

### 6. Password reset token reuse and session lifetime — HIGH

- **Affected file:** `lib/auth/password-reset.ts`
- **Root cause:** A reset token has to be single-use, stored only as a hash, and must kill existing sessions.
- **Fix:** Token is 32 random bytes, stored as SHA-256. TTL is 30 minutes. Consumption is a conditional `updateMany` on the hash and an unexpired timestamp; the updated count must be 1. The hash is cleared and `sessionVersion` is incremented, which invalidates existing JWTs. Unknown emails get the same public message as known emails. Login still uses bcrypt cost 12 and a dummy compare when the email does not exist.
- **Tests:** second use of the same token fails, `sessionVersion` increases, hash is cleared, stored password is bcrypt rather than the new plaintext.
- **Remaining:** Registration still returns HTTP 409 `An account with this email already exists`. That enumerates accounts. The response was left unchanged so the existing API contract stays intact.

### 7. Cross-tenant object access — HIGH (verified, not a new data-layer rewrite)

- **Affected files:** session tenant lookup already requires the session business id, the owner id, and a matching `sessionVersion`. `requireApiBusiness()` does not trust a client `businessId`.
- **Fix in this pass:** Additional assertions, not a second authorization framework.
- **Tests:** `lib/security/tenant-security.test.ts` creates two businesses and checks lead, call, appointment, campaign, and knowledge reads, plus an agent update, stay inside the caller's business. `tests/security/tenant-isolation.test.ts` repeats this over HTTP for leads, calls, recordings, transcripts, agents, appointments, knowledge, campaigns, follow-ups, billing, create/update/delete, a forged session business id, and webhooks. All 15 HTTP tenant tests passed on the re-run.

### 8. Conversation demo route in production — MEDIUM

- **Affected file:** `app/api/ai/route.ts`
- **Fix:** `GET` returns 404 `{ success: false, error: "Not found" }` when `NODE_ENV` is `production`. Development behavior is unchanged.
- **Test:** production handler returns 404.

### 9. Cron secret and webhook error text — MEDIUM

- **Affected files:** `lib/api/http.ts` (`hasValidCronSecret`), `lib/security/log.ts`
- **Fix already present, now regression-tested:** empty or whitespace `CRON_SECRET` never authorizes cron or diagnostics. `describeError` strips `mongodb://` and `mongodb+srv://` URIs and `Bearer` tokens before logs.
- **Cron routes:** `POST /api/followups/process` and `POST /api/campaigns/process` use the cron secret for all businesses, otherwise the signed-in business only.
- **Remaining:** `POST /api/webhooks/vapi` still returns `{ ok: true }` for event types other than `end-of-call-report` and `status-update` without checking the per-call HMAC. Those other types do not write. Requiring a token there was not done, because existing Vapi configurations would start failing on acknowledgement events. Status and end-of-call events still require `x-callai-webhook-token`.

### 10. Production secret presence — MEDIUM

- **Affected file:** `instrumentation.ts`
- **Fix:** In production, on the Node.js runtime, startup throws if `AUTH_SECRET` is missing or shorter than 32 characters, or if `MONGODB_URI` is missing. Values are not printed.
- **Not verified:** `next start` never reached a running production process because the build's typecheck ran out of memory, so this hook was not observed under `next start`.

### 11. Headers and CSRF — inspected, CSP not tightened

- **Files:** `next.config.ts`, `proxy.ts`
- **Present:** `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `frame-ancestors 'none'`. Production adds HSTS (`max-age=63072000; includeSubDomains`) and `upgrade-insecure-requests`.
- **CSP:** `script-src` still includes `'unsafe-inline'` so Razorpay Checkout can run. The working tree also allows Razorpay script, frame, connect, and form origins. That CSP was not browser-tested against a live checkout in this pass. It was not tightened, because a stricter policy would risk breaking checkout.
- **CSRF:** `proxy.ts` rejects cross-site cookie writes except `/api/webhooks/*`. Dev-server timings showed `proxy.ts` running, and the HTTP suite's CSRF test passed.
- **Cookies:** `callai_session` is HttpOnly, `SameSite=Lax`, `Secure` in production, 7-day `maxAge`. JWT is HS256 via `jose` and includes `sv` (`sessionVersion`). Logout and password reset increment that version.

### 12. Secrets in the tree — inspected, not rotated

- `.env.example` documents names only, including `ENABLE_EMAIL_DIAGNOSTICS`, `ENABLE_DB_DIAGNOSTICS`, and `RESEND_TEST_EMAIL`.
- `.env` is gitignored. This pass did not print secret values and did not rotate credentials.
- `NEXT_PUBLIC_*` usage was not expanded. Server keys (MongoDB, Razorpay secret, webhook secret, SMTP, Vapi, OpenAI, `AUTH_SECRET`) stay on the server.
- Confirm with `git check-ignore` and a history scan in your own deployment process. This pass did not rewrite git history.

## Severity list

| Item | Severity | Status after this pass |
| --- | --- | --- |
| Unauthenticated test email | Critical | Fixed and tested |
| Unauthenticated MongoDB diagnostic | Critical | Fixed and tested |
| Rate limit fail-open and concurrent bypass | High | Fixed and tested. Outage now fails closed with 503 |
| Payment activation without server-side amount, plan, and capture checks | High | Fixed in `/api/billing/verify`. Not exercised against live Razorpay |
| Webhook without signature and idempotency | High | Signature and event-id claim implemented. Billing rows are not updated |
| Password reset reuse / session fixation after reset | High | Fixed and tested |
| Cross-tenant IDOR on leads, calls, appointments, campaigns, knowledge, agents | High | Existing checks held under two-business unit and HTTP tests |
| Registration email enumeration (HTTP 409) | Medium | Left in place to preserve the API |
| `/api/ai` available outside production | Medium | 404 in production |
| Vapi acknowledgement without a token for non-write event types | Medium | Left in place so existing Vapi setups keep working |
| Razorpay webhook does not apply renewal, halt, or cancel | Medium | Reported, not invented |
| CSP `unsafe-inline` | Medium | Unchanged |
| `/api/monitoring` unauthenticated shallow health | Low | Unchanged. It does not check MongoDB |
| Full TypeScript and production build cannot finish at 8 GB | Low (engineering) | Reproduced. Not suppressed |

## Remaining risks

- No penetration test, no MFA, no in-app password change, and one owner business per session (the owner's business resolved by the existing tenant lookup).
- Registration still reveals whether an email is registered.
- Razorpay webhooks do not change subscription state. A paid renewal can be captured by Razorpay and still not be reflected until `/api/billing/verify` runs for the original checkout.
- Billing period end stored on verify is local +1 month.
- Amount equality may reject legitimate tax-inclusive amounts.
- A MongoDB outage now returns 503 for login and other limited actions. That is intentional. It is an availability tradeoff, not an auth bypass.
- Vapi events that are not status or end-of-call are acknowledged without a token and without a write.
- Privacy deletion and retention helpers are not wired to a route or cron.
- The overview dashboard still uses mock numbers. That is a product-integrity issue and was out of scope for this security pass.
- Query-layer over-fetch was not changed. That belongs to a performance phase, which was not started.
- `instrumentation.ts` was not observed under a production server.
- Lead-cap enforcement on every create and CSV path was not re-audited in this pass.

## Manual configuration

Set these in the production environment. Do not commit them.

| Variable | Requirement |
| --- | --- |
| `AUTH_SECRET` | At least 32 characters. Production boot refuses to start otherwise |
| `MONGODB_URI` | Required in production. Never log it |
| `CRON_SECRET` | Non-empty. Empty does not authorize cron or diagnostics |
| `ENABLE_EMAIL_DIAGNOSTICS` | Leave unset in production. Set to the exact string `true` only for a deliberate operator check |
| `ENABLE_DB_DIAGNOSTICS` | Same as above |
| `RESEND_TEST_EMAIL` | Required only when email diagnostics are deliberately enabled. This is the only recipient |
| `RAZORPAY_KEY_SECRET` | Server only. Used to verify checkout signatures |
| `RAZORPAY_WEBHOOK_SECRET` | Server only. Webhook returns 503 if it is missing |
| Razorpay plan ids and `APP_URL` | Required for checkout. This pass did not create plans |
| `VAPI_*`, `OPENAI_API_KEY`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | Server only. `SMTP_PORT` and `SMTP_SECURE` are optional. |

Point Razorpay's webhook URL at `POST /api/webhooks/razorpay` and send `x-razorpay-signature` plus `x-razorpay-event-id`. Until renewal handling exists, do not assume a webhook 200 updates the subscription.

## Production recommendations

1. Run a penetration test focused on tenant isolation, billing, webhooks, and password reset. This report is not that test.
2. Give the TypeScript check and `next build` more memory, or split the project so `tsc` can finish. Do not set `ignoreBuildErrors` to hide the out-of-memory failure.
3. Fix the pre-existing ESLint errors before treating lint as a release gate. They are outside this security diff.
4. Decide whether registration should stop returning 409 for an existing email. That is an API change and was not made here.
5. Design Razorpay renewal, halt, and cancel handling, then attach it to the verified webhook. Do not trust the browser success callback.
6. Reconcile the verify-route amount check with tax before charging real customers, or legitimate payments will stay `PENDING`.
7. Keep diagnostic flags unset in production.
8. Add MFA for owner accounts before storing larger customer datasets.
9. Replace the mock overview numbers in a product pass so operators do not make decisions on fake metrics.
10. Confirm `proxy.ts` is the active network boundary in the production host, not only in `next dev`.

## Tests added

- `lib/security/phase1-remediation.test.ts` — diagnostics, production `/api/ai`, rate-limit outage and concurrency, password-reset reuse, Razorpay signature, duplicate event id, and payment assessment.
- `lib/security/tenant-security.test.ts` — extra cross-tenant reads and agent update for two synthetic businesses.
- `tests/security/tenant-isolation.test.ts` — billing assertion aligned with "no subscription means `plan: null`", still proving the other business's subscription is not returned.

## Issues that still need a person

- Rotate any credential that may have been shared outside the secret store. This pass did not rotate anything.
- Configure the Razorpay webhook in the Razorpay dashboard.
- Decide the billing lifecycle that the webhook should apply.
- Provide a machine or CI runner where `tsc` and `next build` can finish. Both died at an 8 GB heap during typecheck after this pass.
