# Stage 3 — Render deployment readiness

Read-only audit on 14 December 2026. Nothing was deployed. No application code, `.env`, or Git history was changed. No commit or push was made. MongoDB was not contacted. No database test was run. No secret value is printed in this report.

The tree that is safe to host is the current working tree, after it is reviewed and pushed. The commit on GitHub is not that tree.

## 1. Git status

| Item | Result |
| --- | --- |
| Branch | `main` |
| Remote | `origin` → `https://github.com/hitesh702/Ai-Agent.git` |
| Remote tracking | `main` and `origin/main` are the same commit `9c1e8f6` (`Added New feature`). Ahead 0, behind 0. |
| Working tree | 96 modified files, 3 deletions, 62 untracked paths |

Those local changes include the production database-name guard, Hostinger mailer, billing, voice webhooks, legal pages, and the SMTP scripts. They exist only on this machine.

`origin/main` still has an older `instrumentation.ts` that only checks that `MONGODB_URI` is non-empty. It does not require the database name `smartcall_production`. Deploying the GitHub branch would boot against whatever database is in the URI, including `callai`.

## 2. Local and remote differences

There is no unpushed commit. The entire production delta is uncommitted. A Render service connected to `main` would build `9c1e8f6`, not the working tree.

`lib/db/database-name.ts` is untracked. `lib/mongodb.ts` and `instrumentation.ts` are modified and not pushed. The SMTP scripts `scripts/verify-smtp.ts` and `scripts/test-smtp-delivery.ts` are untracked.

## 3. Secrets in Git

Tracked env files: `.env.example` only. No `.env`, `.pem`, or `.db` file is tracked. `.env` is ignored. Current history for those secret filenames is empty.

History search, values not printed:

| Pattern | Result |
| --- | --- |
| `mongodb+srv://` | One commit, `9c1e8f6`. The `.env.example` hit is a `USER:PASSWORD` placeholder. The docs hit has no userinfo. |
| `rzp_live_` / `rzp_test_` | `scripts/test-razorpay.ts` in `9c1e8f6`. The suffixes are empty. The working copy reads environment variables and has no live key literal. |
| `sk_live_`, `sk_test_`, private keys, `SMTP_PASS=` | No commits. |
| `AKIA` | Two old commits. The hits are inside a previously committed `frontend/node_modules` Vite bundle. They are not shaped like AWS access keys. `node_modules` is not tracked on `HEAD`. |

No real database URL, mailbox password, or Razorpay live key was found in Git history by these searches. This is not a full secret-scanner pass of every blob.

## 4. `.gitignore`

Ignores `.env` and the local, production, staging, and test variants. `.env.example` stays committable. Also ignored: `node_modules`, `.next`, `*.pem`, `*.db`, `prisma/dev.db*`.

That is the right set for Render. Do not commit `.env`.

## 5. Build and start

`package.json` scripts:

- `build`: `next build`
- `start`: `next start`

There is no `engines` field. TypeScript `strict` is on. `next.config.ts` does not set `typescript.ignoreBuildErrors`, `eslint.ignoreDuringBuilds`, or `output: "standalone"`. Leave those checks on.

Prisma schema is SQLite and is not the runtime database. `@prisma/client` generate reads `DATABASE_URL` from the schema. Set that variable on the Render service to the example sqlite URL so install and generate succeed:

`DATABASE_URL=file:./dev.db`

Do not put the MongoDB URI in `DATABASE_URL`. Do not run `db:migrate` or `db:studio` on Render.

Recommended commands:

- Build: `npm ci && npm run build`
- Start: `npm start`

## 6. Node.js

`next` `^16.4.6` requires Node `>=20.9.0` (`node_modules/next/package.json` engines). GitHub Actions CI uses Node 22. The app does not pin a version, so Render’s default can be too old.

Set `NODE_VERSION=22` on the service.

## 7. Next.js production build

