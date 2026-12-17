# Smartcall implementation progress

Branch: `fix/security-dependencies`

Baseline HEAD: `dc2df42` (`fix: enforce durable consent and phone identity suppression`)

This session started from a clean tree. Changes below are uncommitted.

## Current phase

The committed baseline is `59f3f94`. This uncommitted tree passed a later full Node 22.24.0 suite: unit 187/187, integration 321/321, security 28/28 inside that 321. Unique tests are 187 + 321 = 508. Do not add the 28 again.

## Remaining application gaps now implemented

- Razorpay Live Mode is an explicit opt-in. `RAZORPAY_ENV` defaults to `test`. `live` requires an `rzp_live_` key id and `RAZORPAY_LIVE_STARTER_PLAN_ID` plus `RAZORPAY_LIVE_GROWTH_PLAN_ID`, different from the test plan ids. A live key still cannot boot while Live Mode is off. Subscriptions store `paymentEnvironment`. A test row cannot be activated by a live webhook, and a missing value is treated as test. Amount, currency, plan, subscription, and business checks are unchanged. Prices stay ₹599 and ₹1999.
- Production phone-suppression backfill is `scripts/production-phone-suppression-backfill.ts`. It is dry-run by default, accepts only the database name `smartcall_production`, and writes only with `PHONE_SUPPRESSION_BACKUP_CONFIRMED=true` and `PHONE_SUPPRESSION_BACKFILL_CONFIRM=smartcall_production`. The disposable launcher guard was not changed. It was not run against Atlas.
- `POST /api/privacy/retention/run` requires `x-cron-secret`. It does nothing destructive unless `RETENTION_JOB_ENABLED=true`. Passes are locked, batched, and resumed by cursor. Recording deletions are reconciled for the businesses in the pass. Privacy audit rows, phone suppressions, and recording-deletion rows are not deleted. Retention periods are not a legal policy.
- `GET /api/ops/status` requires `x-ops-secret` (`OPS_MONITORING_SECRET`, 32+ characters, distinct from `CRON_SECRET` and `AUTH_SECRET`). That secret does not authorize campaigns, follow-ups, privacy reconciliation, retention, or preflight. `ALERT_WEBHOOK_URL` receives a short summary at most once every 15 minutes. `GET /api/monitoring` is unchanged.
- Email uses `EMAIL_PROVIDER=resend` or `smtp`. Blank stays on Hostinger SMTP. Resend is server-side HTTPS with a 15 second timeout, at most three attempts, and one idempotency key per attempt series. A Resend failure does not fall back to SMTP. Welcome, verification, password reset, billing notices, and the contact form keep their existing templates and links. Appointment and follow-up notices stay on WhatsApp. The `smtp` operational counter records both providers. Password-reset tokens, rate limits, and the public forgot-password response are unchanged. No live message was sent.
- Telegram production delivery was verified after the default Node fetch timed out. Render had no working IPv6 (`ENETUNREACH`), and Node's 250ms dual-stack attempt cancelled the slower IPv4 connect. `sendMessage` now uses one explicit IPv4 HTTPS request with certificate verification, a 10-second deadline, and a bounded response. It does not change DNS or other providers and does not retry. Provider logs may include an allowlisted network code and do not include the token, chat id, or error text. The temporary network diagnostic route has been removed. Existing `ops_signals` and `ops_alert_claims` records stay in place.
- Telegram operational alerts are off unless `TELEGRAM_ALERTS_ENABLED=true`. A status poll sends one plain-text count alert to the configured private chat. The 15-minute cooldown is an atomic claim in `ops_alert_claims`, shared by instances and kept across restarts. A crashed claim expires after 60 seconds. Telegram acceptance or an ambiguous timeout does not also call `ALERT_WEBHOOK_URL`. A definite rejection uses that webhook once. This is not exactly-once. The email count is observed SMTP and Resend failures, not a new Resend outage by itself. If MongoDB cannot store the claim, only the database-down alert is sent, with a process-local 15-minute cooldown. The process cannot send an alert when it is offline.
- WhatsApp uses the official Graph API and stays off unless `WHATSAPP_ENABLED=true` and the official credentials and template names are set. Consent, opt-out, tenant, duplicate, and hourly limits are enforced. No message was sent.
- `GET /api/ops/preflight` reports unique indexes and duplicate counts. It does not drop or repair anything. Registration, appointment booking, and billing usage wait for their indexes before writing.