`next build` runs with `NEXT_PHASE=phase-production-build`. `instrumentation.ts` returns immediately in that phase, so the build does not require live secrets and does not open MongoDB.

Dashboard pages call `cookies()` through the session helper, so they are dynamic and are not prerendered against the database.

CI (`.github/workflows/ci.yml`) still passes placeholder `AUTH_SECRET` and an unreachable `MONGODB_URI` whose path is `smartcall_production`. Those placeholders are for the build job. They are not production values. Do not copy the CI secret into Render.

`allowedDevOrigins` in `next.config.ts` includes a tunnel host. That setting applies to `next dev`. It is not the production origin.

## 8. Port and host binding

There is no custom HTTP server and no hardcoded port. Render’s Next.js guide states that `next start` binds `0.0.0.0` and reads `PORT`. Render sets `PORT` (default `10000`) and forwards public HTTPS to that port.

Do not set `PORT` in the dashboard unless you are changing Render’s own value. Do not bind `127.0.0.1`. Reserved ports `18012`, `18013`, and `19099` are not used.

## 9. Production environment variable names

Set these in the Render dashboard. Values are not listed.

Boot refuses to stay up in production unless these are present (`instrumentation.ts`, working tree):

| Name | Rule |
| --- | --- |
| `NODE_ENV` | Render sets `production`. Do not override it. |
| `NODE_VERSION` | `22` |
| `MONGODB_URI` | Path must be exactly `/smartcall_production`. |
| `AUTH_SECRET` | At least 32 characters. |
| `SUPPRESSION_HMAC_SECRET` | At least 32 characters, and different from `AUTH_SECRET`. |
| `APP_URL` | `https://` origin that matches the host users and webhooks use. |
| `VAPI_WEBHOOK_SECRET` | At least 16 characters. |
| `CRON_SECRET` | At least 16 characters. |
| `OPS_MONITORING_SECRET` | At least 32 characters, and different from `CRON_SECRET` and `AUTH_SECRET`. |
| `RAZORPAY_KEY_SECRET` | At least 8 characters. Test mode until live payments are approved. |
| `RAZORPAY_WEBHOOK_SECRET` | At least 8 characters. Test-mode webhook secret. |

Required for the product to function, not all checked at boot:

| Name | Role |
| --- | --- |
| `DATABASE_URL` | `file:./dev.db` so Prisma generate can load the schema. Not the runtime database. |
| `RAZORPAY_KEY_ID` | Test mode key id. The checkout page receives the key id. Never a live key in this stage. |
| `RAZORPAY_STARTER_PLAN_ID` | Test mode plan. |
| `RAZORPAY_GROWTH_PLAN_ID` | Test mode plan. |
| `VAPI_API_KEY` | Server only. |
| `VAPI_ORG_ID` | Server only. Browser voice tests. |
| `VAPI_PHONE_NUMBER_ID` | Outbound calls. |
| `TELEPHONY_PROVIDER` | `vapi` |
| `EMAIL_PROVIDER` | `resend` for production HTTPS mail. `smtp` or blank keeps Hostinger. |
| `RESEND_API_KEY` | Server only. At least 32 characters. Required at boot when the provider is `resend`. |
| `RESEND_FROM_EMAIL` | `noreply@mail.smartcall.in` on the verified domain. Display name is Smartcall. |
| `EMAIL_REPLY_TO` | `info@smartcall.in`. Optional. Invalid values fail boot when set. |
| `SMTP_HOST` | `smtp.hostinger.com`. Keep this for rollback. |
| `SMTP_PORT` | `465` |
| `SMTP_SECURE` | `true` |
| `SMTP_USER` | `info@smartcall.in` |
| `SMTP_PASS` | Mailbox password. Required at boot only when the provider is `smtp`. |
| `EMAIL_FROM` | `Smartcall <info@smartcall.in>` |
| `SUPPORT_INBOX` | `info@smartcall.in` |

Leave unset:

| Name | Why |
| --- | --- |
| `NODE_TEST_CONTEXT` | If set, the Mongo helper replaces `MONGODB_URI` with `TEST_MONGODB_URI`. |
| `TEST_MONGODB_URI` | Tests only. |
| `ENABLE_EMAIL_DIAGNOSTICS` | Turns on `POST /api/test-email`. |
| `ENABLE_DB_DIAGNOSTICS` | Turns on `GET /api/mongodb-ts`. |
| `RESEND_TEST_EMAIL` | Diagnostic recipient. |
| `VAPI_SAVED_ASSISTANT` | `true` refuses to dial. Leave empty until a saved assistant is confirmed. |
| `VAPI_SERVER_URL` | Optional. When set, it replaces `APP_URL` as the Vapi webhook origin. |

`OPENAI_API_KEY` is optional and only for summaries. `CALL_RECORDING_ENABLED` should stay `false`.

## 10. Production startup validation

On the Node.js production server, `register()` checks the secret lengths, requires `APP_URL` to start with `https://`, parses `MONGODB_URI`, and accepts only the database name `smartcall_production`. It does not connect and does not print values.

`connectMongoDB()` repeats the database-name check before the first connection. A missing `MONGODB_URI` in the process would load dotenv from a local `.env`. The Render image must not contain a `.env`. The dashboard variables are the source of truth.

This guard is in the working tree only. It is not on `origin/main`.

## 11. Health check

`GET /api/monitoring` pings MongoDB and returns JSON:

- `200` with `database: "up"` when the ping succeeds
- `503` with `database: "down"` when it fails or exceeds 2 seconds

The body does not include the URI or the error text. The route is public. The connection timeout in `lib/mongodb.ts` is 10 seconds, which is longer than Render’s HTTP health-check limit of 5 seconds.

Render’s default health check is a TCP connect to `PORT`, with a 5 second limit. An HTTP health check must return `2xx` or `3xx` within 5 seconds. A `503` fails the deploy and, on a running instance, leads to a restart after repeated failures.

Use the TCP check for the first deploy. After Atlas answers, `GET /api/monitoring` is the operator check. Promoting that path to the Render HTTP health check also makes a database blip restart the web process. There is no separate liveness route that returns 200 without MongoDB.

## 11a. Telegram operational alerts

`GET /api/ops/status` remains the authenticated status poll. `GET /api/monitoring` stays public and does not send alerts. Telegram is off unless `TELEGRAM_ALERTS_ENABLED=true`. The bot token and chat id are read only on the server. The request goes to `https://api.telegram.org` and refuses redirects. The token is not written to logs.

The message is plain text: Smartcall Production Alert, environment, severity, service, failure count, timestamp in Asia/Kolkata, website, and a fixed operator action. It does not include customer names, phone numbers, email addresses, transcripts, credentials, payment data, or raw errors.

`sendMessage` uses one explicit IPv4 HTTPS request to `api.telegram.org`. TLS certificate verification stays on. That client is not used for Resend or any other provider, and it does not change DNS for the process. A failed send is not retried. A provider log may include an allowlisted network code such as `ETIMEDOUT` or `ENETUNREACH`. It does not include the token, chat id, URL, or error text.

The same alert names as the existing status report are covered: observed email delivery failures already recorded for SMTP and Resend, Razorpay webhook failures, Vapi failures and failed calls, cron failures, failed campaigns, follow-ups still queued after 24 hours, opt-out requests still PENDING, recording deletions that reached the attempt limit, and a database ping failure. The email count is not by itself a new Resend outage. Follow-ups inside their schedule and completed opt-outs are not alerts. A healthy poll sends nothing.

One alert name is claimed in `ops_alert_claims` for 15 minutes. That claim is shared by application instances and remains after a restart. A sender that crashes keeps the name for at most 60 seconds, then another instance may send. If Telegram accepts the message, `ALERT_WEBHOOK_URL` is not also called. A timeout or network error also skips the webhook, because the message may already have been accepted, and the 15-minute cooldown still applies. A definite Telegram rejection uses the webhook once. None of this is exactly-once delivery. A failed alert delivery does not create another alert and does not change the database status.