## External blockers that remain

Live Razorpay keys, a Vapi Indian number, SMTP, Render cron, `TRUSTED_PROXY_HOPS`, `APP_URL`, an Atlas backup, and approved WhatsApp templates are still owner setup. Configuration of `RAZORPAY_ENV=live` is now accepted by the application only when the key and live plan ids match. No live payment was made.

## Security limitations that remain

- `TRUSTED_PROXY_HOPS` stays empty until Render's actual `X-Forwarded-For` behavior is verified. Do not guess the hop count.
- `APP_URL` must be the real public `https://` origin before production. Login and session-expiry redirects use it when it is set.
- Until a trusted proxy hop count exists, public registration and contact are limited per email only. New email addresses are not volume-capped by IP.
- A mono-recording HTTP 404 after an accepted delete confirms that mono artifact is absent. It does not prove stereo, video, logs, or packet captures were deleted.
- Uncertain or exhausted provider deletes stay blocked in the app and can need `POST /api/privacy/recording-deletions/reconcile?requeue=exhausted` with `x-cron-secret`. A session cannot reset that counter.

## Phase 2 — credentials and database readiness

Inspected. No production database was opened and no secret value was printed.

- Production boot in `instrumentation.ts` requires `AUTH_SECRET` and `SUPPRESSION_HMAC_SECRET` of at least 32 characters, and they must differ. `APP_URL` must be `https://`. `MONGODB_URI` must name `smartcall_production`. Test and build database names are refused.
- `RAZORPAY_ENV` defaults to test. A live key is refused unless `RAZORPAY_ENV=live`, and a test key is refused when Live Mode is on. Live plan ids are `RAZORPAY_LIVE_STARTER_PLAN_ID` and `RAZORPAY_LIVE_GROWTH_PLAN_ID`.
- Phone-suppression backfill defaults to dry run. `disposableBackfillOwner` accepts only the disposable launcher's own loopback server. It was not run against any shared or production database.
- Cancelled appointments store no `slotKey`. The unique sparse index then allows another booking of that time. Covered by the existing booking tests.
- One active browser-voice session per business is the partial unique index `browser_voice_one_active`. Session creation waits for `init()` before insert.
- Backup and restore stay a manual step: take a backup before first boot, and do not drop `recording_deletions` on rollback. No backup was taken here.

## Completed in this session

### Phase 1.2 — recording deletion consistency

Implemented, then corrected. Disposable MongoDB tests: 14/14, exit 0.

A call cannot lose its recording at Vapi and still look playable in Smartcall with no recovery record.