This process cannot send a Telegram message when it is stopped or unable to reach `api.telegram.org`. Render's own health check is what reports that outage. A database failure can be reported while the process is still running. If the claim collection itself cannot be written, that database alert uses a 15-minute cooldown in the current process only. Another instance can send its own copy, and a restart clears that local cooldown. Other alerts wait until the claim collection is writable.

Rollback is `TELEGRAM_ALERTS_ENABLED=false` and a restart. Existing claim documents can stay. They hold alert names and timestamps, not customer data or the bot token. The webhook is used again after the stored cooldown for that name ends.

## 11b. Temporary network diagnostic

`GET /api/ops/network-diagnostics` is a temporary check for Render, which has no shell on the free plan. It is off unless `OPS_NETWORK_DIAGNOSTICS_ENABLED=true`. Authentication is `x-ops-secret` and happens before any DNS or connection attempt. The only destinations are `api.telegram.org:443` and `api.resend.com:443`. TLS verification stays on. Redirects are not followed. The response has `Cache-Control: no-store` and contains allowlisted error codes, status codes, record counts, and durations. It does not contain addresses, credentials, or raw errors. The route does not send Telegram messages, send email, or write to MongoDB. One run at a time is allowed, and at most four runs are allowed in ten minutes. The default HTTPS and fetch probes keep a 3 second budget. `https4` is a separate credential-free GET `/` with `family: 4`, verified TLS, and its own budget of up to 10 seconds.

Enable the flag, restart, and call it once with `x-ops-secret`. Compare `checks.https4` with `checks.fetch` for `api.telegram.org`. Then set the flag back to `false` and restart. Remove the route, its library, its test, and the environment variable after the investigation. Removing the diagnostic does not change the IPv4 Telegram client or the claim collection.

## 12. Memory

This audit did not run a production build and did not measure RSS.

CI sets `--max-old-space-size=2048` for `tsc`. Render Free web services have 512 MB RAM. The Starter instance type is also 512 MB. A Next.js 16 compile and a running Mongoose server do not fit that budget reliably.

Use a paid instance with at least 2 GB RAM (Render Standard). If the build exits with a JavaScript heap error, set the build environment variable `NODE_OPTIONS=--max-old-space-size=1536` on that 2 GB instance so the OS still has memory. Do not set a 2 GB heap on a 512 MB instance.

Free instances also spin down after idle time. A voice webhook and a payment webhook cannot wait on a cold start. Use an always-on paid instance.

## 13. Hostinger SMTP on Render

The app already uses Nodemailer on port 465 with implicit TLS (`SMTP_SECURE` is true unless it is exactly `false`). That matches Hostinger.

Render’s current outbound rules, from the free-plan docs and the 16 September 2025 changelog, confirmed against Render’s SMTP article dated 25 November 2026:

| Port | Free web service | Paid web service |
| --- | --- | --- |
| 25 | Blocked | Blocked |
| 465 | Blocked | Allowed |
| 587 | Blocked | Allowed |

A free service will time out on `smtp.hostinger.com:465`. The failure looks like a network error, not a wrong password. Hostinger SMTP from this app requires a paid Render instance. Port 465 and `SMTP_SECURE=true` stay as they are. Do not switch to port 25.

## 13a. Resend HTTPS mail

Production mail uses Resend over HTTPS so it does not depend on Render's SMTP ports. Set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL=noreply@mail.smartcall.in`, and `EMAIL_REPLY_TO=info@smartcall.in` on the Render web service. Do not mark the API key for the client build. Keep the Hostinger mailbox and `SMTP_*` values.

`register()` checks the selected provider. A missing Resend key, a short key, an invalid sender, or an invalid reply-to stops production boot. The error text does not include the key. Build time skips this check. Blank `EMAIL_PROVIDER` still means SMTP, and then boot requires the four SMTP settings.