- Collection `recording_deletions`, unique on `{ businessId, callId }`.
- The row is written, and `recordingUrl` is cleared, before any provider call.
- The provider call runs outside the MongoDB transaction.
- `DATA_DELETED` for `resourceType: "recording"` is written in the same transaction that marks the row `COMPLETED`.
- Vapi `DELETE /call/{id}` with no body is a single-call delete. HTTP 2xx sets status `ACCEPTED`. It does not write `DATA_DELETED`.
- Official Vapi docs say a body `ids` list starts an asynchronous bulk delete that can take hours. This client never sends that body. A response that still contains `ids` is stored as `provider_asynchronous` and is not completed.
- Completion requires a prior single-call acceptance and a later `GET /call/{id}/mono-recording` of HTTP 404. Vapi documents that 404 as "Artifact not found". It is not proof by itself, and it does not cover stereo, video, logs, or packet captures. A 302 stays `ACCEPTED`. A 401 or other error stays unresolved.
- `acceptedAt` records the single-call HTTP 2xx. Exhausted rows are `FAILED` and are not retried by the normal pass. `POST /api/privacy/recording-deletions/reconcile?requeue=exhausted` with `x-cron-secret` puts them back. A signed-in session cannot reset the counter. A row with `acceptedAt` is verified again and is not deleted a second time.
- A retry after `ACCEPTED` does not send another DELETE. A first-response 404, HTTP 500, or timeout does not complete the row. Timeouts store `provider_uncertain`.
- If the completion audit fails, the row stays `ACCEPTED` so the next pass verifies the recording instead of treating the delete as unsent.
- Attempts are capped at 8, with backoff. A lock stops two overlapping requests from both calling the provider.
- `POST /api/privacy/recording-deletions/reconcile` retries due rows. The same pass also runs at the start of follow-up and campaign processing.
- Webhook snapshots cannot write `recordingUrl` while a deletion row exists.
- Call list, call detail, lead list, lead detail, and `GET /api/calls/[id]/recording` hide a call that has a deletion row.
- Retention may clear an old URL and must leave the deletion row in place. Covered by a test.
- Customer-data deletion and business deletion were not switched onto this workflow.

### Phase 1.3 — forwarded IP policy

Implemented. `lib/security/app-security.test.ts` and `lib/db/database-name.test.ts` together: 21/21, exit 0.

`getClientIp` ignores `X-Forwarded-For` and `X-Real-IP` unless `TRUSTED_PROXY_HOPS` is an integer from 1 to 8. The client is that many hops from the right of `X-Forwarded-For`. Render's actual header behavior was not verified.

When that variable is unset, registration, contact, and forgot-password stay limited by email. Password reset and email verification are limited by a hash of that one token. A second email or a second token is not blocked by the first. There is no shared global counter: a low shared ceiling let one client lock every other client out, and a shared webhook-failure counter could reject a valid provider signature. Invalid webhook signatures are still rejected one by one. Until hop count is set, new email addresses are not volume-capped. That remains a launch blocker. Covered by `lib/security/public-abuse.integration.test.ts`, 5/5, exit 0.

## Confirmed defects fixed here

| Defect | Cause | Fix |
|---|---|---|
| Provider delete could succeed and the URL could remain, with no audit | Provider call happened before any durable intent | `recording_deletions` row first |
| Provider failure still wrote `DATA_DELETED` and cleared the URL as a finished deletion | Completion did not depend on a verified recording lookup | Completion only after an accepted single-call delete and a 404 recording lookup |
| HTTP 2xx was treated as proof the recording file was gone | Vapi documents 2xx as delete acceptance; bulk `ids` is asynchronous | Status `ACCEPTED` until the recording lookup returns 404 |
| Registration, contact, reset, and verification had no limit when client IP was unavailable | Those rules were IP-only, and untrusted forwarding headers are ignored | Email, token, and global limits that do not read forwarding headers |
| A later webhook put the URL back | `applyProviderSnapshot` always copied a recording URL | Restoration is blocked while a deletion row exists |
| Repeated and overlapping deletes each called the provider and each wrote an audit | No unique deletion row and no claim lock | Unique index and `findOneAndUpdate` claim |
| A caller-supplied `X-Forwarded-For` chose the rate-limit IP | The first forwarded address was trusted | Forwarded headers are ignored until hop count is configured |

## Phase 1.4 review

Authenticated API routes and server actions take the business from the session (`requireApiBusiness` or `requireOwnedBusiness`). Public handlers are registration, login, logout, forgot-password, reset-password, email verification, and the contact form. Webhooks are signature-checked. Cron routes require `x-cron-secret`. Diagnostics require an explicit flag and that secret. `/api/ai` returns 404 in production. No route trusts a `businessId` from the body. `proxy.ts` blocks cross-site API writes except `/api/webhooks/`. Login and session-expiry redirects are relative paths, so a spoofed Host does not choose the destination. Unit coverage: 18/18.

## Phases 3–13

Existing implementations were left in place. No live call, payment, email, or WhatsApp message was sent.