The sender display name is Smartcall. Welcome, email verification, password reset, payment, subscription, and contact mail keep their current templates. Verification and reset links use `APP_URL`. Appointment and follow-up notifications are WhatsApp and are not sent as email.

Resend acceptance returns a message id. That is not inbox delivery. Retries reuse one `Idempotency-Key`. At most three attempts run, and only for timeouts, network errors, rate limits, and temporary provider errors. SMTP is not retried, because it has no idempotency key. A failed Resend request is not sent again through Hostinger.

Logs store `provider` and a category: `authentication`, `rate_limit`, `network`, `timeout`, `rejected`, `unavailable`, or `configuration`. They do not store the API key, tokens, message bodies, or recipient addresses. Failures still increment the existing `smtp` counter so current alerts keep working. `GET /api/monitoring` stays public. `GET /api/ops/status` still requires `OPS_MONITORING_SECRET`. Cron authentication is unchanged.

Deployment sequence:

1. Confirm `mail.smartcall.in` is verified in Resend and DNS has SPF, DKIM, and DMARC.
2. Add the Resend variables on the Render service. Leave Hostinger variables in place.
3. Deploy this build. Boot fails closed if the selected provider is incomplete.
4. Send one approved test: `npx tsx scripts/send-resend-test.ts --to <address> --confirm send-one`. Do not run it until the recipient and the send are approved. It writes nothing to MongoDB.
5. Read the message id. Then check the inbox separately.

Rollback: set `EMAIL_PROVIDER=smtp` or remove it, then restart. No database migration is involved. The previous SMTP code path remains in the build.

Limitations: provider acceptance is not delivery confirmation. Resend retries cannot repair an email that Resend accepted and then dropped later. The manual script sends one real message when confirmed, so automated tests do not run it. `POST /api/test-email` stays disabled unless `ENABLE_EMAIL_DIAGNOSTICS=true`, and it is not a public test route. Appointment and follow-up email were not added.

## 14. MongoDB isolation

Runtime code uses one URI, `MONGODB_URI`, and the database name in its path. The working tree refuses every name except `smartcall_production`, including `callai`.

Render must get a new URI whose path is `/smartcall_production`. The Atlas user should have `readWrite` on that database only, with no role on `callai`. Do not restore or copy `callai`.

Create the empty database before the first signup. Registration writes the user and business inside a transaction, and that transaction must not be the command that creates the database.

Render does not give a stable outbound address unless static outbound IPs are enabled. Atlas Network Access has to allow those addresses. A wide-open `0.0.0.0/0` entry is weaker. Prefer static outbound IPs on the paid service, then allow only those addresses. The database user is still limited to `smartcall_production`.

`TEST_MONGODB_URI` and `NODE_TEST_CONTEXT` stay unset so the process cannot switch databases.

## 15. Razorpay and Vapi webhooks

Both providers must reach a public HTTPS origin. Render supplies `https://<service>.onrender.com` before any custom domain exists.

Razorpay, test mode only:

- Endpoint: `https://<public-host>/api/webhooks/razorpay`
- Method: `POST`
- Secret: the test-mode value of `RAZORPAY_WEBHOOK_SECRET`, different from `RAZORPAY_KEY_SECRET`
- Events the app handles include `subscription.activated`, `subscription.charged`, `subscription.cancelled`, `subscription.completed`, `subscription.halted`, `subscription.updated`, and `payment.failed`
- Key id, key secret, and plan ids must all be test mode. Live keys are out of scope.

Vapi:

- Call events: `https://<public-host>/api/webhooks/vapi`
- Appointment tools: `https://<public-host>/api/webhooks/vapi/tools`
- The origin is `VAPI_SERVER_URL` if set, otherwise `APP_URL` (`lib/telephony/vapi-outbound.ts`)
- `VAPI_WEBHOOK_SECRET` is required at boot
- The saved-assistant flag stays empty until the dashboard URL and HMAC credential are confirmed. `VAPI_SAVED_ASSISTANT=true` refuses to dial

When `smartcall.in` is attached later, change `APP_URL`, the Razorpay webhook, and the Vapi server URL in the same cutover. An `APP_URL` of `https://smartcall.in` while DNS still points elsewhere will put the wrong host in password-reset links and call webhooks.

## 16. Scheduler

Nothing in the process runs on a timer. Follow-ups and campaigns move only when something calls:

- `POST /api/campaigns/process`
- `POST /api/followups/process`
- `POST /api/privacy/opt-outs/reconcile`

Those three routes also run phone-opt-out reconciliation. `scripts/backfill-phone-suppression.ts` is not a production migration. It connects only after the disposable-server ownership checks prove the process owns that local mongod. A database name is not accepted as proof. Set `SUPPRESSION_HMAC_SECRET` before the first production boot. Deploying this build to Render before that secret exists will stop the web process from starting.

A valid `x-cron-secret` header runs them for every business. Without that header they run only for a signed-in business. `x-ops-secret` does not.

Render Cron Jobs are separate paid services. Two jobs, every minute, each a `POST` with header `x-cron-secret` set from `CRON_SECRET`. Use the `https://` service URL. Do not point them at a tunnel. Do not start a campaign as part of setup. Do not put `OPS_MONITORING_SECRET` on these jobs.

`CRON_SECRET` must already be at least 16 characters or the web process will not boot.

## 16a. Operations monitoring on Render

`GET /api/monitoring` stays public. Use it, or an empty health-check path, for Render's own health check. Render's health checker does not send custom headers.

`GET /api/ops/status` is a separate authenticated poll:

1. In a local terminal, generate a value and keep it out of git, chat, and tickets: `openssl rand -base64 48`.
2. Compare it with the existing Render values of `CRON_SECRET` and `AUTH_SECRET`. If it matches either, generate another value.
3. Open the Render web service, then Environment, and add `OPS_MONITORING_SECRET` with that value. Do not mark it for the client build.
4. Save the environment. Set this variable before the next deploy of a build that requires it. A production boot without a valid value refuses to start and does not print the value.
5. Leave every cron job on header `x-cron-secret`. Those jobs are `POST /api/campaigns/process`, `POST /api/followups/process`, `POST /api/privacy/opt-outs/reconcile`, `POST /api/privacy/recording-deletions/reconcile`, `POST /api/privacy/retention/run`, and `GET /api/ops/preflight`.
6. Point the operations monitor at `GET https://<service>.onrender.com/api/ops/status` with header `x-ops-secret`. Do not send `x-cron-secret` on that request.
7. Leave `ALERT_WEBHOOK_URL` unset until an https endpoint outside private networks is chosen. The status route can post a short count summary there after authentication. The same alert name is claimed in MongoDB for 15 minutes, including after a restart. Leave `TELEGRAM_ALERTS_ENABLED=false` until `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are stored on the server. When Telegram is enabled and accepts an alert, or the request times out, the webhook is not also called. A definite rejection uses the webhook once. If this process is down, it cannot send either alert. If MongoDB is down, only the database-down alert is attempted, and its cooldown is local to that process.

## 17. CallAI branding still in the product

Transactional email templates already say Smartcall. These customer-facing surfaces still say CallAI and should change before a public launch. They do not block a private Render boot.

| Surface | File |
| --- | --- |
| Browser title and description | `app/layout.tsx` |
| Logo and navigation | `component/Navbar.tsx`, `component/Footer.jsx`, `component/DashboardShell.tsx` |
| Marketing sections | `component/HeroSection.tsx`, `component/FAQSection.tsx`, `component/HowItWorks.tsx`, `component/CoachingSection.tsx`, `component/CallPreview.tsx`, `component/DashboardPreview.tsx`, `app/(public)/howItWork/page.tsx` |
| Auth screens | `app/login/page.tsx`, `app/register/page.tsx`, `app/forgot-password/page.tsx`, `app/reset-password/page.tsx`, `app/verify-email/page.tsx`, `app/onboarding/business/page.tsx`, `component/AuthForms.tsx` |
| Support, contact, and draft legal pages | `app/support/page.tsx`, `app/contact/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/refund/page.tsx`, `component/legal/LegalDocument.tsx` |
| Razorpay checkout name | `component/billing/SubscriptionButton.tsx` (`name: "CallAI"`) |
| Razorpay notes | `lib/billing/checkout-service.ts`, `lib/billing/checkout/route.ts` (`product: "CallAI"`) |
| Default voice agent name | `lib/ai/system-prompt.ts` |
| Diagnostic mail subject | `app/api/test-email/route.ts` |

The session cookie is named `callai_session` (`lib/auth/session.ts`). Renaming it signs everyone out. Leave it until a dedicated change.

Internal comments, test fixtures, and the package name `"callai"` are not shown to customers.

## Recommended Render settings

| Setting | Value |
| --- | --- |
| Service type | Web Service |
| Language | Node |
| Region | Same region as the Atlas cluster |
| Branch | A reviewed branch that contains this working tree. Not today’s `origin/main`. |
| Root directory | Repository root |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |
| `NODE_VERSION` | `22` |
| Instance | Paid, at least 2 GB RAM (Standard). Always on. |
| Health check path | Empty for the first deploy (TCP to `PORT`) |
| Auto-deploy | Off until that reviewed commit is the branch you intend to ship |
| Custom domain | After the `onrender.com` origin is healthy |

## Blockers

1. **GitHub `main` is the wrong build.** It lacks the `smartcall_production` guard and the rest of the uncommitted product. Do not connect Render to it.
2. **Free and 512 MB Starter instances are unfit.** They block outbound SMTP on port 465 and are below the memory CI already asks for typecheck. Webhooks also need an always-on process.
3. **Atlas is not finished from this machine.** The empty `smartcall_production` database, a user restricted to that database, and network access for Render’s outbound addresses are still prerequisites. This audit did not connect.
4. **`APP_URL` must be the host that is actually serving.** Use `https://<service>.onrender.com` until DNS for `smartcall.in` points at Render. Then change `APP_URL` and both webhook dashboards together.
5. **Live Razorpay keys stay off.** Test mode key, secret, plans, and webhook only.