- Phase 3: outbound calls still pass the consent gate, including `doNotCall`. Real Vapi calling and an Indian number are not configured here.
- Phase 4: STARTER stays ₹599 and GROWTH stays ₹1999. Boot refuses a live Razorpay key id. No payment was created.
- Phase 5: email failures are logged and do not roll back registration. There is no WhatsApp sender. Official WhatsApp remains blocked.
- Phase 6: dashboard and legal pages keep their placeholders. No legal entity text was invented.
- Phase 7: campaigns and leads stay tenant-scoped, with consent and the existing queue tests.
- Phase 8: a zero denominator returns a rate of 0. Ranges are resolved in the business timezone.
- Phase 9: opt-out, phone suppression, export, and recording deletion stay as implemented. Customer-data deletion was not moved onto the recording-deletion workflow.
- Phase 10: health check reports application and database only. Nothing was deployed.
- Phase 11: the complete integration command below passed on this tree.
- Phase 12: no separate load test was run, and no performance number was invented.
- Phase 13: commercial launch stays NO-GO until the external blockers below are done by the operator.

## Remaining work

Operator actions only. No further local code change is required for the checks that passed below.

## Files changed

Modified: `.env.example`, `docs/security.md`, recording and lead API routes, `lib/calls/recording.ts`, `lib/campaigns/queue.ts`, `lib/followups/process.ts`, `lib/db.ts`, `lib/db/database-name.test.ts`, `lib/models/mongoose.ts`, `lib/models/types.ts`, `lib/mongo-prisma.ts`, `lib/privacy/deletion.ts`, `lib/security/request.ts`, `lib/security/app-security.test.ts`, `lib/telephony/sync.ts`, `scripts/mongo-tests.json`.

Created: `lib/privacy/recording-deletion.ts`, `lib/privacy/recording-deletion.integration.test.ts`, `app/api/privacy/recording-deletions/reconcile/route.ts`, and the docs in this folder.

## Architecture decision

Recording deletion state lives in `recording_deletions`, not in opt-out rows and not only in the audit log. The audit log has no unique key per call, so it cannot prevent two completion rows. Opt-out rows mean a different thing.

Business deletion does not cascade `recording_deletions`. An uncertain provider delete can still be retried after the business row is gone. That is intentional. It is not a promise that Vapi has deleted the artifact.

## Test results this session

| Command | Result | Exit |
|---|---|---|
| Recording deletion integration | 15/15 | 0 |
| Public abuse integration | 5/5 | 0 |
| `app-security` unit file | 18/18 | 0 |
| `app-security` plus database-name unit tests | 21/21 | 0 |
| Node 22.24.0 `npm test` on the final tree | 174/174 | 0 |
| Node 22.24.0 `npm run test:integration` on the final tree | 315/315 | 0 |
| Node 22.24.0 `npm run test:security` | 28/28, already inside the 315 | 0 |
| Node 22.24.0 typegen, tsc, eslint, webpack build (76 pages), both audits, `git diff --check` | pass | 0 |

Unique tests are 174 + 315 = 489. The 28 security tests are not added again. This combined integration command exited 0. The earlier exit 1 was before this run.

## External blockers

- Render `X-Forwarded-For` behavior is unverified. `TRUSTED_PROXY_HOPS` stays empty until then.
- Hosted cron for opt-out and recording reconciliation is not configured in this repo.
- Vapi Indian outbound calling, Razorpay live payments, SMTP delivery, and WhatsApp are not verified from this environment.
- No production migration was run.

## Production configuration added

- `TRUSTED_PROXY_HOPS` — optional, empty by default.
- New index `recording_deletion_one_per_call` on `recording_deletions`.
- Reconcile URL: `POST /api/privacy/recording-deletions/reconcile` with `x-cron-secret`.

## Next actionable task

Operator setup only: confirm Render forwarding, set `APP_URL` and `TRUSTED_PROXY_HOPS`, take a database backup, and supply Vapi, Razorpay test, and email credentials outside this repo. Live Razorpay keys are refused at boot. No commit was made.