## Safest deployment sequence

1. Keep the service uncreated until the working tree is reviewed. Do not deploy `9c1e8f6`.
2. In Atlas, create empty `smartcall_production` (empty `users` and `businesses` collections, no documents). Create a user with `readWrite` on that database only. Do not touch `callai`.
3. After approval, commit and push the working tree to a new branch. Exclude `.env`. Confirm `.env.example` still has empty passwords.
4. Create the paid Render web service from that branch with the settings above. Auto-deploy off.
5. Enter the environment names from section 9, including `OPS_MONITORING_SECRET`. `MONGODB_URI` path is `/smartcall_production`. `DATABASE_URL` is `file:./dev.db`. `APP_URL` is `https://<service>.onrender.com`. Razorpay values are test mode. Leave the diagnostic flags unset.
6. Enable static outbound IPs and allow those addresses in Atlas.
7. Deploy once. The process should stay up. `GET /api/monitoring` should return `database: "up"`.
8. In Razorpay test mode, register the webhook URL on that host. In Vapi, set the call and tool server URLs on that host. Do not switch on live payments.
9. Add two Render cron jobs, every minute, `POST` to `/api/campaigns/process` and `/api/followups/process` with header `x-cron-secret`. Add the status poll from section 16a with `x-ops-secret` only. Leave the Render health check on `/api/monitoring` or empty.
10. Confirm one signup on the empty production database creates one user and one business and no copied `callai` data.
11. Attach `smartcall.in` only after that. Update `APP_URL`, the Razorpay webhook, and the Vapi URLs in the same change.
12. Change the CallAI customer-facing strings before the public DNS cutover.

Waiting for approval before any commit, push, Atlas change, or Render service is created.
