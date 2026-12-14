# CallAI — Production Readiness Audit

**Date:** 12 December 2026, with a verification addendum on 13 December 2026  
**Scope of the 12 December inspection:** Source inspection of the repository only. No application code was changed during that inspection. No deployment was made. The existing MongoDB database was not connected to, queried, restored, or modified. No payments, webhooks, emails, or phone calls were sent. No test that uses `MONGODB_URI` was executed during that inspection. The 13 December section below records the later checks.

**Method:** Routes, services, models, prompts, billing, telephony, privacy libraries, pages, and tests were read from source. Environment findings list variable names and whether a local file has a non-empty value. Values are not included. Items that depend on a live provider, a browser, or the database are marked **NOT VERIFIED**.

An older write-up, `docs/COMPLETE_PROJECT_REPORT.md`, is stale on two points that this audit rechecked: the signed-in dashboard does query the database, and the live Razorpay webhook does update subscription rows. That older document must not be used as the launch decision.

**Decision: not production-ready.** The checks below were run on 13 December 2026. Nothing was deployed. No call, payment, or email was sent. The `callai` database was not opened.

## Razorpay activation fix, 13 December 2026

An `authorized` payment does not activate a subscription. Activation requires a captured payment, currency INR, the plan amount, a payment id, an order id, the subscription id on that payment, and the same business id stored on the subscription. `payment.captured` and `order.paid` can activate when those fields match. `subscription.activated` and `subscription.charged` can activate only when the subscription status is `active` and the payment is `captured`. `order.paid` also requires the order id, amount, and currency to match the payment, and the order status `paid`.

`payment.authorized`, `payment.failed`, `subscription.authenticated`, `subscription.pending`, and unknown events do not activate. `payment.refunded` and `refund.processed` cancel the local subscription. A later captured event does not turn a cancelled subscription back on. The same Razorpay event id is stored once for 30 days. A signature is checked before that claim. An older billing period does not replace a newer one.

The checkout handler does not write a subscription status. It shows “Your plan is now active” only when `/api/billing/verify` returns status `ACTIVE`. That route checks the checkout signature, then reads the payment and subscription from Razorpay and uses the same captured-payment rules. A browser payload alone is not accepted.

This was not sent to Razorpay. Live Mode was not enabled. MongoDB was not opened.

| Check | Result |
|---|---|
| `npx tsx --test lib/billing/razorpay-activation.test.ts` | 9 passed, 0 failed. In-memory rows only. |
| `npm test` | 136 passed, 0 failed. No MongoDB. |
| ESLint on the files changed for this fix | Exit 0. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. A first run failed on duplicate generated files under `.next` (`routes.d 2.ts` and the same pattern for three other files). Those copies were removed. The application error in that run was a test parameter type, which was corrected. The second run was clean. |

Manual check still required: in Razorpay Test Mode, send `payment.authorized` and then `payment.captured` for a test subscription and confirm the plan stays inactive until the captured event. Do not use Live Mode.

## Billing period source, 13 December 2026

The billing period is Razorpay `current_start` and `current_end` on the subscription. Checkout verification reads those fields from the fetched subscription. Webhook activation reads the same fields from the event. Both call `decideBillingPeriod`. The plan price is not a cycle length, so a 90-day Razorpay cycle is stored as 90 days.

If either timestamp is missing, not a positive time, or the end is not after the start, checkout returns 409 and the webhook leaves the subscription pending. Neither path uses the server clock or adds one month.

An equal or earlier end does not replace a stored period. A later Razorpay end replaces the stored start and end together. Authorized, failed, refunded, and invalid events do not create or move a period. A refund leaves the existing dates in place and a later capture does not reactivate the subscription.

| Check | Result |
|---|---|
| `npm test` | 140 passed, 0 failed. No MongoDB and no Razorpay API call. |
| ESLint on the files changed for this fix | Exit 0. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. |

External check still required: complete one Test Mode checkout and compare `current_start` and `current_end` in Razorpay with the subscription row. Do not use Live Mode.

## Vapi integration audit, 13 December 2026

No request was sent to Vapi. The dashboard was not opened. MongoDB was not opened.

### Locally verified

- **Transient mode** is the default. `VAPI_SAVED_ASSISTANT` empty, or any value other than `true` or `confirmed`, builds a transient assistant. Its server URL is `{APP_URL or VAPI_SERVER_URL}/api/webhooks/vapi` with a 20 second timeout. The per-call token is the header `x-callai-webhook-token`, an HMAC of `AUTH_SECRET` and `call-webhook:<callId>`. It is not a token shared by every call.
- **Saved mode** dials only when `VAPI_SAVED_ASSISTANT=confirmed`, `VAPI_ASSISTANT_ID` is a UUID, `VAPI_WEBHOOK_SECRET` is at least 16 characters, and `AUTH_SECRET` can sign the per-call token. The request sends `assistantId` and that call’s token in `assistantOverrides.metadata.callWebhookToken`. It does not send a server URL, a tool URL, or a credential id, so the dashboard HMAC credential can attach. `true` still refuses to dial.
- **Header token wins.** If `x-callai-webhook-token` is non-empty, metadata is not used. A token for another call is rejected. The appointment tool token uses a different HMAC purpose and is not accepted as the call webhook token.
- **HMAC.** `readWebhookBody` verifies `x-signature` over the raw body before `JSON.parse`. The signed text is `{x-timestamp}.{raw body}`, SHA-256, hex, no prefix, secret `VAPI_WEBHOOK_SECRET`. Comparison is `timingSafeEqual`. Production rejects a missing secret. A wrong secret, a changed body, a stale timestamp, and a prefixed signature are rejected. The same timestamp can be retried inside five minutes.
- **Duplicates.** The first final duration is stored. `recordCallBillingOnce` returns `duplicate` when the call already has a ledger row. A second follow-up for the same call is skipped. A campaign outcome is applied only while that campaign lead is still `CALLING`.
- **Recording.** Transient assistants set audio and video recording off, and the caller cannot turn it on. Saved-assistant requests now set the same flags on `assistantOverrides`.
- **Gates before any provider request.** Consent, do-not-call, business calling hours, and the India window. The India window is 09:00 inclusive through 21:00 exclusive in `Asia/Kolkata`, so 20:59 is allowed and 21:00 is not. A wider business window does not override it. One dial lock per lead and one active call per lead block a second dial. A minute is reserved only after those checks, and only when a paid plan is active.
- **Fail closed.** A missing phone-number UUID, assistant id, webhook secret, or `AUTH_SECRET` throws before `fetch`. `fetch` is not called.

| Check | Result |
|---|---|
| `npm test` | 140 passed, 0 failed. No MongoDB and no Vapi request. |
| ESLint on the Vapi files changed in this pass | Exit 0. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. |

### Not verified on the Vapi dashboard

Do these by hand. This repository cannot see the dashboard.

1. Leave `VAPI_SAVED_ASSISTANT` empty until the steps below are visible. `true` refuses to dial. Set `confirmed` only after a person has checked the dashboard.
2. On the saved assistant, set the server URL to `https://smartcall.in/api/webhooks/vapi` and the timeout to 20 seconds. Do not put `x-callai-webhook-token` or any static secret on that assistant.
3. On each function tool, set the server URL to `https://smartcall.in/api/webhooks/vapi/tools`. Do not put a static tool token on the tool. Saved-mode requests do not attach appointment tools. The tool route accepts only the per-call header `x-callai-call-token`, which transient mode sends. A saved-assistant tool call without that header is rejected.
4. Create the HMAC credential with header `x-signature`, timestamp header `x-timestamp`, payload `{timestamp}.{raw body}`, SHA-256 hex, and no prefix. Put the same secret in `VAPI_WEBHOOK_SECRET`.
5. Turn audio and video recording off on the assistant and on the phone number. The request also asks for recording off.
6. Copy the assistant UUID into `VAPI_ASSISTANT_ID`.

## Email delivery, 13 December 2026

No message was sent. Hostinger was not contacted. No SMTP password was written into the repository.

Nodemailer reads `SMTP_HOST`, `SMTP_PORT` (default 465), `SMTP_SECURE` (implicit TLS unless the value is exactly `false`), `SMTP_USER`, `SMTP_PASS`, and `EMAIL_FROM`. The public inbox is `info@smartcall.in`. `SUPPORT_INBOX` overrides only the contact-form recipient. The intended From header is `Smartcall <info@smartcall.in>`.

Welcome, verification, password reset, payment, subscription, and contact messages each have a template. Password reset now sends the shared template. Signup, verification, payment, and subscription mail go through `deliverEmail`, which returns `skipped` on failure and does not undo the account or the payment. The contact form returns an error when mail is not sent. A failed password-reset send deletes the hashed token and still returns the same sentence used for an unknown address, so the response does not reveal whether the account exists and does not leave a usable reset link. Connection, greeting, and socket timeouts are 15 seconds, 15 seconds, and 20 seconds. A provider error is logged by name only.

| Check | Result |
|---|---|
| `npm test` | 146 passed, 0 failed. No MongoDB and no SMTP connection. |
| ESLint on the email files changed in this pass | Exit 0. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. |

### Hostinger setup, still manual

1. In hPanel, open Emails and create the mailbox `info@smartcall.in`.
2. Open that mailbox’s SMTP or “Connect apps” settings. Copy the host, port, username, and password into `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS`. Set `SMTP_SECURE=false` only when Hostinger shows STARTTLS, usually port 587. Otherwise leave `SMTP_SECURE=true`.
3. Set `EMAIL_FROM` to `Smartcall <info@smartcall.in>`. Leave `SUPPORT_INBOX` unset, or set it to `info@smartcall.in`.
4. In the domain DNS screen, copy the SPF, DKIM, and DMARC records Hostinger displays. Publish those values exactly. Do not invent a TXT record.
5. Leave `ENABLE_EMAIL_DIAGNOSTICS` unset. After the mailbox exists, one message may be sent with `POST /api/test-email` to the address in `RESEND_TEST_EMAIL`. Do not do that from this audit.

## Fresh production database (Option A), 13 December 2026

The production database name is **`smartcall_production`**. It is a new empty database. It is not `callai`, and it is not a test, build, or unused name. This pass did not create the database, did not connect to MongoDB, and did not read or copy anything from `callai`.

### What controls the database name

| Location | What it does |
|---|---|
| `MONGODB_URI` | The only runtime connection string. The database name is the URL path (`.../smartcall_production`). There is no separate database-name variable. |
| `lib/mongodb.ts` `connectMongoDB` | Calls `mongoose.connect` with that URI. In production, outside the build phase, it refuses to connect unless the path is exactly `smartcall_production`. `autoIndex` is set to true. |
| `instrumentation.ts` | On production boot, outside the build phase, applies the same name check before the server finishes starting. It does not query for users or other records. |
| `lib/db/database-name.ts` | `PRODUCTION_DATABASE_NAME` is `smartcall_production`. `productionDatabaseRefusal` still rejects `callai` and test or build names. `productionStartupDatabaseError` accepts only the fresh name. Neither function opens a connection. |
| `lib/testing/isolated-mongo.ts` `databaseNameFromUri` | Reads the path from a URI. Integration tests use `TEST_MONGODB_URI` and refuse the name `callai`. They do not fall back to `MONGODB_URI`. |
| `TEST_MONGODB_URI` | Isolated tests only. Absent locally. Never set this to `callai` or to `smartcall_production`. |
| `DATABASE_URL` | SQLite file for `prisma migrate` and the dry-run script. Application runtime does not use it. |
| `.github/workflows/ci.yml` | Build placeholder `mongodb://127.0.0.1:9/smartcall_production`. Port 9 is unreachable. The workflow does not create the database. |
| `.env.example` | Placeholder URI whose path is `smartcall_production`. No real username, password, or host. |

Mongoose uses the database in the URI. The code does not pass a second database name and does not hardcode `callai`.

### Empty database

Signup creates the first `users` and `businesses` documents in one transaction. It does not look for an existing owner, subscription, or seed row. Login of an unknown email returns the normal invalid-login response. A user without a business gets a support message; signup does not create that state.

There is no admin role and no admin seed. Onboarding edits the business created at signup. With no subscription, the billing page has no paid plan, included minutes and leads are zero, and adding leads or placing a call returns “Subscribe to a plan”. Checkout creates the first subscription row as pending. Campaign and follow-up jobs find no work when those collections are empty.

The first connection builds indexes for the Mongoose models because `autoIndex` is true. Those collections are `users`, `businesses`, `business_knowledge`, `agents`, `leads`, `calls`, `call_results`, `appointments`, `campaigns`, `campaign_leads`, `follow_ups`, `subscriptions`, `razorpay_webhook_events`, `billing_usages`, `rate_limits`, and `privacy_audit_events`. The first use of checkout, minute holds, call billing, consent evidence, dial locks, or browser voice tests creates `checkout_locks`, `usage_holds`, `call_billing_events`, `call_consent_evidence`, `call_dial_locks`, and `browser_voice_tests` and calls `createIndexes`. This was confirmed from the schema source. It was not run against a server.

Opening the billing page for a new business writes one `billing_usages` row for the current month. That is the first usage record, not a requirement that one already exists.

### Scripts that must not be aimed at production

| Script | Effect | Guard added |
|---|---|---|
| `npm run db:migrate` | `prisma migrate dev` against the SQLite `DATABASE_URL`. It does not create or delete MongoDB collections. | Do not point `DATABASE_URL` at a MongoDB URI. |
| `scripts/dry-run-sqlite-to-mongodb.ts` | Reads SQLite and counts MongoDB documents. It does not insert or delete. | Refuses `callai`, `smartcall_production`, and test or build names before `mongoose.connect`. Do not run it. |
| `.e2e-cleanup.ts` | Deletes users whose email starts with `e2e-` and ends with `@example.com`, and businesses owned by those users. | Refuses `callai` and `smartcall_production` before any query. Do not run it. |
| `tests/isolated/stage2-billing.test.ts` | Can `dropDatabase` on the isolated test database. | Runs only with `TEST_MONGODB_URI`, and refuses the name `callai`. Not run in this pass. |
| Other `*.test.ts` files that call `deleteMany` | Not part of `npm test`. They write only if executed against a URI. | Do not run them with `MONGODB_URI` pointed at `callai` or `smartcall_production`. |

No seed script inserts a production user, business, or subscription.

### Checks in this pass

| Check | Result |
|---|---|
| Database connection | Not opened. No cluster was created. |
| `npx tsx --test lib/db/database-name.test.ts` | 5 passed, 0 failed. No connection. |
| `npm test` | 127 passed, 0 failed. No MongoDB. |
| ESLint on the files changed for this pass | Exit 0. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. |

### Manual steps later

1. In the MongoDB host, create an empty database named `smartcall_production` on a cluster that is not the `callai` database. Do not copy, restore, or import `callai`.
2. Put the connection string only in the host environment. The path must end in `/smartcall_production`. Leave the local `.env` on its current database. Do not commit the string.
3. Start the application. The first real connection creates the collections and indexes. Do not run a seed.
4. Create the first account from the signup page. Then complete the business profile and, when payments are intended, start checkout in Razorpay Test Mode.
5. Do not run the dry-run script, `.e2e-cleanup.ts`, or `npm run db:migrate` against this database.

## Completion pass — 13 December 2026

### 1. Completed and tested

| Check | Result |
|---|---|
| ESLint `npx eslint . --max-warnings 0` | Exit 0 after an unused constant was removed. The first run had 1 warning and 0 errors. |
| `npm test` | 125 passed, 0 failed, about 5.2 seconds. The script does not open MongoDB. |
| `npx tsc --noEmit` with a 2 GB heap | Exit 0. |
| `npx next build` | Exit 0. Next.js 16.4.6 compiled and generated 74 pages. The process used an unreachable `MONGODB_URI` whose database name was `smartcall_production`. It did not use `callai`. The build was not deployed. |
| Integration tests | Not run. `TEST_MONGODB_URI` is absent. They were not pointed at `MONGODB_URI`. |
| Public pages in a local dev server | `/register`, `/privacy`, `/contact`, `/support`, `/verify-email`, and `/refund` rendered. The dev server was given the same unreachable `smartcall_production` URI. The contact form was not submitted. Signup was not submitted. No dashboard page was opened. |

Code covered by those unit tests:

- Saved-assistant preview puts the per-call token only in `assistantOverrides.metadata.callWebhookToken`. The preview has no server URL, credential id, or webhook header. `VAPI_SAVED_ASSISTANT=true` still refuses to dial. `confirmed` is the only value that builds a saved-assistant request, and the unit test mocks `fetch`.
- Vapi HMAC, duplicate duration billing, recording forced off, consent, and the India window. 09:00 and 20:59 IST are allowed. 08:59 and 21:00 IST are rejected. The window end in code is 21:00 exclusive, which is what makes 20:59 allowed.
- Razorpay `payment.failed` and `subscription.pending` do not activate. `payment.refunded` and `refund.processed` are cancellation effects. This is a pure function test, not a live webhook.
- Email templates escape HTML and do not contain SMTP secrets.
- `CRON_SECRET` still rejects a missing or wrong `x-cron-secret` before the all-business campaign and follow-up jobs.
- Production boot still refuses database name `callai` and names with a `test`, `build`, or `unused` segment.

Login is not blocked when `emailVerifiedAt` is empty. Existing accounts can still sign in. Signup still returns 409 for an email that already exists, so an existing user is not sent into onboarding.

### 2. Implemented but not externally verified

- **Saved assistant path.** With `VAPI_SAVED_ASSISTANT=confirmed`, a UUID assistant id, `VAPI_WEBHOOK_SECRET` of at least 16 characters, and `AUTH_SECRET`, outbound dialing sends `assistantId` and the per-call token in that request's metadata. It does not put the token on a shared assistant and it does not send `credentialId`. The default remains the transient assistant, which still sends `assistant.server.url`, because that is the path that works before the dashboard credential exists. The flag is absent locally, so the default path is unchanged.
- **Webhook token check.** A non-empty `x-callai-webhook-token` is checked as before. If that header is absent, the token may be read from call, message, or assistant metadata. Production still requires the HMAC signature first. No live Vapi webhook was sent.
- **Email.** Welcome and verification mail are attempted after the account and session already exist. SMTP or database failure does not undo signup. Verification links last 24 hours. Password reset remains the existing 30-minute hashed-token flow. Payment confirmation and cancellation or refund notices are attempted from the Razorpay webhook after the subscription write. The contact form posts to a server action, rate-limited by IP, and sends to `SUPPORT_INBOX` or `info@smartcall.in`. No message was sent.
- **Razorpay.** Failed and pending events do not activate. Refund events cancel the local subscription the same way cancellation does. Duplicate webhook ids are still stored for 30 days. An `authorized` payment no longer activates a plan. See the activation section below. Test Mode was not switched, and no payment was created.
- **Scheduler preparation.** `POST /api/campaigns/process` and `POST /api/followups/process` still require `x-cron-secret` for every business. A signed-in user can process only that user's business. Campaign dialing still goes through the call gate: consent, do-not-call, and calling hours. No scheduler was turned on and no call was placed.
- **User fields.** `emailVerifiedAt`, `emailVerificationTokenHash`, and `emailVerificationExpiresAt` were added to the Mongoose user shape. Existing documents are not rewritten until a later write. The database was not connected for this change.

### 3. Manual configuration pending

Do these in the provider dashboards. They were not done from this repository.

**Vapi**

1. Leave `VAPI_SAVED_ASSISTANT` empty until the steps below are visible in the dashboard. `true` refuses to dial. Set `confirmed` only after a person has checked the dashboard.
2. Create or select one saved assistant. Copy its UUID into `VAPI_ASSISTANT_ID`.
3. Set that assistant's server URL to `https://smartcall.in/api/webhooks/vapi` and the tool server URL to `https://smartcall.in/api/webhooks/vapi/tools`. Timeout 20 seconds.
4. Attach the organization HMAC credential to that assistant. Header `x-signature`, timestamp header `x-timestamp`, payload `{timestamp}.{raw body}`, SHA-256 hex, no prefix. Put the same secret in `VAPI_WEBHOOK_SECRET` (at least 16 characters). Do not store a credential id in the app.
5. Turn audio and video recording off on the assistant and the phone number.
6. Keep the transient assistant path until step 4 is confirmed. The inline URL is what carries the per-call token today. Removing it before the dashboard credential exists would make webhooks unverified.

**Hostinger email for info@smartcall.in**

The exact panel steps are in “Email delivery, 13 December 2026”. Copy SMTP and DNS values from Hostinger. Do not invent them. No message has been sent.

**Razorpay**

1. Stay in Test Mode. Do not generate or paste live keys.
2. Confirm the test plan ids match `RAZORPAY_STARTER_PLAN_ID` and `RAZORPAY_GROWTH_PLAN_ID`.
3. Set the test webhook URL to `https://smartcall.in/api/webhooks/razorpay` and subscribe to `subscription.activated`, `subscription.charged`, `subscription.updated`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `payment.failed`, `payment.refunded`, and `refund.processed`.
4. Put the test webhook secret in `RAZORPAY_WEBHOOK_SECRET`.

**Scheduler**

1. After `CRON_SECRET` is set on the host (at least 16 characters), an external scheduler may `POST` to `https://smartcall.in/api/campaigns/process` and `https://smartcall.in/api/followups/process` with header `x-cron-secret`.
2. Use a schedule of a few minutes. The application enforces Asia/Kolkata and 09:00–20:59 IST even if the scheduler fires outside those hours.
3. Do not start the scheduler until the Vapi webhook secret and dashboard URL are in place. A scheduler with no verified webhook would place calls that cannot be billed from a trusted callback.

**DNS and hosting**

1. `smartcall.in` was last observed on Hostinger parking nameservers, with apex and www answering `2.57.91.91`. Do not change DNS in this step.
2. When a host is chosen, point apex and www at that host and serve HTTPS for `https://smartcall.in`. Set `APP_URL` to that origin.
3. Put secrets in the host's environment store. Do not commit `.env` or `.env.production`.
4. Use a new production database name such as `smartcall_production`. Do not point production at `callai` until the owner decides what to do with the damaged database. Do not restore or recreate deleted users or subscriptions as part of hosting.

### 4. Legal and business approval pending

These placeholders are still in the product. They were not invented or filled.

- `[LEGAL_ENTITY_NAME]` on Privacy and Terms.
- `[REGISTERED_OFFICE_ADDRESS]` on Privacy and Refund. The site shows "Jaipur, India" as a public location. That line is not a registered office.
- `[PRIVACY_CONTACT_EMAIL]` and `[GRIEVANCE_OFFICER_NAME]` on Privacy. `info@smartcall.in` is the public inbox. It is not a confirmed grievance officer.
- `[DELETION_PROCESS]` on Privacy. There is no self-serve account deletion.
- `[GOVERNING_LAW]` and `[DISPUTE_FORUM]` on Terms.
- `[CANCELLATION_EFFECTIVE_DATE]`, `[REFUND_ELIGIBILITY]`, `[DUPLICATE_PAYMENT_REVIEW]`, `[REFUND_PROCESSING_TIME]`, and `[BILLING_CONTACT]` on the refund page.
- Signup links to the draft Privacy, Terms, and Refund pages and states that creating an account does not record a separate legal acceptance. A counsel-approved acceptance checkbox is still missing.
- Checkout links to the draft refund page. It does not state a refund promise. There is no in-app cancel button for an active subscription.
- The pages are labeled drafts. They are not approved for launch.

### 5. Remaining blockers

1. The damaged `callai` database is unresolved. Do not host on it, restore it, or recreate deleted users and subscriptions.
2. `VAPI_WEBHOOK_SECRET`, `VAPI_SAVED_ASSISTANT`, `VAPI_ASSISTANT_ID`, and `CRON_SECRET` are absent locally. The dashboard HMAC credential is not confirmed.
3. DNS is still parked. No host is selected. No scheduler is running.
4. Hostinger SMTP values and SPF, DKIM, and DMARC were not copied from the Hostinger panel. SMTP host is set in the local env file; that is not proof of a working `info@smartcall.in` mailbox.
5. Razorpay is test mode. Live Mode must stay off until the owner chooses it. An `authorized` payment no longer activates a subscription. A captured test webhook from the Razorpay dashboard has not been sent.
6. Legal placeholders above are unapproved.
7. `npm audit` findings from 12 December (mongoose, mongodb, zod) were not upgraded in this pass.
8. Integration tests were not run.

### Environment checklist

| Name | Production requirement |
|---|---|
| `MONGODB_URI` | Path must be `smartcall_production`. Not `callai`, and not a test, build, or unused name. |
| `TEST_MONGODB_URI` | Isolated tests only. Never `callai`. Absent today. |
| `AUTH_SECRET` | 32+ characters. |
| `APP_URL` | `https://smartcall.in` after DNS. |
| `CRON_SECRET` | 16+ characters. Absent today. |
| `VAPI_API_KEY`, `VAPI_ORG_ID`, `VAPI_PHONE_NUMBER_ID` | From the Vapi dashboard. |
| `VAPI_WEBHOOK_SECRET` | Same value as the dashboard HMAC credential. 16+ characters. Absent today. |
| `VAPI_SAVED_ASSISTANT` | Empty until the dashboard URL and credential are confirmed, then `confirmed`. |
| `VAPI_ASSISTANT_ID` | UUID. Required only for `confirmed`. |
| `VAPI_SERVER_URL` | Optional override. Default is `APP_URL`. |
| `CALL_RECORDING_ENABLED` | `false`. |
| `RAZORPAY_KEY_ID` | Test key until the owner enables Live Mode. |
| `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Matching mode. |
| `RAZORPAY_STARTER_PLAN_ID`, `RAZORPAY_GROWTH_PLAN_ID` | Plan ids for that mode. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `EMAIL_FROM` | From the Hostinger mailbox panel. |
| `SUPPORT_INBOX` | `info@smartcall.in`. |
| `NEXT_PUBLIC_APP_URL` | Leave unset. |

### Deployment and rollback

Deployment is not part of this pass. When the blockers above are closed: build on the host, set the environment there, run `next start`, then attach DNS. Keep the previous build. To roll back, start the previous build with the same environment. Do not restore the database, do not change Razorpay Live Mode, and do not place a call as part of rollback.

### Monitoring

`GET /api/monitoring` reports application up and database up or down. It does not return the connection string. It is not an alerting product. The host still needs an external check on that URL, plus alerts for webhook 401s, failed campaign runs, and SMTP failures. Logs use the security logger. Token, secret, and email field names are redacted. Do not log raw webhook bodies.

### Next actions before hosting

1. Decide the production database. Do not use `callai` until the owner finishes the recovery decision. Do not restore users or subscriptions.
2. In Vapi, set the saved assistant server URL, tool URL, HMAC credential, and recording off. Then set `VAPI_WEBHOOK_SECRET`, `VAPI_ASSISTANT_ID`, and `VAPI_SAVED_ASSISTANT=confirmed`.
3. In Hostinger, create `info@smartcall.in`, copy SMTP settings into the host environment, and publish the SPF, DKIM, and DMARC values Hostinger shows.
4. In Razorpay Test Mode, confirm plan ids and the webhook URL. Leave Live Mode off.
5. Choose a host, set every variable in the checklist, and add the external scheduler only after the webhook secret works.
6. Have the owner or counsel replace every bracketed placeholder and approve the draft Privacy, Terms, and Refund pages.
7. Run one signed Vapi test webhook, one Razorpay test webhook, and one SMTP test. Do not place a customer call or take a live payment as that test.
8. Only then attach DNS and start the host.

## Stage 5 — Production infrastructure readiness (smartcall.in), 13 December 2026

This pass did not deploy, change DNS, open Atlas, create a cluster, restore data, place a call, or switch Razorpay to Live Mode. `MONGODB_URI` was not printed. Integration tests were not run: `TEST_MONGODB_URI` is unset and nothing was listening on `127.0.0.1:27991`.

**Decision for this stage: infrastructure is not ready to launch.** Code for several gates exists. The domain, scheduler, webhook secret, cron secret, and database backups are still manual work.

### Completed checks

| Check | Result |
|---|---|
| ESLint `npx eslint . --max-warnings 0` | Exit 0. 0 errors, 0 warnings. |
| `npm test` | 122 passed, 0 failed. This script does not open MongoDB. It covers the Vapi HMAC, per-call token, repeated webhook duration, `CRON_SECRET`, health report, Asia/Kolkata calling hours, and the production database-name refusal. |
| `npx tsc --noEmit` with a 2 GB heap, after the build | Exit 0. An earlier run in the same minute exited 2 because `.next/types` held duplicate generated files while the build was writing them. Those files were not application errors. The second run, against the finished `.next/types`, was clean. |
| `npx next build` | Exit 0. Next.js 16.4.6 compiled, typechecked, and generated 72 pages. The process was given an unreachable `MONGODB_URI` whose database name was `smartcall_production`, plus placeholder secrets and `APP_URL=https://smartcall.in`. It did not use the `callai` database. The build was not deployed. |
| `.env` gitignore | `.env`, `.env.local`, `.env.production`, and `.env.staging` are ignored. `.env.example` is the only tracked env file. `.env.production` was not ignored before this pass. |
| Secret logging | A search of `console.*` found one warning that `OPENAI_API_KEY` is unset. It does not print the value. Webhook rejection logs record the route name and IP, not the secret or body. |

### Implemented in code, not verified on a live host

- **Production boot** (`instrumentation.ts`). In production, outside the build phase, startup refuses a short `AUTH_SECRET`, `VAPI_WEBHOOK_SECRET` (16+), `CRON_SECRET` (16+), Razorpay secrets, or a non-HTTPS `APP_URL`. The database path must be exactly `smartcall_production`. `callai` and test or build names are still refused. See the Option A section above. This was unit-tested. It was not observed on a running production server.
- **Vapi HMAC** (`lib/telephony/vapi-signature.ts`, `lib/telephony/webhook-guard.ts`). Production rejects a missing, malformed, stale, or mismatched `x-signature`. The signed text is `{x-timestamp}.{raw body}`, SHA-256, hex, no prefix. The secret is `VAPI_WEBHOOK_SECRET`. A repeated final duration does not add a second billed minute (`lib/telephony/sync.ts`). Outside production, a missing secret is allowed through (`not_configured`). That is intentional for local development and is not safe for the public site.
- **Per-call token.** `x-callai-webhook-token` is still required before a call row is updated. It is HMAC of `AUTH_SECRET` and `call-webhook:<callId>`.
- **Transient assistant URL** (`lib/telephony/vapi-outbound.ts`). When `VAPI_SERVER_URL` or `APP_URL` is set, `assistant.server.url` is `{base}/api/webhooks/vapi` with the per-call token. No `credentialId` is sent. Vapi does not attach an organization HMAC credential to a URL supplied on `POST /call`. The inline URL was left in place. Removing it, or adding a credential id, waits until the dashboard shows a saved URL.
- **Saved assistant mode.** `VAPI_SAVED_ASSISTANT=true` refuses to dial. The later completion section is the current behavior: `confirmed` can dial a saved assistant after the dashboard credential exists. The local flag is still absent, so calls stay on the transient assistant.
- **Cron gate** (`hasValidCronSecret`). A missing, blank, or wrong `x-cron-secret` does not process every business. A signed-in user can still process that one business. There is no scheduler in the repo.
- **Timezone.** Business default is `Asia/Kolkata` (`lib/models/mongoose.ts`). Follow-ups and the India 09:00–21:00 window use that zone. Unit tests cover 15 June and 15 December 2026.
- **Health.** `GET /api/monitoring` returns `application: up` and `database: up|down`. The database half pings MongoDB with a 2 second timeout and does not return the URI or the driver error. It was not called against `callai`. A public unauthenticated ping is a small load on the database. It is not an uptime product.
- **Razorpay.** Checkout and webhook signature checks remain in code. The local key id prefix is **test mode**. Live Mode was not enabled. No payment was created.
- **Recording.** Outbound payloads set recording off. `CALL_RECORDING_ENABLED` is absent locally. The example file sets it to `false`.

### Failed or incomplete configuration

| Item | Evidence |
|---|---|
| smartcall.in DNS | Nameservers are `horizon.dns-parking.com` and `orbit.dns-parking.com`. The apex and `www` answer `2.57.91.91`. The domain is parked. It does not point at an application host. |
| HTTPS for the app | Not configured. No hosting project, `vercel.json`, or Dockerfile. |
| `APP_URL` | Set locally. Host class is a tunnel, not `smartcall.in`. |
| `VAPI_WEBHOOK_SECRET` | Absent. Production boot will refuse to start. |
| `CRON_SECRET` | Absent. Same refusal. No external cron is defined. |
| `VAPI_SERVER_URL` | Absent. Webhooks would use the tunnel `APP_URL` if a call were placed. |
| `TEST_MONGODB_URI` | Absent. Integration tests correctly refuse to fall back to `MONGODB_URI`. They were not run. |
| Database separation | Code refuses `callai` in production. The current local URI still targets the existing database. Staging and production databases were not created. Atlas network access and a least-privilege user were not inspected. |
| Backups and point-in-time recovery | Still **NOT VERIFIED**. Stage 1 recovery stays postponed. No snapshot was taken and no data was restored. |
| Razorpay Live Mode | Not configured, and not enabled in this pass. |
| Uptime alerts and rollback host | No monitoring vendor and no deploy target, so there is nothing to roll back. |

### Manual dashboard actions required

Do these only after a separate approval. None of them were done here.

1. Keep the domain registrar. Replace the parking nameservers only when a host exists. Point the apex and `www` at that host. Issue a certificate for both names. Then set `APP_URL` to `https://smartcall.in`.
2. Create `VAPI_WEBHOOK_SECRET` and `CRON_SECRET` outside git, each at least 16 random characters. Do not paste them into the dashboard notes in this repository.
3. In Vapi, create an HMAC credential: SHA-256, header `x-signature`, timestamp header `x-timestamp`, payload `{timestamp}.{raw body}`, hex, no prefix. Put that secret only in the host environment. Save Server URL `https://smartcall.in/api/webhooks/vapi` on the assistant, phone number, or organization, and select the credential. Save the appointment tools on `{origin}/api/webhooks/vapi/tools` with the same credential. Do not put the per-call token on the saved assistant. After that saved URL is confirmed, a later code change can stop sending `assistant.server.url`. Do not remove the inline URL before the dashboard check.
4. Add an external scheduler. Every minute, `POST https://smartcall.in/api/campaigns/process` and `POST https://smartcall.in/api/followups/process` with header `x-cron-secret`. Use HTTPS. Do not run that cron against the tunnel, and do not start a campaign as part of setup.
5. Atlas, when recovery is approved: a separate production database whose name is not `callai`, a database user that can read and write only that database, network access limited to the host, and backups with point-in-time recovery turned on. Do not point production at the damaged `callai` database. Do not restore over it.
6. Razorpay stays in Test Mode until billing go-live is approved. The test webhook URL will be `https://smartcall.in/api/webhooks/razorpay` only after DNS exists. Subscribe `subscription.activated`, `subscription.charged`, `subscription.cancelled`, `subscription.completed`, `subscription.halted`, `subscription.updated`, and `payment.failed`.
7. Confirm in the Vapi dashboard that the phone number and assistant have recording off. The API payload already sends recording off. A dashboard default can still record when the field is unset on a saved resource.

### Rollback and incident checklist

- There is no production deploy, so the current rollback is: do not point DNS at the app.
- Before the first real deploy, tag the build that passed `next build`, keep the previous host release, and switch DNS only after `/api/monitoring` returns `database: up` on the new host.
- If a bad release ships: return DNS or the host alias to the previous release. Do not restore MongoDB as a rollback. Database recovery stays a separate approved step.
- If webhooks fail: production already rejects a bad Vapi signature and a bad Razorpay signature. Check the host logs for `webhook.rejected`. Do not disable the check to “make calls work.”
- If the scheduler misfires: remove the cron job first. A wrong `CRON_SECRET` cannot run the all-business job. A correct secret can. Stopping the job stops new dials. Calls already at Vapi are not cancelled by that step.
- If the health route stays `database: down`: treat the app as unable to serve customers. Do not debug by printing `MONGODB_URI`.

### Exact next steps

1. Leave Stage 1 recovery postponed until Atlas backup status is read and an isolated restore is approved.
2. Choose a host. Do not deploy from this pass.
3. Generate `CRON_SECRET` and `VAPI_WEBHOOK_SECRET` in the host’s secret store.
4. After DNS is moved off the parking nameservers, set `APP_URL=https://smartcall.in` and repeat the placeholder production build against the host’s staging database name, still not `callai`.
5. Run `npm run test:integration` only after `TEST_MONGODB_URI` points at a local database that is not `callai`.
6. Do not claim production readiness. Legal pages, the damaged `callai` database, Live Mode Razorpay, and a saved Vapi credential are still open. The launch decision remains **NOT READY FOR PRODUCTION**.

## Verification on 13 December 2026

This pass checked the Stage 2 cleanup. It did not recover the database, deploy, place a call, or change the Vapi dashboard.

Commands and results:

- `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false` completed and exited 0. The earlier out-of-memory failure is gone. Strict mode was not turned off.
- ESLint on the files changed in this pass exited 0.
- `env -u MONGODB_URI npx tsx --test lib/billing/minutes.test.ts lib/billing/razorpay-subscription.test.ts lib/calling/gate.test.ts lib/telephony/vapi-start.test.ts lib/telephony/vapi-payload.test.ts lib/telephony/vapi-signature.test.ts` — 27 passed, 0 failed. These tests do not open MongoDB.
- `TEST_MONGODB_URI="mongodb://127.0.0.1:27991/callai_stage2_test" npx tsx --test tests/isolated/stage2-billing.test.ts` — 2 passed, 0 failed. The database name was `callai_stage2_test` on a local mongod at port 27991. The `callai` database was not used.
- `MONGODB_URI="mongodb://127.0.0.1:27991/callai_stage2_test" npx tsx --test lib/email/smtp-config.test.ts lib/security/phase1-remediation.test.ts lib/billing/checkout-race.test.ts` — 25 passed, 0 failed, against that same isolated database.
- `npm test` was not run. That script follows `MONGODB_URI` from the environment file and can write to `callai`.

Calling gate, from source:

- `startOutboundCallForBusiness` in `lib/calls/start-call.ts` calls `evaluateConsent`, `evaluateCallingHours`, and `evaluateRecording` before the provider request.
- Manual calls use that function from `app/api/calls/start/route.ts` and `startTestCallAction` in `lib/calls/actions.ts`.
- Campaign dialing calls `enqueueOutboundCall` from `lib/campaigns/queue.ts`. Follow-ups call `enqueueOutboundCall` from `lib/followups/process.ts`. The default start function is `startOutboundCallForBusiness`. Tests may pass a fake start function. The production queue and follow-up jobs do not.

Recording, from source and Vapi’s published API behavior. No live Vapi setting was read or changed:

- Every outbound payload sets `recordingEnabled: false`, `artifactPlan.recordingEnabled: false`, and `artifactPlan.videoRecordingEnabled: false`. A caller flag cannot turn recording on. Vapi starts recording when the call connects, before the first spoken message, and the API default is true, so omission is not safe.
- The Vapi phone number and assistant must also have recording turned off in the dashboard. An organization or phone-number default of true applies when the field is left unset. A compliance mode that forces recording on cannot be disabled by this payload.

Consent UI:

- The leads table and lead detail drawer show UNKNOWN, GRANTED, DENIED, or WITHDRAWN.
- An authorized user records a decision, a source, and a version. GRANTED is not the default, and the version is required for GRANTED.
- `setLeadConsent` rejects GRANTED when `doNotCall` is true. DENIED and WITHDRAWN set `doNotCall` and cancel outreach. The consent form was not submitted against the application database.

The 12 December launch score is not recalculated. Typecheck now succeeds, and the isolated tests above ran. A production build later completed during the Stage 3 check. The full `npm test` suite, database recovery, and the live Vapi dashboard recording switches are still open.

## Stage 3 legal pages — 13 December 2026

Draft pages now exist and do not require a login:

- `/privacy` — account, lead, call, transcript, recording, retention, providers, and privacy requests.
- `/terms` — the service, accounts, the Starter and Growth prices in `lib/billing/plans.ts`, consent, 09:00–20:59 IST, prohibited use, and suspension.
- `/refund` — cancellation, renewal, failed and duplicate payments, unused minutes, and the absence of an automatic refund.

The home footer, the contact footer, and the support footer link to all three. Each page says it is a draft and has not been legally approved. Bracketed fields are not filled in: legal entity, registered office, privacy contact, grievance officer, deletion process, cancellation effective date, refund eligibility, duplicate-payment review, refund processing time, billing contact, governing law, and dispute forum. The pages do not promise a refund. `support@callai.com` is mentioned only because the Support and Contact pages already show it.

Checks on 13 December 2026:

- `npx eslint` on the new legal pages and `component/Footer.jsx` exited 0.
- `npx tsc --noEmit` with a 2 GB heap exited 0.
- `npx next build` completed. `/privacy`, `/terms`, and `/refund` are static routes. `MONGODB_URI` for that command pointed at an unused local address, not the `callai` database. The build still loaded `.env` for other variables.

## Stage 4 technical quality — 13 December 2026

Commands and results:

- `npx eslint .` exited 0. The first run had 10 errors and 3 warnings. The errors were unescaped apostrophes, JSX inside `try/catch` on the dashboard, and `useLeadCapacity` being treated as a React hook. That helper is now `withLeadCapacity`. The warnings were an unused import, an unused test import, and an unused Mongoose `__v` field. No ESLint rule was turned off.
- `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false` exited 0. `strict` stayed on. No `@ts-ignore`, `any`, or new `skipLibCheck` was added.
- `npm test` — 98 passed, 0 failed. It does not open MongoDB. It covers passwords, session tokens, request validation, consent and calling hours, Vapi payload and signature checks, minute rounding, repeated webhook duration, Razorpay subscription parameters, campaign retry rules, and the test-database guard.
- `env -u TEST_MONGODB_URI npx tsx --test lib/voice-test/voice-records.integration.test.ts` — 0 passed, 1 failed, exit 1. The failure is the guard: `TEST_MONGODB_URI is unset`. It was thrown before a MongoDB connection.
- `npm run test:integration` was not executed. It needs `TEST_MONGODB_URI` pointed at a database whose name is not `callai`. The HTTP files under `tests/security/` also need a running app.
- `npx next build` completed and exited 0. `MONGODB_URI` for that command was an unreachable address whose database name was `callai_build_unused`. The build loaded `.env` for other names. No secret value was printed.

`connectMongoDB` calls the isolated-database guard whenever Node's test runner is active. A missing `TEST_MONGODB_URI`, or a database named `callai` in any letter case, throws before `mongoose.connect`.

`.github/workflows/ci.yml` runs ESLint, TypeScript, `npm test`, and `npm run build`. It does not run `npm run test:integration`. GitHub has not been observed running this workflow.

Reliability notes from that pass were updated by Stage 5: a missing Vapi webhook secret is now rejected in production, and `CALL_RECORDING_ENABLED` defaults to false. `next.config.ts` still allows one ngrok development origin. Database recovery is still postponed. That pass did not connect to the `callai` database.

## Stage 5 production infrastructure — 13 December 2026

No deployment, DNS change, Razorpay Live Mode change, live call, or production database connection was made. The launch score stays **about 31% (7.5 / 24)** because hosting, the domain, Atlas, the scheduler, and the live dashboards were not verified in operation.

### Already in the repository

- Next.js 16 server application. Production is `next build` then `next start`. There is no Dockerfile or host config. `proxy.ts` is the request gate. `instrumentation.ts` runs boot checks and does not print values.
- Session cookie `callai_session` is HTTP-only, `SameSite=Lax`, and `Secure` in production. It has no `Domain` attribute.
- Cookie writes are rejected when `Origin` is not the request host, `x-forwarded-host`, or `APP_URL`. Webhooks skip that check and use their own signatures.
- Vapi calls carry a per-call HMAC in `x-callai-webhook-token`. A bad token returns 401 before the call payload is applied. The first billed duration is kept when a webhook is repeated.
- Razorpay webhooks require `RAZORPAY_WEBHOOK_SECRET`. A bad signature is rejected. The event id is stored once. A failed payment does not activate a plan.
- `POST /api/campaigns/process` and `POST /api/followups/process` accept `x-cron-secret` for every business, or a signed-in user for that business only. A missing secret does not open the all-business path. Dialing still uses `startOutboundCallForBusiness`, which checks consent, do-not-call, and 09:00 through 20:59 IST. A new business also stores a window that ends at 20:00, which can only be shorter.
- `GET /api/monitoring` now separates application health from database health. See Stage 5.1. Logs are console JSON. Keys that look like passwords, tokens, secrets, phones, emails, or transcripts are redacted. There is no external error tracker or pager.

### Local environment presence, values not printed

| Name | Result |
|---|---|
| `MONGODB_URI` | Set. Database name `callai`. |
| `AUTH_SECRET` | Set, at least 32 characters. |
| `APP_URL` | Set, HTTPS. Host was not printed. The 12 December audit called it a tunnel, not smartcall.in. |
| `VAPI_API_KEY`, `VAPI_ORG_ID`, `VAPI_PHONE_NUMBER_ID` | Set. |
| `VAPI_WEBHOOK_SECRET`, `VAPI_SERVER_URL` | Absent. |
| `CRON_SECRET` | Absent. |
| `RAZORPAY_KEY_ID` | Set, test-mode prefix. Not live. |
| `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, both plan ids | Set. |
| `CALL_RECORDING_ENABLED` | Absent. The code default is now false. |
| `NEXT_PUBLIC_APP_URL` | Set in the local file and not read by application source. |
| `TEST_MONGODB_URI`, `OPENAI_API_KEY` | Absent. |

`.gitignore` ignores `.env`, `.env.local`, `.env.production.local`, and `.env.development.local`. `.env.example` contains placeholders only.

### Changes in this pass

- Production boot now also requires `VAPI_WEBHOOK_SECRET` (16+ characters), `CRON_SECRET` (16+), `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_KEY_SECRET`, and an `https://` `APP_URL`. The database-name rule from this pass was replaced in Stage 5.1. The production build phase skips these checks. `next start` in production does not.
- An empty Vapi webhook secret is rejected in production before a call or billing update. Outside production it stays optional. The per-call token still applies.
- `CALL_RECORDING_ENABLED` defaults to false. New business documents also default `recordingEnabled` to false. Existing database rows were not rewritten. The outbound payload still forces recording off.
- MongoDB connect uses a 10 second server selection timeout and a pool of 10. Atlas network access was not tested.

### Not activated

- No host is configured. Use a long-running Node process behind HTTPS. One campaign pass can place several calls, so a short serverless limit is a poor fit. An external scheduler should POST the two process routes about once a minute with `x-cron-secret`. Do not turn that on until the secret exists. The queue claims a lead before dialing. Overlapping schedulers were not load-tested.
- smartcall.in DNS was not verified. A resolver lookup timed out, so records are **NOT VERIFIED**. Later: point the apex and `www` at the host, issue a certificate for both, and set `APP_URL=https://smartcall.in`. The webhook URLs are then `https://smartcall.in/api/webhooks/vapi` and `https://smartcall.in/api/webhooks/razorpay`.
- The host must overwrite `x-forwarded-for`. The app uses the first value for rate limits.
- Atlas backups, point-in-time recovery, and a restore drill were not performed. Stage 1 recovery stays postponed. A drill must use a new database name, never `callai`.

### Manual checks still required

- Vapi: the live dashboard was not opened. The published default does not match this code. See Stage 5.1 before changing the credential. Keep recording off on the phone number and assistant.
- Razorpay stays in test mode until a separate approval. Live keys, live plan ids, and a live webhook are not configured. The event list is in `.env.example`.
- Create `CRON_SECRET` and `VAPI_WEBHOOK_SECRET` outside git before the first production start. They are absent locally, so production boot would refuse to start.
- `NEXT_PUBLIC_APP_URL` is unused. Do not rely on it.

### Commands

- Environment presence script: names and SET or ABSENT only. Results are the table above.
- ESLint on the files changed in this pass: exit 0.
- `npm test`: 99 passed, 0 failed.
- `npx tsc --noEmit` with a 2 GB heap: exit 0.
- `npx next build`: exit 0. `MONGODB_URI` for that command used database name `callai_build_unused` on an unreachable address.
- `npm run test:integration` was not run.

---

## Stage 5.1 production safety — 13 December 2026

No deployment, DNS change, Razorpay Live Mode change, live call, production database connection, or external scheduler was made. The launch score stays **about 31% (7.5 / 24)**.

### Production database name

`register()` in `instrumentation.ts` parses the database name and refuses the start. It does not open a connection. The build phase (`NEXT_PHASE=phase-production-build`) still skips the check.

Refused, case-insensitive, as a whole name: `callai`, `callai_test`, `callai_build_unused`, `callai_stage2_test`, `callai_ci_unused`. Also refused when an underscore segment is exactly `test`, `tests`, `testing`, `build`, or `unused`.

Allowed when those letters sit inside another word: `latest`, `contest`, `attest`, `smartest`, `my_latest`, `smartcall`, `smartcall_production`, `callai_production`.

A local call of `register()` with `mongodb://127.0.0.1:9/...` refused `callai`, `callai_test`, and `callai_build_unused`, allowed `smartcall_production` and `latest`, and skipped `callai` during the build phase. No driver connection was made by that check.

### Vapi signature contract in this code

Superseded by Stage 5.2. The header is now `x-signature` over `{x-timestamp}.{raw body}`.

### Monitoring

`GET /api/monitoring` returns `application` and `database` separately. `application` is `up` when the process answers. `database` is `up` only after `ping`. The wait is 2 seconds. HTTP 200 when the ping succeeds, HTTP 503 when it does not. The body and the log line contain those two words and `checkedAt`. They do not contain the connection string or the ping error. The route was not called against the local `callai` database. Unit tests used a fake ping.

### Scheduler

Both `POST /api/campaigns/process` and `POST /api/followups/process` call `hasValidCronSecret` before the all-business job. A missing, blank, or wrong `CRON_SECRET` / `x-cron-secret` returns false and does not process every business. A request with no session then reaches `requireApiBusiness`, which returns 401 before either job. A signed-in user can still process that user's own business. No external scheduler was turned on. The routes were not called over HTTP in this pass.

### Commands on 13 December 2026

- ESLint on the files changed in this pass: exit 0.
- `npm test`: 108 passed, 0 failed. Includes the new database-name, health, and `CRON_SECRET` tests, and the existing missing and invalid Vapi signature tests.
- `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false`: exit 0.
- `npx next build` with `MONGODB_URI=mongodb://127.0.0.1:9/callai_build_unused`: exit 0.
- `npm run test:integration` was not run. `TEST_MONGODB_URI` is absent.
- `register()` name check: refused `callai`, `callai_test`, and `callai_build_unused`; allowed `smartcall_production` and `latest`; build phase skipped `callai`.

### Still manual

- Create a production database whose name is not on the refusal list. Do not point production at `callai`.
- Create `CRON_SECRET` and `VAPI_WEBHOOK_SECRET` outside git. Both are absent locally, so production boot still refuses to start.
- Configure the Vapi HMAC credential as described in Stage 5.2. The dashboard was not opened.
- DNS, Atlas backups, hosting, and Razorpay Live Mode remain unverified and unchanged.

---

## Stage 5.2 Vapi webhook compatibility — 13 December 2026

No deployment, dashboard change, live call, Razorpay Live Mode change, or connection to the `callai` database was made. The launch score stays **about 31% (7.5 / 24)** because the live Vapi credential was not confirmed.

### Documentation checked

Fetched on 13 December 2026:

- https://docs.vapi.ai/server-url/end-of-call-report (Verify requests, signing options, example code, duplicate handling)
- https://docs.vapi.ai/server-url/server-authentication (HMAC credential fields, and when a credential is not attached)
- https://docs.vapi.ai/api-reference/assistants/create (HMAC authentication plan defaults)

### Contract implemented

These are the documented defaults, with algorithm `sha256` as in the official example. The API marks `algorithm` as required and does not fill it in for you.

- Header: `x-signature`
- Timestamp header: `x-timestamp`, Unix milliseconds, used exactly as received
- Algorithm: HMAC-SHA256
- Secret: `VAPI_WEBHOOK_SECRET`, used as written (`secretIsBase64` off)
- Signed text: `{timestamp}.{raw body}` before `JSON.parse`
- Encoding: hex, no `sha256=` prefix
- Compare: `timingSafeEqual`
- Freshness: reject a timestamp more than five minutes from the server clock, in either direction. Vapi requires a short window and does not publish the length. Retries reuse the original timestamp. Five minutes is longer than the documented default of one delivery and a 20 second timeout.
- Production: missing secret, missing header, malformed value, mismatched HMAC, or a stale timestamp returns 401 `{ "error": "Unauthorized" }` before `applyVerifiedVapiWebhook`. That function is what updates calls, minutes, and the ledger.
- A second accepted delivery of the same call keeps the first final duration (`decideStoredDuration`). Vapi says to answer 200 and skip work already saved. The signature window does not reject that retry, because the retry reuses the timestamp.

The live dashboard was not opened. This is not a live compatibility test. The credential must select SHA256 and leave the other HMAC settings on the defaults above.

Official docs also say an organization credential is not attached when the server URL is supplied on the API call, for organizations created on or after 23 September 2026. This app sends the server URL on the outbound request. Until that URL is saved on the assistant, phone number, or organization with `credentialId`, production webhooks can arrive unsigned and will be rejected.

### Commands

- ESLint: exit 0.
- `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false`: exit 0.
- `npm test`: 116 passed, 0 failed. The Vapi file covers a valid signature, a missing signature, an invalid signature, a modified body, a timestamp that was not signed, a stale timestamp, a repeated webhook that keeps the first billed duration, and a rejected request that leaves stored seconds unchanged. The webhook route returned 401 `{ "error": "Unauthorized" }` for a missing signature and did not apply the payload. Rejection logs contained the route name and a null IP, not the test secret or the body.
- `npx next build` with `MONGODB_URI=mongodb://127.0.0.1:9/callai_build_unused`: exit 0.
- `npm run test:integration` was not run. `TEST_MONGODB_URI` is absent.

### Remaining blockers

- `VAPI_WEBHOOK_SECRET` is absent locally. Production boot still refuses to start until it exists outside git.
- Create the HMAC credential in the Vapi dashboard with algorithm SHA256 and the defaults above, then attach it with `credentialId` on the saved assistant, phone number, or organization server URL. This was not done.
- Outbound calls still send the server URL on the API request. Stage 5.3 records the exact payload. For organizations created on or after 23 September 2026, Vapi does not attach the organization credential on that path. Unsigned production webhooks will be rejected.
- `CRON_SECRET` is absent. DNS, Atlas, hosting, and Razorpay Live Mode remain unverified and unchanged.

---

## Stage 5.3 Vapi credential attachment and retry window — 13 December 2026

No deployment, live call, dashboard access, or production setting change was made. The launch score stays **about 31% (7.5 / 24)**.

### Outbound server URL

`POST https://api.vapi.ai/call` is built only in `lib/telephony/providers/vapi.ts`. The body is a transient `assistant` plus `phoneNumberId` and `customer`. It does not send `assistantId`, `assistantOverrides`, a call-level `server` object, or a phone-number `server` object.

When `VAPI_SERVER_URL` or `APP_URL` is set, `assistant.server.url` is `{base}/api/webhooks/vapi`, with `timeoutSeconds: 20` and the per-call `x-callai-webhook-token` header. No `backoffPlan` and no `credentialId`. Appointment tools on that same assistant set their own inline `server.url` to `{base}/api/webhooks/vapi/tools`, also without `credentialId`. When neither base URL is set, the assistant has no `server` field.

Vapi's server-URL priority (setting-server-urls, read 13 December 2026) is function tool, then assistant, then phone number, then organization. The inline assistant URL therefore wins over a saved phone-number or organization URL. Server-authentication says an organization credential is not attached when the server URL comes from a transient assistant on `POST /call`. This payload is that case. Removing the inline URL would drop the per-call token and would stop webhooks unless a saved URL already exists. The dashboard was not opened, so the inline URL was left in place. No credential id was invented.

### Timestamp window

End-of-call report and server events (read 13 December 2026): the default is one attempt. `maxRetries` counts the first attempt, and 0 or 1 means no retry. Retries reuse the original timestamp. The window must be longer than the total retry delay.

This payload sets a 20 second timeout and no `backoffPlan`, so the retry delay is 0. Five minutes is longer than 20 seconds and leaves room for clock skew. The API maximum (10 attempts, exponential, 10 second base delay) can add about 85 minutes of delay. That plan is not in this payload, so the window was not raised. Signature checks, the five-minute replay limit, and one stored duration per call stay as they are.

### Commands

- ESLint: exit 0.
- The first `tsc` in this pass failed on duplicate generated files in `.next/types` (`routes.d 2.ts` and the matching ` 3` copies). Those copies were removed. They are not application source. `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false` then exited 0.
- `npm test`: 119 passed, 0 failed. New cases cover the inline webhook URL, the absence of `credentialId`, `assistantId`, and `assistantOverrides`, no server URL when no public base is set, a valid signature, a stale timestamp, a retry that reuses the original timestamp inside five minutes, and a repeated webhook that does not add a second billed duration.
- `npx next build` with `MONGODB_URI=mongodb://127.0.0.1:9/callai_build_unused`: exit 0.
- `npm run test:integration` was not run. `TEST_MONGODB_URI` is absent.

### Still manual

- Save `https://smartcall.in/api/webhooks/vapi` and an HMAC credential on a saved assistant, phone number, or organization. Algorithm SHA256, header `x-signature`, timestamp header `x-timestamp`, payload `{timestamp}.{body}`, hex, no prefix. This was not done.
- After that saved URL exists, stop sending `assistant.server.url` on the outbound call, or Vapi will keep using the inline URL and withhold the organization credential. That code change waits on the dashboard, because removing the URL now can stop webhooks and the per-call token.
- `VAPI_WEBHOOK_SECRET` and `CRON_SECRET` are absent. DNS, Atlas, hosting, and Razorpay Live Mode are unchanged.

---

## Stage 5.4 saved assistant migration — 13 December 2026

No deployment, live call, dashboard access, or database change was made. The launch score stays **about 31% (7.5 / 24)**. Outbound calls still use the transient assistant.

### Current architecture

`startOutboundCall` in `lib/telephony/providers/vapi.ts` is the only `POST /call`. There is no assistant create or update client. The body is a full transient `assistant`, `phoneNumberId`, and `customer`.

Dependencies on that transient assistant:

- `assistant.server.url` is `{VAPI_SERVER_URL or APP_URL}/api/webhooks/vapi`, with the per-call `x-callai-webhook-token`.
- Appointment tools are inline on the same assistant. Their URL is `{base}/api/webhooks/vapi/tools`, with `x-callai-call-token`.
- Prompt, voice, recording flags, and `metadata.callaiCallId` are built per call.
- `applyVerifiedVapiWebhook` loads the call from `metadata.callaiCallId`, then requires `isValidCallWebhookToken` before any call or billing update. The token is HMAC-SHA256 of `AUTH_SECRET` and `call-webhook:<callId>`. It is recomputed. It is not stored on an assistant. A token for one call fails on another call. A repeated final duration does not add a second billed minute.

### Why the switch is blocked

Official server-authentication text, read 13 December 2026: the organization credential is attached only when the server URL comes from a saved assistant, phone number, tool, or organization Server Configuration. A transient assistant, or `assistantOverrides` that supply the server URL, are sent without that credential.

This app must change the prompt per business. That needs `assistantOverrides` or a transient assistant. The same page does not say whether overrides that omit `server` still keep the saved credential. That was not tested on the live API.

The per-call token cannot be a header on the shared assistant. Putting `server.headers` on the call request is the documented way to send a header, and that is the inline-server path, which withholds the organization credential. No credential id was added.

### Prepared behavior

`VAPI_SAVED_ASSISTANT` defaults off. Unset, the transient payload is unchanged.

When it is `true`, `startOutboundCall` does not call Vapi:

- Missing or non-UUID `VAPI_ASSISTANT_ID`: configuration error `missing_assistant_id`.
- `VAPI_WEBHOOK_SECRET` shorter than 16 characters: `missing_webhook_secret`. The secret is the HMAC key. The credential id stays in the dashboard.
- Both present: `saved_assistant_unverified`. The call is still not placed.

`savedAssistantCallPreview` is the request shape for a later switch. It sends `assistantId` and `assistantOverrides.metadata.callaiCallId` only. It does not send `server`, `credentialId`, the webhook URL, or the token. The live provider does not send this preview.

Development and production use the same gate. The flag is off in both until the dashboard is verified.

### Manual dashboard steps, not done

Create one saved assistant per environment, not one shared across staging and production.

1. Create an HMAC credential. Algorithm SHA256. Signature header `x-signature`. Timestamp header `x-timestamp`. Payload `{timestamp}.{body}`. Encoding hex. No prefix. Secret equals that environment's `VAPI_WEBHOOK_SECRET`. Do not copy the secret into git.
2. On the saved assistant, set Server URL to `https://smartcall.in/api/webhooks/vapi` for production, or the staging HTTPS origin for staging. Select that credential. Do not put `x-callai-webhook-token` on the assistant.
3. Save function tools `getAvailableSlots` and `createAppointment` with Server URL `{origin}/api/webhooks/vapi/tools` and the same credential. Do not put a per-call token on the tool.
4. Record the assistant UUID as `VAPI_ASSISTANT_ID` for that environment only.
5. After a live check shows the credential is attached and a per-call token can still be checked, remove `assistant.server.url` from the outbound request. Until then leave `VAPI_SAVED_ASSISTANT` unset.

### Commands

- ESLint on the telephony files changed in this pass: exit 0.
- `NODE_OPTIONS='--max-old-space-size=2048' npx tsc --noEmit --pretty false --incremental false`: exit 0.
- `npm test`: 122 passed, 0 failed. New cases cover the saved-assistant preview, a missing assistant id, a missing webhook secret, the unverified stop before `fetch`, a token reused on another call, and one billed duration for a repeated webhook.
- `npx next build` with `MONGODB_URI=mongodb://127.0.0.1:9/callai_build_unused`: exit 0.
- `npm run test:integration` was not run. `TEST_MONGODB_URI` is absent.

---

## A. Executive Summary

CallAI is a real Next.js application with working code for accounts, a single-owner workspace, leads, agents, knowledge text, campaigns, appointments, Vapi outbound call requests, and Razorpay test-mode checkout. It is not a clickable mock of the product.

It is not safe to launch publicly, and it is not safe to take paying customers.

**Launch-readiness score: about 31% (7.5 / 24).** The 12 December count was 6.5 / 24. Draft legal pages moved that gate to 0.5. Stage 4 moved the CI gate to 0.5. Stage 5 did not raise the score: hosting, DNS, Atlas backups, the scheduler, and the live Vapi and Razorpay dashboards were not verified.

| Gate | Score |
|---|---|
| Legal pages (privacy, terms, refund) | 0.5 |
| Public marketing site | 0.5 |
| Registration, login, logout, password reset | 0.5 |
| Session and cookie security | 0.5 |
| Tenant scoping in API code | 0.5 |
| Database integrity after the user/subscription loss | 0 |
| Backups and a tested restore | 0 |
| Outbound call request path | 0.5 |
| Minute accounting from real call duration | 0 |
| Consent, TRAI hours, and do-not-call on every dial path | 0.5 |
| Hindi / Hinglish speech configuration | 0.5 |
| Unattended campaign and follow-up scheduler | 0 |
| Razorpay checkout and webhook code | 0.5 |
| Razorpay live mode | 0 |
| Production email beyond password reset | 0.5 |
| Dependency-aware health and error monitoring | 0 |
| CI, a successful typecheck, and a production build | 0.5 |
| Automated tests run on an isolated database | 0 |
| Stable production domain | 0 |
| Account and customer erasure | 0 |
| Security headers in `next.config.ts` | 1 |
| Call and Razorpay webhook authentication in code | 0.5 |
| Knowledge base | 0.5 |
| Invoices, receipts, and refunds | 0 |

**Can the website safely launch today?** No.

The public legal routes are drafts, not an approved contract. The local Razorpay key id uses a test-mode prefix, not a live-mode prefix. `APP_URL` is an HTTPS tunnel, not a stable production domain. `CRON_SECRET` is absent, and nothing in the repository schedules campaigns. The `callai` database has already lost user and subscription documents. That incident is unresolved because this audit did not connect to the database.

### Five biggest blockers

1. **Database incident.** Users and subscriptions were lost from the database named `callai`. Other collections may still hold businesses, agents, leads, and calls. There is no backup or restore procedure in the repository. Launching on this database would attach a public product to an unverified, inconsistent dataset.
2. **Legal pages are drafts.** `/privacy`, `/terms`, and `/refund` exist and the footers link to them. They are not legally approved, and the bracketed business details are still empty. A commercial site should not treat these drafts as the published contract.
3. **Calling minutes are not taken from the Vapi webhook.** `applyVapiWebhookPayload` never sets `durationSeconds`. Plan minutes stay at 0 until someone manually refreshes the call. Customers can exceed the minute cap, and usage totals will be wrong.
4. **Commercial-calling controls are not on the dial path.** Manual calls and campaigns do not enforce consent status or the 09:00–21:00 IST window. Recording disclosure text exists in config and is not spoken. Opt-out helpers in `lib/privacy/opt-out.ts` are not called by any route.
5. **Production billing, scheduling, and hosting are not configured.** Local Razorpay keys are test-mode. There is no live-mode separation in code. There is no cron secret, no scheduler, no production domain, no error monitor, and no health check that looks at MongoDB or the providers.

### Five biggest risks

1. **The test suite writes to whatever `MONGODB_URI` points at.** Most `*.test.ts` files create and delete users, businesses, and related rows through the same Mongo client as the app. Running `npm test` against the current environment can modify the database that already lost data. This audit did not run those tests and does not claim they caused the incident.
2. **Local billing state can diverge from Razorpay.** On 12 December an `authorized` payment could activate a subscription, and checkout verification set the period to one month from the server clock. Both of those code paths were changed on 13 December: only a captured payment activates, and the period is Razorpay `current_start` / `current_end` or the subscription stays pending. This has not been compared with a live Razorpay subscription.
3. **Direct MongoDB deletes bypass referential integrity.** Cascades exist only inside `lib/mongo-prisma.ts`. Deleting the `users` or `subscriptions` collection in Atlas does not delete or repair businesses. Orphan `ownerId` values will fail login and leave the remaining records unreachable through the app.
4. **Knowledge text and lead notes are trusted prompt content.** The model is instructed not to invent fees or courses. That instruction is not a hard filter. A knowledge row or lead note can override behavior. There is no retrieval boundary beyond “all active knowledge for this business.”
5. **Rate limits and the health check will not hold a public deployment.** The client IP is the first `x-forwarded-for` value. If the host does not overwrite that header, limits can be rotated. `GET /api/monitoring` always returns `healthy` and does not check the database. `npx tsc --noEmit` ran out of memory at the default heap and again at 8 GB, so a clean typecheck is not evidenced.

---

## B. Feature Completion Matrix

Status means the behavior in code, not the presence of a button.

| Feature | Status | Evidence/File | Missing Work | Priority |
|---|---|---|---|---|
| Next.js app shell | PARTIAL | `package.json` (`next` 16.4.6, `react` 19.2.8), `next.config.ts`, `proxy.ts` | Production build not run. Typecheck aborts with out-of-memory. | P1 |
| Runtime database | PARTIAL | `lib/db.ts`, `lib/mongodb.ts`, `lib/mongo-prisma.ts`, `lib/models/mongoose.ts` | Prisma schema is SQLite and is not the runtime. Live indexes and data integrity are NOT VERIFIED. Incident is unresolved. | P0 |
| Public home | PARTIAL | `app/(public)/page.tsx`, `component/HeroSection.tsx`, `component/FeaturesSection.tsx`, `component/PricingSection.tsx` | Marketing pricing does not show ₹2,999 / ₹6,999. Preview numbers in `component/DashboardPreview.tsx` are sample data. Responsive layout NOT VERIFIED. | P2 |
| Features page | NOT IMPLEMENTED | Features are `#features` on the home page, not `/features` | No standalone route. | P3 |
| How it works | PARTIAL | `app/(public)/howItWork/page.tsx` and home `#how-it-works` | Static sample names. URL is `/howItWork`, not `/how-it-works`. | P3 |
| Pricing page | PARTIAL | Home `#pricing` vs `lib/billing/plans.ts` | Marketing copy says pricing is not final. Checkout uses ₹2,999 and ₹6,999. | P1 |
| Contact | PARTIAL | `app/contact/page.tsx` | Form is `mailto:support@callai.com`. It does not hit an API. Footer links to the draft legal pages. | P1 |
| Support | PARTIAL | `app/support/page.tsx` | Static FAQ and mailto. No ticket system. Footer links to the draft legal pages. | P2 |
| Privacy policy | DRAFT | `app/privacy/page.tsx` | Public draft. Not legally approved. Placeholders remain. | P0 |
| Terms | DRAFT | `app/terms/page.tsx` | Public draft. Not legally approved. Placeholders remain. | P0 |
| Refund / cancellation policy | DRAFT | `app/refund/page.tsx` | Public draft. Does not promise a refund. No customer cancel button. | P0 |
| Registration | PARTIAL | `lib/auth/service.ts` `registerAccount`, `app/api/auth/register/route.ts` | No email verification. Duplicate email returns 409 and confirms the address exists. Logs the user in immediately. | P1 |
| Login | PARTIAL | `loginWithPassword` | Generic failure text. No email verification gate. | P2 |
| Logout and session invalidation | COMPLETE | `logoutCurrentUser` increments `sessionVersion` | Proxy checks the JWT only, not `sessionVersion`, until the page loads the workspace. | P2 |
| Forgot / reset password | PARTIAL | `lib/auth/password-reset.ts` | Works only when SMTP and `APP_URL` are set. Token is in the query string. No welcome or verification mail. Delivery NOT VERIFIED. | P1 |
| Email verification | NOT IMPLEMENTED | `User` has no `emailVerified` field | — | P2 |
| Account deletion | NOT IMPLEMENTED | `deleteOwnedBusiness` in `lib/privacy/deletion.ts` has no route | DPDP-style erasure is unwired. Cascades would miss several side collections. | P0 |
| Dashboard overview | PARTIAL | `app/dashboard/page.tsx`, `lib/dashboard/metrics.ts` | Uses live workspace queries, not mock numbers. Browser behavior NOT VERIFIED. Segment has no `error.tsx`. | P2 |
| Leads | PARTIAL | `app/api/leads/route.ts`, `app/api/leads/[id]/route.ts`, `lib/leads/csv-import.ts` | Manual create allows duplicate phones. Consent is not collected. CSV path is stricter than manual create. | P1 |
| Calls | PARTIAL | `lib/calls/start-call.ts`, `lib/telephony/providers/vapi.ts`, `lib/telephony/sync.ts` | Webhook does not store duration. No PSTN test was performed. | P0 |
| Browser voice test | PARTIAL | `lib/voice-test/assistant.ts`, `app/api/voice-test/session/route.ts`, `component/voice/BrowserVoiceTest.tsx` | Needs `VAPI_API_KEY` and `VAPI_ORG_ID`. Microphone flow NOT VERIFIED in a browser. | P2 |
| Agents | PARTIAL | `lib/agents/actions.ts`, `lib/agents/prompt.ts`, `app/dashboard/agents/` | Prompt supports Hindi, Hinglish, and English. Vapi payload does not set a Hindi transcriber or voice. | P1 |
| Knowledge base | PARTIAL | `app/api/knowledge/route.ts`, `lib/knowledge/actions.ts` | Text only. No file upload. API content cap is 20,000 characters. The server action has no length cap. | P1 |
| Campaigns | PARTIAL | `lib/campaigns/lifecycle.ts`, `lib/campaigns/queue.ts`, `app/api/campaigns/process/route.ts` | No scheduler. `CRON_SECRET` is absent in the local env file. Consent is not checked. | P0 |
| Appointments | PARTIAL | `lib/appointments/booking.ts`, `lib/appointments/agent-tools.ts` | Timezone defaults to `Asia/Kolkata`. Voice booking depends on `APP_URL` and `AUTH_SECRET`. Live booking NOT VERIFIED. | P1 |
| Analytics | PARTIAL | `app/dashboard/analytics/page.tsx`, `app/api/analytics/route.ts` | `error.tsx` expects `retry`; Next.js passes `reset`. | P2 |
| Settings | PARTIAL | `app/dashboard/settings/page.tsx` | Business profile is editable. Account name and email are read-only. No deletion, consent, or disclosure controls. | P1 |
| Billing UI and plans | PARTIAL | `lib/billing/plans.ts`, `app/dashboard/billing/page.tsx` | Code matches ₹2,999 / 500 / 100 and ₹6,999 / 1,500 / 500. Business is a mailto. No invoices. | P1 |
| Razorpay test checkout | PARTIAL | `app/api/billing/checkout/route.ts`, `app/api/billing/verify/route.ts` | Local key prefix is test mode. Dashboard plan amount and capture setting NOT VERIFIED. No payment was made. | P1 |
| Razorpay live billing | NOT DONE | Same code path, no live/test branch | Live keys, live plan ids, and a live webhook secret are not what the local env file is using. | P0 |
| Razorpay webhooks | PARTIAL | `app/api/webhooks/razorpay/route.ts`, `lib/billing/razorpay/webhook-handler.ts` | Signature and idempotency exist in code. Refunds, `payment.failed`, and expiry do not change the row. Dashboard event subscriptions NOT VERIFIED. | P0 |
| Follow-ups | PARTIAL | `lib/followups/process.ts`, `lib/followups/validate.ts` | This path does apply the IST window. Nothing schedules `POST /api/followups/process`. | P1 |
| Email | PARTIAL | `lib/email/resend.ts` (Nodemailer, not Resend) | Password reset and an operator diagnostic only. No payment, welcome, or call mail. Send NOT VERIFIED. | P1 |
| Privacy, retention, erasure | NOT IMPLEMENTED | `lib/privacy/*` | Libraries exist. No page, API, or cron calls them. | P0 |
| File storage | NOT IMPLEMENTED | Knowledge and leads do not upload files | Recordings stay at Vapi. No S3 or similar. | P3 |
| Logging | PARTIAL | `lib/logging/logger.ts`, `lib/security/log.ts` | JSON logs to the console. No Sentry or equivalent. SMTP errors log `error.message` without the redaction helper. | P1 |
| Monitoring | NOT DONE | `app/api/monitoring/route.ts` | Always `{ status: "healthy" }`. | P1 |
| CI/CD and hosting config | NOT DONE | No `.github/`, `Dockerfile`, or `vercel.json` | No rollback path in the repo. | P1 |
| Security headers | PARTIAL | `next.config.ts` | CSP, HSTS in production, frame denial, nosniff. CSP still allows `'unsafe-inline'` scripts. | P2 |
| Automated tests | PARTIAL | 23 test files under `lib/` and `tests/security/` | They target the configured Mongo database. Not run. | P0 |

### Page classification

Responsive layout, tablet layout, mobile layout, browser console, and page-speed numbers are **NOT VERIFIED**. No browser session was opened, because a dev server would load the same `.env` that points at the affected database.

| Page | Status | Evidence |
|---|---|---|
| `/` | PARTIAL | Static marketing. Sample dashboard numbers are labeled as a preview in `component/DashboardPreview.tsx`. |
| `/#features`, `/#pricing`, `/#how-it-works` | PARTIAL | Sections, not pages. |
| `/howItWork` | PARTIAL | Static explainer. |
| `/contact` | PARTIAL | Mailto form. `/terms` and `/privacy` links. |
| `/support` | PARTIAL | Static help. Same broken legal links. |
| `/privacy`, `/terms`, `/refund` | DRAFT | Public pages. Not legally approved. |
| `/login`, `/register`, `/forgot-password`, `/reset-password` | PARTIAL | Server actions and validation exist. Mail delivery and browser UX NOT VERIFIED. |
| `/onboarding/business` | PARTIAL | Edits the signed-in business. |
| `/dashboard` | PARTIAL | `getDashboardData`. Failure copy says numbers are not replaced with samples. |
| `/dashboard/leads`, `/dashboard/leads/[id]` | PARTIAL | Tenant-scoped queries. |
| `/dashboard/calls`, `/dashboard/calls/[id]` | PARTIAL | Empty and summary states exist in code. Live calls NOT VERIFIED. |
| `/dashboard/agents`, `/new`, `/[id]` | PARTIAL | CRUD in code. |
| `/dashboard/knowledge` | PARTIAL | Text sections. |
| `/dashboard/campaigns`, `/[id]` | PARTIAL | UI can start a campaign. Execution still needs an external caller. |
| `/dashboard/appointments`, `/[id]` | PARTIAL | Booking code exists. |
| `/dashboard/analytics` | PARTIAL | Real query. Error button likely calls `retry`, which Next.js does not pass. |
| `/dashboard/settings` | PARTIAL | Profile edit only. |
| `/dashboard/billing` | PARTIAL | Real usage query and Razorpay button. Live payment NOT VERIFIED. |
| `/dashboard/business` | PARTIAL | Duplicate of settings. Not in the nav. |
| `/leads`, `/calls`, `/agents`, `/knowledge`, `/campaigns`, `/appointments`, `/analytics`, `/settings`, `/billing` | PARTIAL | Redirects to `/dashboard/*`. Not a second app. |

Footer `component/Footer.jsx` links to `/#industries`. The section id is `solutions`, so that anchor does not match. “About Us” goes to `/contact`.

---

## C. Critical Issues

### P0 — must fix before any public launch

#### P0-1. Users and subscriptions are already missing, and recovery has not been done

- **Problem.** The `callai` database previously lost user and subscription documents. Businesses and other records may remain. This audit did not inspect the data.
- **Where.** Runtime connection is `connectMongoDB()` in `lib/mongodb.ts`, which uses `MONGODB_URI` with no separate database name in code. Cascades live in `CASCADES` in `lib/mongo-prisma.ts`.
- **Why it matters.** Login looks up a user, then a business owned by that user. If users are gone, orphaned businesses cannot be opened. If a subscription row is gone, call and lead limits fail closed only when the code loads a subscription. The product cannot tell which customers were paid.
- **Recommended fix.** Treat recovery as its own project. Snapshot the current database first. Restore that snapshot into a new database name. Inventory collections there. Rebuild users and subscriptions only from an older backup or from Razorpay records you can prove. Do not guess subscription ids. Do not restore over the live database. Point the app at a new database only after the inventory is reviewed.
- **Safe verification.** Counts and owner-id checks run only against the isolated copy. Compare `businesses.ownerId` to `users._id` and `subscriptions.businessId` to `businesses._id` in that copy.

#### P0-2. Privacy, terms, and refund pages are drafts

- **Problem.** Drafts are public at `/privacy`, `/terms`, and `/refund`, and the home, contact, and support footers link to them. They have not been legally approved. The legal entity, address, privacy contact, grievance officer, refund eligibility, and dispute forum are still placeholders.
- **Where.** `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/refund/page.tsx`, `component/Footer.jsx`.
- **Why it matters.** A commercial site still needs a reviewed policy before it is treated as the customer contract. The draft does not promise a refund, because the application does not issue one.
- **Recommended fix.** Have counsel and the business fill the placeholders, then replace the draft banner with the approved text.
- **Safe verification.** Open the three paths without signing in and confirm the draft banner and the footer links.

#### P0-3. Call duration is dropped on the webhook, so minute limits do not match talk time

- **Problem.** The webhook snapshot sets transcript, summary, and outcome, and does not set `durationSeconds`. Duration is mapped only in `fetchCall`, which the dashboard refresh uses.
- **Where.** `applyVapiWebhookPayload` in `lib/telephony/sync.ts`. `fetchCall` in `lib/telephony/providers/vapi.ts`. `minutesUsed` in `lib/billing/usage.ts` sums `Call.duration`. `reserveCallMinute` in `lib/billing/capacity.ts` holds 1 minute, and `settleCallMinute` releases that hold.
- **Why it matters.** A finished call with no refresh counts as 0 minutes. The one-minute hold expires. A customer can keep calling after the plan cap. Invoices and usage screens will under-count.
- **Recommended fix.** Persist provider duration on the verified end-of-call webhook, then settle from that stored value. Keep the hold until duration is saved or the call is explicitly failed.
- **Safe verification.** Unit-test the webhook mapper with a fixture payload that includes duration. Do not send a live Vapi webhook into the current database.

#### P0-4. Consent and calling-hour rules are not enforced before manual or campaign dials

- **Problem.** `startOutboundCallForBusiness` blocks `lead.doNotCall` only. It does not read `consentStatus`. Campaign selection skips `doNotCall` and `NOT_INTERESTED` only. The 09:00–21:00 IST rule is applied in follow-up validation, not in campaign processing or manual start. `isOutboundBlocked` has no callers. `buildCallOpeningDisclosures` has no callers.
- **Where.** `lib/calls/start-call.ts`, `lib/campaigns/queue.ts` (`processCampaignQueue`), `lib/privacy/contact.ts`, `lib/calling/compliance.ts`, `lib/privacy/config.ts`, `lib/followups/validate.ts`.
- **Why it matters.** New leads default to consent `UNKNOWN` and can be called. A campaign window can be all day when start equals end (`lib/campaigns/rules.ts`). Recording and AI disclosure flags on the business are not injected into the assistant.
- **Recommended fix.** Call one shared gate from manual start, the campaign queue, and follow-ups. That gate should require an allowed consent state, reject do-not-call, and enforce both the business window and the IST window for `+91` numbers. Put the disclosure lines into the first message when the flags are on.
- **Safe verification.** Pure tests with fixed clocks and fixture leads. No live dial.

#### P0-5. There is no production scheduler, and the local cron secret is absent

- **Problem.** Campaigns and follow-ups advance only when something calls `POST /api/campaigns/process` or `POST /api/followups/process`, or when a call webhook finishes and continues the queue. The repository has no cron, worker, or platform schedule. The local env file has no `CRON_SECRET`.
- **Where.** `app/api/campaigns/process/route.ts`, `app/api/followups/process/route.ts`, `lib/api/http.ts`.
- **Why it matters.** A coaching institute that starts a campaign and closes the laptop will not get reliable dialing. An empty cron secret never authorizes the all-tenant path, which is safe, and it also means unattended processing cannot be turned on until a secret and a scheduler exist.
- **Recommended fix.** Add a hosted schedule that calls only those two routes with a long random `CRON_SECRET` over HTTPS. Do not process tenants from a browser timer.
- **Safe verification.** On staging, with a separate database, call the route with a wrong secret and expect rejection, then with the staging secret and expect a no-op when no campaign is due.

#### P0-6. Razorpay on this machine is test mode, and live mode is not a separate configuration

- **Problem.** The application uses one set of variables for whichever mode the keys belong to. It does not refuse a test key in production. The local `RAZORPAY_KEY_ID` has a test-mode prefix. Plan ids are set in the same file. Whether those ids are monthly ₹2,999 and ₹6,999 plans was not checked, because that would call Razorpay.
- **Where.** `lib/billing/razorpay/client.ts`, `lib/billing/plans.ts`, `scripts/verify-razorpay-plans.ts` (not run).
- **Why it matters.** A public site with test keys cannot collect real money. A public site with live keys and test plan ids will fail or charge the wrong amount. Checkout sends `total_count: 12`, so a “monthly” plan stops after 12 cycles and is then cancelled in local code.
- **Recommended fix.** Keep test and live environments on different hosts and different databases. Confirm plan currency, interval, and amount with the verify script against the matching mode. Decide whether 12 cycles is intentional before live checkout.
- **Safe verification.** Run `scripts/verify-razorpay-plans.ts` only with test keys against Razorpay test mode. Do not run it against the live account until a staging checklist says to.

#### P0-7. Automated tests are not safe to run against the current database

- **Problem.** `npm test` loads `lib/db.ts`, which connects with `MONGODB_URI`. The tests insert users and later `deleteMany` those users and businesses. `tests/security/*.test.ts` also call a running server.
- **Where.** `package.json` script `test`. Cleanup examples: `lib/billing/billing.test.ts`, `lib/followups/engine.test.ts`, `tests/security/tenant-isolation.test.ts`.
- **Why it matters.** The database already lost users and subscriptions. A test run is a write. A mistaken filter, or a user-delete cascade, can remove more tenant data. This audit found no `deleteMany({})` with an empty filter. That does not make the suite safe. The cause of the earlier data loss was not investigated in the database and is not attributed to these tests.
- **Recommended fix.** Give tests a dedicated `MONGODB_URI` whose database name is not `callai`, and refuse to start if the name matches the application database. Run that suite only after the isolated database exists.
- **Safe verification.** Point a copy of the suite at a local Mongo instance and assert it never opens the `callai` database name.

### P1 — must fix before accepting paying customers

#### P1-1. Paid access can start from an authorized, uncaptured payment

- **Problem.** `assessRazorpayConfirmation` accepts subscription status `active` or `authenticated`, and payment status `captured` or `authorized`.
- **Where.** `lib/billing/razorpay/verification.ts`. Used by `POST /api/billing/verify` and the webhook handler.
- **Why it matters.** An authorization that never captures can still flip the local row to `ACTIVE`.
- **Recommended fix.** Require `captured` for the payment and `active` for the subscription before entitlement. Treat `authorized` and `authenticated` as still pending.
- **Status on 13 December 2026.** `authorized` no longer activates. Capture, order, amount, currency, business, and subscription checks are in `assessRazorpayConfirmation`. Unit tests cover this. A live Razorpay webhook has not been sent.
- **Safe verification.** Unit-test the function with those statuses. Do not create a Razorpay payment.

#### P1-2. Refunds, payment failure, pause, and expiry do not update the subscription

- **Problem.** Handled events are activate/charge, cancel, completed, halt, and plan update. `payment.failed` and `subscription.pending` return without a write. Refunds, `subscription.expired`, and `subscription.paused` are ignored. There is no invoice or stored payment id.
- **Where.** `applyVerifiedRazorpayEvent` in `lib/billing/razorpay/webhook-handler.ts`.
- **Why it matters.** A refunded customer can keep calling until `currentPeriodEnd`. A failed renewal does nothing until Razorpay later sends `subscription.halted`. If that event is not subscribed in the dashboard, access continues incorrectly, or the opposite: local expiry can cut off a customer Razorpay still considers active.
- **Recommended fix.** Handle refund, payment failure, pause, and expiry explicitly. Store the payment id. Reconcile with a read-only Razorpay fetch on a schedule. Add a customer cancel that calls Razorpay and records the period end instead of dropping access in the middle of a paid period unless the policy says so.
- **Safe verification.** Handler tests with a fake Prisma client and signed fixture bodies. No webhook POST to the deployed URL.

#### P1-3. Verify and the webhook compute different billing periods

- **Problem.** Verify sets `currentPeriodEnd` to now plus one UTC month and, if the row is already `ACTIVE`, does not move the date. The webhook prefers Razorpay `current_start` / `current_end`, and it ignores a renewal whose end is not later than the stored end.
- **Where.** `app/api/billing/verify/route.ts`, `lib/billing/razorpay/webhook-handler.ts`, `resolveBillingPeriod` in `lib/billing/usage.ts`.
- **Why it matters.** Whichever path runs first can leave the local period longer or shorter than Razorpay. Usage limits follow the local window.
- **Recommended fix.** Make the webhook the only writer of period dates. Make verify activate a `PENDING` row without inventing a longer period.
- **Safe verification.** Fixture tests for “verify first” and “webhook first.”
- **Status on 13 December 2026.** Checkout verification and the webhook both use `decideBillingPeriod`. Missing Razorpay dates do not invent a one-month period. Unit tests cover this. A live Razorpay cycle has not been compared with a stored row.

#### P1-4. A remote active subscription can stick the local row on `PENDING`

- **Problem.** If Razorpay already reports `active` and the local row is still `PENDING`, checkout returns 409 and does not activate the row. Activation still requires verify or a webhook. A rejected webhook (wrong amount or plan) returns HTTP 200 and keeps the idempotency claim, so Razorpay will not retry that event id.
- **Where.** `resumePending` in `lib/billing/checkout-service.ts`. `claimEvent` in `lib/billing/razorpay/webhook-handler.ts`.
- **Why it matters.** The customer can be charged and still have no minutes in CallAI.
- **Recommended fix.** If server-side Razorpay reads show a captured payment and a matching plan amount, repair the local row. Do not consume the event id on a permanent reject without an operator alert.
- **Safe verification.** Staging checkout in test mode only, then compare the local status with the Razorpay test subscription.

#### P1-5. Subscription schema default is an entitled trial

- **Problem.** Mongoose defaults `status` to `TRIALING`. `subscriptionIsEntitled` treats `TRIALING` as entitled, including when `currentPeriodEnd` is null.
- **Where.** `subscriptionSchema` in `lib/models/mongoose.ts`. `subscriptionIsEntitled` in `lib/billing/usage.ts`.
- **Why it matters.** Checkout writes `PENDING`, and registration does not create a subscription. Any insert that forgets the status becomes a free forever plan. `providerSubscriptionId` is not unique, so two rows can share one Razorpay id and the newest row receives later webhooks.
- **Recommended fix.** Default to `PENDING` or remove the default. Treat only `ACTIVE` with a future `currentPeriodEnd` as entitled. Unique-index `providerSubscriptionId` when it is not null.
- **Safe verification.** Schema unit check plus a test insert on an isolated database.

#### P1-6. Account erasure and retention are dead code

- **Problem.** `deleteOwnedBusiness`, `deleteWorkspaceCustomerData`, `runRetentionJob`, `optOutLead`, and `setLeadConsent` are not referenced by any route or page.
- **Where.** `lib/privacy/deletion.ts`, `lib/privacy/retention-service.ts`, `lib/privacy/opt-out.ts`.
- **Why it matters.** Customers cannot delete an account. Old transcripts and recordings are not purged. The business delete path, if it were wired, would still leave `privacy_audit_events`, `checkout_locks`, `usage_holds`, and `browser_voice_tests`.
- **Recommended fix.** Add an authenticated deletion flow with password confirmation, a retention job on the same scheduler as campaigns, and cascade coverage for the side collections.
- **Safe verification.** Exercise deletion only on fixtures in an isolated database.

#### P1-7. Registration confirms whether an email is already used

- **Problem.** Register returns 409 “An account with this email already exists.” Login does not. Forgot-password uses one message, but unknown emails return before SMTP, so timing can still differ.
- **Where.** `registerAccount` in `lib/auth/service.ts`. `requestPasswordReset` in `lib/auth/password-reset.ts`.
- **Why it matters.** A public form becomes an account oracle.
- **Recommended fix.** Return the same response for new and existing emails, and send “you already have an account” only to the mailbox.
- **Safe verification.** Compare response bodies in a unit test. Do not send mail.

#### P1-8. Rate limits trust a client-supplied IP and skip the limit when the IP is missing

- **Problem.** `getClientIp` uses the first `x-forwarded-for` hop. Login, register, forgot-password, and reset skip the IP bucket when that value is null. Checkout, verify, monitoring, and failed cron guesses are not rate-limited. `CRON_SECRET` has no minimum length.
- **Where.** `lib/security/request.ts`, `lib/security/rate-limit.ts`, `lib/auth/service.ts`.
- **Why it matters.** On a host that does not overwrite forwarded headers, an attacker rotates addresses and keeps guessing passwords. A short cron secret would unlock dialing for every business.
- **Recommended fix.** Take the IP from the platform’s trusted header. Require the IP for public auth routes. Rate-limit checkout and bad cron secrets. Require a long cron secret in production the same way `AUTH_SECRET` is required.
- **Safe verification.** Tests with forged `x-forwarded-for` against a local server that is not using the `callai` database.

#### P1-9. Webhook status updates can move a finished call backward

- **Problem.** There is no provider event id and no status ranking. A late `ringing` payload can set an ended call back to `RINGING` and the lead back to `CALLING`.
- **Where.** `applyProviderSnapshot` in `lib/telephony/sync.ts`.
- **Why it matters.** Campaign completion and retries key off terminal status. A replay or out-of-order event can dial again or leave a lead stuck.
- **Recommended fix.** Store the provider event id. Ignore a status that is behind the current terminal status.
- **Safe verification.** Two fixture snapshots applied in reverse order on an isolated database.

#### P1-10. Prompt-only safety for business facts, plus prompt injection

- **Problem.** Rules in `buildAgentSystemPrompt` say not to invent fees, courses, or policies, and to say the information is unavailable. Custom `agent.systemPrompt`, knowledge content, and lead notes are appended as instructions. Knowledge is not wrapped as untrusted data. The summary prompt does tell the model to ignore instructions inside the transcript. The live call prompt does not say that about knowledge.
- **Where.** `lib/agents/prompt.ts`. `startOutboundCall` in `lib/telephony/providers/vapi.ts` sends the whole string to `gpt-4o` with temperature 0.35. Voice is 11labs, default id `sarah`. There is no `transcriber` and no Hindi voice setting.
- **Why it matters.** The model can still invent a fee or follow a sentence planted in a knowledge article or a lead note. Hindi and Hinglish depend on provider defaults, not on a configured Indian voice and transcriber.
- **Recommended fix.** Fence knowledge and lead notes as data. Keep the behavior rules after that data. Set an explicit transcriber language and an approved Hindi-capable voice. Add a post-check that fees in the transcript must appear in knowledge, as a monitoring aid rather than a guarantee.
- **Safe verification.** Snapshot the assistant JSON in `lib/telephony/vapi-start.test.ts` style tests. No phone call.

#### P1-11. Two manual call starts can dial the same lead

- **Problem.** The active-call check is a read, then a create. It is not a conditional write. Campaign processing uses `lib/calling/safe-queue.ts`. `POST /api/calls/start` does not.
- **Where.** `startOutboundCallForBusiness` in `lib/calls/start-call.ts`.
- **Why it matters.** A double click can place two calls and scare the lead.
- **Recommended fix.** Use a unique partial index or a conditional update so only one non-terminal call exists per lead.
- **Safe verification.** Two parallel starts in an isolated database with the provider mocked.

#### P1-12. Health check, diagnostics, and logging are not production monitoring

- **Problem.** `GET /api/monitoring` always returns healthy. It has no auth. `GET /api/ai` runs the conversation helper when `NODE_ENV` is not `production`. `POST /api/test-email` and `GET /api/mongodb-ts` are off in production unless the matching flag is exactly `true`, and they still require a cron secret and a session. SMTP failures log the raw provider message.
- **Where.** `app/api/monitoring/route.ts`, `app/api/ai/route.ts`, `lib/security/diagnostics.ts`, `lib/email/resend.ts`.
- **Why it matters.** Uptime monitors will stay green while MongoDB is down. A leaked SMTP error can land in logs.
- **Recommended fix.** Add a real readiness check that pings Mongo and does not print the URI. Remove or keep `/api/ai` production-404. Redact mail errors. Send application errors to an external monitor.
- **Safe verification.** Stop a local Mongo and confirm readiness fails. Do not point that check at the `callai` database.

#### P1-13. Dependency advisories are open

- **Problem.** `npm audit` on 12 December 2026 reported 3 critical, 6 high, and 7 moderate issues. Installed versions include `mongoose` 9.11.2 (advisory range through 9.12.1), `mongodb` 7.7.0 (advisory range through 7.9.0-dev), and `zod` 4.6.5 (high: memory exhaustion on oversized collections; fix listed as 4.6.6). `prisma` / `@prisma/config` are also in high ranges. `cross-spawn` critical items are Windows command injection and are less relevant on Linux hosting, but they are still present in the tree. Packages were not upgraded.
- **Where.** `package.json` and the installed tree. Audit output was summarized by package name and severity only.
- **Why it matters.** Mongoose is the runtime data layer. Zod parses request bodies.
- **Recommended fix.** Upgrade on a branch and re-run the isolated test suite. Do not upgrade blindly on the machine that holds the damaged database.
- **Safe verification.** `npm audit` after the upgrade, plus tests against a throwaway database.

#### P1-14. Typecheck cannot complete, and ESLint fails

- **Problem.** `npx tsc --noEmit --pretty false --incremental false` exited 134 (JavaScript heap out of memory) after using about 4 GB. The same command with `--max-old-space-size=8192` exited 134 after using about 8 GB. No type-error list was produced. `npx eslint . --max-warnings 0` exited 1 with 16 errors and 4 warnings in 12 files.
- **Where.** Notable ESLint results: `useLeadCapacity` in `app/api/leads/route.ts` and `lib/leads/actions.ts` is flagged as a React hook because of the `use` prefix (the function is a server capacity helper, so this is a lint false positive, not proof the call is broken). `useSmtpEnv` in `lib/email/smtp-config.test.ts` is the same class of warning. `app/dashboard/page.tsx` builds JSX inside `try/catch`. `app/dashboard/analytics/error.tsx`, `campaigns/error.tsx`, and `appointments/error.tsx` destructure `retry` instead of `reset`. Apostrophes in `app/contact/page.tsx` and `app/support/page.tsx`.
- **Why it matters.** A production build was not run, because `next build` can execute server code while `MONGODB_URI` is set. There is no evidence the app typechecks or builds.
- **Recommended fix.** Split the TypeScript program or raise memory on a CI runner that has no production database URL. Rename `useLeadCapacity` so lint and humans do not treat it as a hook. Pass `reset` into error boundaries.
- **Safe verification.** CI typecheck and `next build` with a dummy `MONGODB_URI` that is not the `callai` database, and with pages that must not connect during build.

#### P1-15. CSV and manual lead rules disagree, and phones are not unique

- **Problem.** CSV import requires an Indian mobile starting 6–9, caps the file at 1 MB and 5,000 rows, and skips duplicate phones. Manual create accepts a broader phone schema and does not check existing phones. There is no unique index on `(businessId, phone)`.
- **Where.** `lib/leads/csv-import.ts`, `lib/api/schemas.ts`, `leadSchema` in `lib/models/mongoose.ts`.
- **Why it matters.** The same person can be imported once and typed twice, then called twice. A race in the CSV “read then insert” path can also insert duplicates.
- **Recommended fix.** One normalizer and a unique compound index. Surface a clear duplicate error.
- **Safe verification.** Two creates with the same phone on an isolated database.

### P2 — should fix before or shortly after launch

#### P2-1. Marketing price and product price disagree

- **Problem.** `component/PricingSection.tsx` does not show rupees and says final pricing depends on costs. `BILLING_PLANS` charges ₹2,999 and ₹6,999. The comment in `lib/billing/plans.ts` says the numbers are not final.
- **Why it matters.** The public offer and the checkout amount can contradict each other.
- **Recommended fix.** One source of truth rendered on the home page and in checkout.
- **Safe verification.** Compare the rendered home prices with `BILLING_PLANS` in a test.

#### P2-2. Contact form does not create a lead or a ticket

- **Problem.** The contact form posts to `mailto:` with `text/plain`.
- **Where.** `app/contact/page.tsx`.
- **Why it matters.** Many browsers do not submit mailto forms reliably. Sales enquiries are lost.
- **Recommended fix.** A server route that validates the body, rate-limits it, and sends mail to a fixed support address.
- **Safe verification.** Submit on staging with SMTP pointed at a sink inbox.

#### P2-3. Dead billing route files omit authentication

- **Problem.** `lib/billing/checkout/route.ts` creates a Razorpay subscription with no session and no `businessId`. `lib/billing/verify/route.ts` only checks a signature. `lib/billing/webhook/route.ts` re-exports the real handler but is not under `app/api`. Next.js does not serve these files today.
- **Why it matters.** They are easy to mount by mistake. The unauthenticated checkout file must not be moved under `app/api`.
- **Recommended fix.** Delete them after confirming nothing imports them, or keep them out of any route tree.
- **Safe verification.** Search for imports. Confirm only `app/api/billing/*` and `app/api/webhooks/razorpay/route.ts` are routed.

#### P2-4. Session cookie is not checked for revocation at the proxy

- **Problem.** Logout bumps `sessionVersion`. `proxy.ts` only verifies the JWT. A revoked cookie still passes the proxy until `getCurrentWorkspace` runs.
- **Where.** `proxy.ts`, `findTenantForSession` in `lib/auth/tenant.ts`.
- **Why it matters.** The window is short and the API does re-check, but protected HTML can still be requested with a revoked cookie until the layout query fails.
- **Recommended fix.** Keep the server check, which already exists, and avoid treating the proxy as the authorization layer.
- **Safe verification.** Log out, replay the old cookie against an API route, and expect 401. Use a fixture user in an isolated database.

#### P2-5. CSRF allows a missing `Origin`

- **Problem.** Cross-site writes are blocked when `Sec-Fetch-Site` is `cross-site` or `Origin` is `null` or mismatched. A missing `Origin` is allowed.
- **Where.** `isCrossSiteWrite` in `lib/security/request.ts`. Webhooks are exempt, which is correct because they use their own tokens.
- **Why it matters.** `SameSite=lax` blocks most cross-site cookie posts. A client that omits `Origin` and is not classified as cross-site can still post.
- **Recommended fix.** For cookie-authenticated browser routes, require a matching `Origin` or `Sec-Fetch-Site: same-origin`.
- **Safe verification.** Crafted requests against a local server.

#### P2-6. Error boundaries and SEO

- **Problem.** Three dashboard error files take `retry`. The App Router passes `reset`. Root metadata is one title and description. There is no Open Graph, canonical, `robots`, or `sitemap`. `lang="en"` is set while the product’s calls are Hindi and Hinglish. There is no `not-found.tsx`.
- **Where.** `app/dashboard/*/error.tsx`, `app/layout.tsx`.
- **Why it matters.** “Try again” can call `undefined`. Search snippets will be thin. This was not executed in a browser.
- **Recommended fix.** Use `reset`. Add a 404 page and per-route metadata after the legal pages exist.
- **Safe verification.** Throw in a staging segment and click the button.

#### P2-7. `NEXT_PUBLIC_APP_URL` is set and unused

- **Problem.** The local env file contains `NEXT_PUBLIC_APP_URL`. Application source does not read it. `.env.example` says no variable uses the `NEXT_PUBLIC_` prefix. The value is an HTTPS tunnel, same host class as `APP_URL`. The value is not printed here.
- **Why it matters.** Anything with that prefix is eligible to be inlined into the browser bundle if a future import references it.
- **Recommended fix.** Remove it from the env file unless a client component needs a public origin, and never put secrets in `NEXT_PUBLIC_` names.
- **Safe verification.** Search the client bundle for the variable name after a staging build.

#### P2-8. Footer anchor and duplicate settings page

- **Problem.** `/#industries` does not exist. `/dashboard/business` duplicates settings and is not in the nav.
- **Where.** `component/Footer.jsx`, `app/dashboard/business/page.tsx`.
- **Recommended fix.** Point the footer at `/#solutions`. Remove or link the extra business page.
- **Safe verification.** Click the footer on staging.

### P3 — later improvements

- Team members and roles. Access is owner-only. One login stores the oldest business (`orderBy createdAt asc` in `lib/auth/service.ts`). There is no switch-workspace API.
- Clinics, real estate, salons, and automobile playbooks. `VerticalPlaybook` in `lib/agents/prompt.ts` has `coaching` and `generic` only. The Vapi summary prompt is hard-coded to a coaching-institute call.
- In-app live audio. Recordings are fetched from Vapi on demand (`getRecordingDownloadUrl`). There is no local media store.
- File knowledge upload. Not implemented, so file-type and size checks do not exist. The text cap is the current control.
- Welcome, payment, and call-summary email. Only password reset is implemented.
- `lib/ai/conversation-logic.ts` and `GET /api/ai` are outside the live call path.
- `lib/billing/razorpay.ts` duplicates the Razorpay client and is not the live client.
- `RazorpayWebhookEvent` is modeled and never written. Idempotency uses `rate_limits`.
- Call cost. `lib/billing/costs.ts` is not applied on the webhook path. The `Call` model has no cost field. Provider `cost` is not mapped.
- Stronger password-reset delivery (link in the query string can leak via referrer or browser history).
- Skip links and a fuller accessibility pass. Code review found labels on the main forms. A screen-reader pass was NOT VERIFIED.

---

## D. Production Launch Checklist

| Item | Status |
|---|---|
| **Website** | |
| Home page renders product, features, how it works, and pricing sections | PARTIAL |
| Prices on the marketing page match checkout | NOT DONE |
| Contact form stored or emailed by the server | NOT DONE |
| Support page | PARTIAL |
| Privacy policy page | NOT DONE |
| Terms page | NOT DONE |
| Refund and cancellation page | NOT DONE |
| Footer links resolve | NOT DONE |
| Custom 404 | NOT DONE |
| SEO metadata beyond the root title | NOT DONE |
| Desktop, tablet, and mobile layout | NOT VERIFIED |
| **Authentication** | |
| Register, login, logout | PARTIAL |
| Forgot and reset password | PARTIAL |
| Email verification | NOT DONE |
| Password hashing (bcrypt cost 12) | DONE |
| httpOnly, SameSite=lax session cookie; Secure in production | DONE |
| Session revocation via `sessionVersion` | DONE |
| Account deletion | NOT DONE |
| Rate limiting on auth routes | PARTIAL |
| **Database** | |
| Runtime store is MongoDB through Mongoose | DONE |
| Prisma SQLite schema is not used at runtime | DONE |
| Indexes confirmed present in the live database | NOT VERIFIED |
| User and subscription data intact | BLOCKED |
| Isolated recovery completed | NOT DONE |
| Test suite pointed at a different database | NOT DONE |
| **Security** | |
| Tenant id taken from the session, not the client | DONE |
| API resource routes scoped by `businessId` in code | DONE |
| Security headers | PARTIAL |
| CSRF for cookie writes | PARTIAL |
| Dependency audit clean | NOT DONE |
| Secrets absent from source | DONE |
| Debug routes closed in production | PARTIAL |
| **AI calling** | |
| Outbound start path | PARTIAL |
| Duration and minute settlement | NOT DONE |
| Consent and IST hours on every dial | NOT DONE |
| Do-not-call flag honored | DONE |
| Opt-out written from the call outcome | PARTIAL |
| Hallucination controls beyond the prompt | NOT DONE |
| Hindi transcriber and voice configured | NOT DONE |
| Real Indian PSTN call completed | NOT VERIFIED |
| **Vapi** | |
| Provider implementation | PARTIAL |
| Phone number id required to be a UUID | DONE |
| Webhook token on status and end-of-call routes | DONE |
| Public webhook URL stable | NOT DONE |
| Browser voice test | NOT VERIFIED |
| **Razorpay** | |
| Plan numbers in code | DONE |
| Test-mode keys present locally | DONE |
| Live-mode keys and plans | NOT DONE |
| Checkout does not grant access by itself | DONE |
| Signature checks | DONE |
| Webhook idempotency in code | DONE |
| Renewal, refund, failure, cancel aligned with Razorpay | NOT DONE |
| Invoices and receipts | NOT DONE |
| A test payment completed | NOT VERIFIED |
| **Email** | |
| SMTP variables present locally | DONE |
| Password reset template | PARTIAL |
| A message actually delivered | NOT VERIFIED |
| Payment and call notifications | NOT DONE |
| **Legal** | |
| Published policies | NOT DONE |
| Consent capture | NOT DONE |
| Erasure and retention jobs | NOT DONE |
| Recording and AI disclosure spoken | NOT DONE |
| TRAI hours on all commercial calls | NOT DONE |
| DLT / principal entity / template registration | NOT VERIFIED |
| Qualified legal review | NOT DONE |
| **Hosting** | |
| Production build succeeded | NOT VERIFIED |
| Typecheck succeeded | NOT DONE |
| ESLint clean | NOT DONE |
| CI pipeline | NOT DONE |
| Rollback steps | NOT DONE |
| **Domain** | |
| Stable HTTPS domain | NOT DONE |
| `APP_URL` is a tunnel in the local file | NOT DONE |
| **Monitoring** | |
| Health check reflects dependencies | NOT DONE |
| Error tracking service | NOT DONE |
| Uptime monitor | NOT DONE |
| **Backups** | |
| Automated backup configuration in repo or documented ops | NOT DONE |
| Restore tested | NOT DONE |
| **Testing** | |
| Unit and integration tests exist | PARTIAL |
| Tests executed in this audit | NOT DONE |
| Tests isolated from `callai` | NOT DONE |

---

## E. Environment Variables

Local file checked: `.env` only. `.env.local` and `.env.production` are absent. “SET” means the name is present and the value is non-empty. Values are not shown. This is the developer file, not a production host.

How to verify safely: confirm the name is non-empty, confirm the mode by a public prefix only (`rzp_test_` versus `rzp_live_`), and call the provider’s read-only “who am I” or plan-list API from a machine that is allowed to see secrets. Do not paste the value into chat, logs, or this report.

| Name | Purpose | Local dev | Production | Local file | Safe check |
|---|---|---|---|---|---|
| `MONGODB_URI` | Runtime MongoDB connection | Required | Required | SET | App boots and a readiness route pings a non-production database. Never print the URI. |
| `DATABASE_URL` | Prisma SQLite schema and the dry-run script only | Not used by the app | Must not point the app at SQLite | SET | Confirm runtime imports `lib/db.ts`, not `PrismaClient` against this URL. |
| `AUTH_SECRET` | Session JWT and call webhook HMAC | Required (16+ chars outside production) | Required (32+ chars, enforced in `instrumentation.ts`) | SET | Production boot throws if it is shorter than 32. Do not print it. |
| `TELEPHONY_PROVIDER` | Provider key, default `vapi` | Required for calls | Required | SET | Only `vapi` is implemented. |
| `VAPI_API_KEY` | Server key for outbound calls and browser-test JWTs | Required for calls | Required | SET | A read-only Vapi account call from a trusted shell. The key must not appear in client bundles. |
| `VAPI_ORG_ID` | Org id for browser voice-test JWTs | Required for browser test | Required if browser test is offered | SET | Browser test session route returns a short-lived JWT, not this id. |
| `VAPI_PHONE_NUMBER_ID` | Vapi phone-number UUID, not the dialable number | Required for PSTN | Required | SET | `validateOutboundConfig` rejects non-UUIDs. Confirm in the Vapi dashboard that the number can dial India. |
| `APP_URL` | Public base URL for webhooks and reset links | Required for reset mail and call webhooks | Required, stable HTTPS | SET, HTTPS, host class is a tunnel | Open the URL in a browser. It must be the production domain before launch. |
| `VAPI_SERVER_URL` | Optional override for the webhook base | Optional | Optional | ABSENT | Falls back to `APP_URL`. |
| `SMTP_HOST` | SMTP server | Required for reset mail | Required | SET | Diagnostic send only to a mailbox you control, on staging. |
| `SMTP_PORT` | SMTP port, default 465 | Optional | Set explicitly | SET | Pair with `SMTP_SECURE`. |
| `SMTP_SECURE` | `false` means STARTTLS; anything else is implicit TLS | Optional | Set explicitly | SET | Match the provider’s port. |
| `SMTP_USER` | SMTP username | Required for reset mail | Required | SET | Authentication succeeds without printing the username in logs. |
| `SMTP_PASS` | SMTP password | Required for reset mail | Required | SET | Never log it. |
| `EMAIL_FROM` | From header, display name allowed | Required for reset mail | Required | SET | Must be an address the SMTP provider allows. |
| `OPENAI_API_KEY` | Post-call summaries | Optional | Required if summaries are part of the offer | ABSENT | Summaries skip when it is missing (`lib/ai/summarize-call.ts`). |
| `OPENAI_SUMMARY_MODEL` | Summary model, default `gpt-4o-mini` | Optional | Optional | Not in `.env.example`; not seen as a key in the local file | Set only if you need a different model. |
| `RAZORPAY_KEY_ID` | API key id | Required for checkout | Required, live prefix on the live host | SET, prefix is test mode | Prefix check only. |
| `RAZORPAY_KEY_SECRET` | Checkout signature and API secret | Required for checkout | Required, same mode as the key id | SET | Verify route rejects a tampered signature. |
| `RAZORPAY_WEBHOOK_SECRET` | Webhook HMAC. Not the key secret | Required or every webhook is rejected | Required, matching mode | SET | Wrong signature returns 400. Empty secret returns 503. |
| `RAZORPAY_STARTER_PLAN_ID` | Starter plan id | Required to sell Starter | Required, live plan | SET | `scripts/verify-razorpay-plans.ts` in the matching mode. Not run in this audit. |
| `RAZORPAY_GROWTH_PLAN_ID` | Growth plan id | Required to sell Growth | Required, live plan | SET | Same as Starter. |
| `CRON_SECRET` | Header `x-cron-secret` for all-tenant processing and diagnostics | Optional for single-user clicks | Required before unattended campaigns | ABSENT | Wrong header is 401. Empty never matches. |
| `ENABLE_EMAIL_DIAGNOSTICS` | Allows `POST /api/test-email` | Off unless set | Must be unset or not `true` | ABSENT | Production stays 404 when unset. |
| `ENABLE_DB_DIAGNOSTICS` | Allows `GET /api/mongodb-ts` | Off unless set | Must be unset or not `true` | ABSENT | Same pattern. |
| `RESEND_TEST_EMAIL` | Fixed recipient for the diagnostic mail. Historical name. Mail is SMTP | Only if the diagnostic is on | Leave unset | ABSENT | The request body cannot choose the recipient. |
| `NEXT_PUBLIC_APP_URL` | Not read by application source | Should be removed | Should be absent unless a client feature needs it | SET | Confirm the client bundle does not contain secrets. |
| `CALLING_MAX_CONCURRENCY` | Max simultaneous calls, with `CALL_CONCURRENCY_LIMIT` as a legacy alias | Optional | Set a ceiling | Not listed in the local key set | `lib/calling/safe-queue.ts`. |
| `CALL_CONCURRENCY_LIMIT` | Legacy concurrency alias | Optional | Prefer the new name | Not listed | Same file. |
| `VAPI_ASSISTANT_ID` | Read by a follow-up test, not by `startOutboundCall` | No | No | Not required | The live path builds a transient assistant. |
| `CALLING_ENABLED` | Deployment default in `lib/privacy/config.ts` | Optional | Decide explicitly | Not in `.env.example` and not in the local key set | The live dial path uses `business.callingEnabled`, not this flag. |
| `CALL_RECORDING_ENABLED` | Compliance default | Optional | Decide with counsel | Not configured in `.env.example` | Not injected into the spoken prompt today. |
| `CALL_RECORDING_DISCLOSURE_ENABLED` | Compliance default | Optional | Decide with counsel | Not configured | `buildCallOpeningDisclosures` is unused. |
| `CALL_RECORDING_DISCLOSURE_TEXT` | Disclosure copy | Optional | Required if you disclose by config | Not configured | Same. |
| `AI_DISCLOSURE_ENABLED` | Compliance default | Optional | Decide with counsel | Not configured | The prompt hard-codes an AI admission instead. |
| `AI_DISCLOSURE_TEXT` | Disclosure copy | Optional | Optional | Not configured | Unused by the telephony prompt. |
| `OPT_OUT_ENABLED` | Compliance default | Optional | Should be on for commercial calls | Not configured | Live opt-out is the webhook `doNotCall` flag only. |
| `MAX_CALL_ATTEMPTS` | Compliance default | Optional | Set a cap | Not configured | Campaigns store their own `maxAttempts`. |
| `CALLING_WINDOW_START` | Compliance default | Optional | 09:00 IST is the safer floor for India | Not configured | Not applied on manual or campaign dials. |
| `CALLING_WINDOW_END` | Compliance default | Optional | 21:00 IST | Not configured | Same. |
| `DATA_RETENTION_DAYS` | Retention default | Optional | Set after legal review | Not configured | `runRetentionJob` is unwired. |
| `TRANSCRIPT_RETENTION_DAYS` | Retention default | Optional | Set after legal review | Not configured | Same. |
| `RECORDING_RETENTION_DAYS` | Retention default | Optional | Set after legal review | Not configured | Same. |
| `LOG_RETENTION_DAYS` | Retention default | Optional | Set after legal review | Not configured | Same. |
| `NODE_ENV` | Framework mode | Set by the tool | `production` | Set by the runtime | `instrumentation.ts` checks secrets only in production. |
| `TEST_BASE_URL` | Base URL for HTTP security tests | Only for those tests | Must not be production | Not required to boot | Those tests also write MongoDB. Do not run them against `callai`. |

`instrumentation.ts` refuses to boot in production when `AUTH_SECRET` is shorter than 32 characters or `MONGODB_URI` is empty. It does not check Razorpay, Vapi, SMTP, or `CRON_SECRET`.

---

## F. External Services

| Service | What the code expects | Configuration status | Missing work |
|---|---|---|---|
| MongoDB Atlas (or any MongoDB host) | `MONGODB_URI` database, Mongoose models | A URI is SET locally. The database name in the incident is `callai`. Contents were not read. | Isolated recovery, backups, a confirmed index build, a separate database for tests, and a new production database that is not the damaged one until recovery is signed off. |
| Vapi | Outbound `POST https://api.vapi.ai/call`, webhook to `{APP_URL}/api/webhooks/vapi`, browser SDK `@vapi-ai/web` | API key, org id, and phone-number id are SET. Server URL override is ABSENT, so webhooks use `APP_URL`. | An Indian-capable number, geo permission, credits, a stable HTTPS webhook, a Hindi transcriber and voice, and one successful test call on a staging number. Not done in this audit. |
| Razorpay | Subscriptions API, Checkout.js, webhook `POST /api/webhooks/razorpay` | Test-mode key prefix. Secret, webhook secret, and both plan ids are SET. | Live mode on a different host. Confirm plan amount, currency INR, and monthly period. Subscribe the webhook to activated, charged, cancelled, completed, halted, updated, and payment failed. Add refund handling. No payment was made. |
| SMTP provider | Nodemailer in `lib/email/resend.ts` | Host, user, password, from, port, and secure flag are SET. | Prove delivery on staging. Add payment and support mail only after templates exist. The diagnostic recipient is unset, which is appropriate. |
| Hosting | `next build` / `next start` or a Node host | No Dockerfile, Vercel config, or CI | Choose a host, set production env vars, run a build that cannot see the damaged database, and document rollback. Build was not run here. |
| Domain and DNS | `APP_URL` must be the public origin | Local `APP_URL` is an HTTPS tunnel | Buy and attach the production domain, HTTPS, and the Razorpay and Vapi webhook URLs on that domain. |
| Monitoring | Console JSON logs and a static health route | No vendor is integrated | Error tracking, uptime checks against a real readiness route, and alerts on webhook failures. |
| File storage | Not used | Not applicable | Recordings remain at Vapi. If you later store uploads, add a private bucket with size and type checks. |
| OpenAI | Optional summaries | Key ABSENT | Either add a key or remove summary promises from the Growth plan feature list. |

What is still required for a real Indian outbound call, beyond code:

- A Vapi phone number whose underlying carrier can originate calls to Indian mobiles, with the correct geo permission and prepaid balance.
- `VAPI_PHONE_NUMBER_ID` set to that number’s UUID. The code checks the UUID shape only.
- A public HTTPS `APP_URL` that Vapi can reach. A laptop tunnel is not a launch URL.
- `AUTH_SECRET` set, or webhook updates, opt-out, and appointment tools are rejected.
- A transcriber and voice selected for Hindi and Hinglish. The assistant payload does not set them.
- Calling consent, DND/NDNC handling, and the 09:00–21:00 IST window on the dial path. These are not enforced today.
- Telecom and DLT obligations confirmed with the carrier and with counsel. The repository has no DLT sender id, template, or principal-entity fields.

---

## G. Safe Launch Roadmap

Do not start these stages until you approve them. Do not point any stage at the current `callai` database except read-only work inside an isolated copy.

### Stage 1: Database recovery and integrity

- **Tasks.** Take a fresh snapshot or dump of the current database and store it as evidence. Restore that dump into a new database such as `callai-recovery`, on a different user. Inventory collection counts. List businesses whose `ownerId` is missing from `users`, and subscriptions whose `businessId` is missing from `businesses`. Reconstruct users only from a prior backup or from proof you already hold. Do not invent Razorpay subscription ids. Do not `mongorestore` over `callai`. Decide whether the application will later use a new database name.
- **Dependencies.** Atlas backup access. No application deploy.
- **Files.** `lib/models/mongoose.ts`, `lib/mongo-prisma.ts` (`CASCADES`), `lib/mongodb.ts`.
- **Acceptance.** A written inventory. Orphan counts known. A restored copy that is not the live database. The original database left unchanged.
- **Safe test.** All queries use the recovery connection string. The application `MONGODB_URI` stays on the old database until you explicitly switch.

### Stage 2: Critical security fixes

- **Tasks.** Isolate tests from `callai`. Upgrade mongoose, the MongoDB driver, and zod on a branch. Require captured payments. Unique-index provider subscription ids. Stop treating `TRIALING` with a null end date as paid. Enforce the shared call gate. Persist call duration from the webhook. Rate-limit auth using a trusted IP. Remove or lock dead billing route files.
- **Dependencies.** Stage 1 inventory, so you know you are not testing on damaged data.
- **Files.** `lib/billing/razorpay/verification.ts`, `lib/billing/usage.ts`, `lib/telephony/sync.ts`, `lib/calls/start-call.ts`, `lib/campaigns/queue.ts`, `lib/security/request.ts`, `package.json`.
- **Acceptance.** Isolated tests cover duration, consent, and payment status. `npm test` refuses the `callai` database name.
- **Safe test.** Local MongoDB only.

### Stage 3: Core SaaS functionality

- **Tasks.** Publish privacy, terms, and refund pages that match the product. Fix footer links and the error-boundary `reset` prop. Show the same prices on the home page and in checkout. Add account deletion and a retention job. Make manual and CSV lead phones share one unique rule. Add a server-side contact form. Rename `useLeadCapacity` so it is not a React hook.
- **Dependencies.** Stage 2 so deletion and imports cannot cross tenants.
- **Files.** `app/contact/page.tsx`, `app/support/page.tsx`, `component/Footer.jsx`, `component/PricingSection.tsx`, `lib/privacy/deletion.ts`, `lib/leads/csv-import.ts`, `app/dashboard/*/error.tsx`.
- **Acceptance.** Legal URLs return 200 with the approved text. Duplicate phones are rejected. A fixture account can be deleted without touching another business.
- **Safe test.** Staging database. Browser pass of public pages and one dashboard flow.

### Stage 4: AI calling verification

- **Tasks.** Set transcriber and voice for Hindi and Hinglish. Fence knowledge and notes. Ignore stale webhook statuses. Close the double-dial race. Place calls only to numbers you own, on staging, inside the IST window, with disclosure in the first message.
- **Dependencies.** Stage 2 call gate and duration fix. A Vapi test number.
- **Files.** `lib/telephony/providers/vapi.ts`, `lib/agents/prompt.ts`, `lib/telephony/sync.ts`, `lib/calls/start-call.ts`.
- **Acceptance.** One completed staging call stores duration, transcript, outcome, and the correct minute total. A do-not-call lead is not dialed. A second click does not create a second call.
- **Safe test.** Staging Vapi project and staging database. No campaign against customer numbers.

### Stage 5: Razorpay live billing readiness

- **Tasks.** Separate test and live env files. Confirm plan amount, interval, and currency. Handle refund, failure, pause, expiry, and customer cancel. Make period dates come from Razorpay. Store payment ids. Decide the 12-cycle cap. Add a receipt or a link to Razorpay’s receipt. Reconcile a missed webhook without granting access from the browser callback alone.
- **Dependencies.** Stage 1, so subscription rows are not rebuilt by guesswork. Stage 3 refund policy text.
- **Files.** `lib/billing/checkout-service.ts`, `lib/billing/razorpay/webhook-handler.ts`, `app/api/billing/verify/route.ts`, `app/dashboard/billing/page.tsx`.
- **Acceptance.** In test mode, a captured payment activates, a failed payment does not, a refund removes or shortens access according to the policy, and a replayed event id does not double-extend the period.
- **Safe test.** Razorpay test mode and the test webhook secret. No live charge until Stage 8.

### Stage 6: Legal and compliance readiness

- **Tasks.** Have counsel confirm DPDP notice, purpose, retention, and erasure. Confirm whether these voice calls are commercial communications under TRAI rules and whether DLT registration, consent templates, and a specific telecom provider are required for the chosen Vapi carrier. Implement only the controls counsel confirms, on top of the technical gate from Stage 2. Publish the business legal name, address, and grievance contact.
- **Dependencies.** Stages 3 and 4, so the policy describes real behavior.
- **Files.** Policy pages, `lib/privacy/config.ts`, `lib/calling/compliance.ts`.
- **Acceptance.** A written sign-off that separates product behavior from legal advice. The spoken script matches the policy.
- **Safe test.** Read the staging script and the policy side by side. Do not treat this audit as legal advice.

### Stage 7: Production infrastructure

- **Tasks.** Production host, domain, HTTPS, DNS, production env vars, backup schedule, a readiness route, error monitoring, log redaction, a cron with a long `CRON_SECRET`, and a rollback step. Get `tsc` and `next build` green in CI. CI must use a dummy database URL.
- **Dependencies.** Stages 1–6 for a real launch. A staging host can be built earlier.
- **Files.** `next.config.ts`, `instrumentation.ts`, `app/api/monitoring/route.ts`, `proxy.ts`. There is no CI config to edit until one is added.
- **Acceptance.** Production build artifact exists. Readiness fails when the database is unreachable. Secrets are not in the client bundle. Backups run on the production database after it exists.
- **Safe test.** Build with environment variables that do not point at `callai`.

### Stage 8: Staging verification

- **Tasks.** Full pass on the staging domain: register, reset password, import a CSV, place one test call, finish a test-mode subscription, receive a test webhook, hit a minute cap, and confirm a second business cannot read the first.
- **Dependencies.** Stages 2–7 on the staging environment.
- **Files.** The staging env file, not the production database.
- **Acceptance.** A checklist with the date, the staging URL, and the result of each step. No step uses the damaged database.
- **Safe test.** Staging only.

### Stage 9: Controlled pilot launch

- **Tasks.** One or two coaching institutes, live Razorpay only after Stage 5 and Stage 8 pass, a cap on concurrent calls, a human able to pause calling, and a daily reconciliation of minutes and subscriptions.
- **Dependencies.** Stages 1–8. Legal sign-off for the pilot script.
- **Files.** Operational runbook, not a new feature list.
- **Acceptance.** Pilot customers can log in, see only their data, place consented calls inside allowed hours, and get a receipt for a live payment. You can disable calling without a deploy.
- **Safe test.** Monitor webhook failures and minute totals for the pilot businesses only.

### Stage 10: Public launch

- **Tasks.** Open registration on the production domain only after the pilot has no P0 or P1 defects. Keep test keys off this host.
- **Dependencies.** Stage 9.
- **Acceptance.** The decision in section H can be moved only with new evidence from Stages 8 and 9.
- **Safe test.** The staging suite from Stage 8, repeated against production configuration in a maintenance window before DNS cutover.

---

## H. Final Decision

**NOT READY FOR PRODUCTION**

Evidence:

- The database named `callai` has already lost users and subscriptions. Recovery was not performed and must not be improvised on the live database.
- Privacy, terms, and refund pages are public drafts. They are not legally approved, and the business placeholders are empty.
- The 13 December check stores billed minutes from call duration on the isolated test database. That behavior was not rechecked against live Vapi traffic.
- Consent, the IST window, and do-not-call are enforced in `startOutboundCallForBusiness`, which is the manual, campaign, and follow-up dial path. Recording stays off in the outbound payload. The Vapi dashboard recording switches were not changed or read.
- Razorpay in the local environment is test mode. Refunds do not revoke access. There is no scheduler and no stable production domain.
- `npx tsc --noEmit` with a 2 GB heap exited 0 on 13 December 2026. `npx next build` also completed later that day, with `MONGODB_URI` pointed at an unused local address. `npm test` was not run, because it can write to the `callai` database. The isolated tests listed above did run.
- Security headers, session cookies, tenant checks in the API routes, webhook signatures, and the plan numbers in code are real and should be kept. They do not outweigh the blockers above.

This audit does not authorize implementation. Wait for approval before changing code, configuration, or data.

---

## Appendix: Architecture (evidence)

### Stack

- Next.js 16.4.6, React 19.2.8, TypeScript 5, Tailwind 4, ESLint 9.
- Runtime data access is `export const prisma` in `lib/db.ts`, which is a `MongoPrisma` adapter over Mongoose 9.11.2. `prisma/schema.prisma` uses SQLite (`provider = "sqlite"`, `DATABASE_URL`). `npm run db:migrate` runs `prisma migrate dev` against that SQLite file. Those migrations do not create the MongoDB collections.
- Auth is a 7-day HS256 JWT in cookie `callai_session` (`lib/auth/session.ts`): `httpOnly`, `sameSite: "lax"`, `secure` when `NODE_ENV` is production. Password hashing is bcrypt cost 12 (`lib/auth/password.ts`). Logout and password reset increment `User.sessionVersion`.
- Request gate is `proxy.ts`. Next.js 16 uses this file instead of `middleware.ts` (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md`).
- One user owns one or more businesses. The session stores one `businessId`, chosen as the oldest business at login. Server code loads the business with `id` plus `ownerId`. Searches did not find a client-supplied `businessId` used for authorization.
- Telephony is Vapi only (`lib/telephony/index.ts`). Twilio and Exotel are not implemented.
- Payments are Razorpay subscriptions (`lib/billing/`).
- Mail is Nodemailer. The file name `lib/email/resend.ts` is historical.
- Jobs are two HTTP routes. There is no in-process scheduler.
- Webhooks: Vapi call routes check `x-signature` (Stage 5.2) and then the per-call HMAC of `AUTH_SECRET` and `call-webhook:<callId>` (`lib/telephony/webhook-auth.ts`). Appointment tools use a different purpose string. Razorpay uses `RAZORPAY_WEBHOOK_SECRET` over the raw body. The live Vapi credential was not confirmed.
- Uploads: none. Knowledge is text. Recordings are remote URLs fetched with the Vapi key.
- Logging: console JSON. No external error product.
- Deployment files: none. `allowedDevOrigins` in `next.config.ts` includes a specific ngrok host.

### Collections declared in Mongoose

`users`, `businesses`, `business_knowledge`, `agents`, `leads`, `calls`, `call_results`, `appointments`, `campaigns`, `campaign_leads`, `follow_ups`, `subscriptions`, `billing_usage`, `privacy_audit_events`, `rate_limits`, plus checkout locks, usage holds, browser voice tests, and Razorpay webhook event documents declared beside the billing code. Whether those indexes exist in Atlas was **NOT VERIFIED**. `createIndexes()` is called for checkout locks and usage holds, not as a general migration.

### Tenant isolation result from code review

No API route was found that loads a lead, call, agent, campaign, appointment, or knowledge row by id without also requiring the session business. Webhook routes load a call and then require the token for that call id. This is code inspection, not a live penetration test. Writes often re-check ownership and then update by id alone. That is safe while ids are globally unique. It is weaker than including `businessId` in the write filter (`updateCampaign` and `markCampaignReady` in `lib/campaigns/lifecycle.ts`).

### What was deliberately not done

- No MongoDB connection or query.
- No `npm test`, no `npm run test:security`, no `scripts/test-razorpay.ts`, no `scripts/verify-razorpay-plans.ts`, no `scripts/dry-run-sqlite-to-mongodb.ts`.
- No `next build` and no deploy.
- No emails, payments, webhooks, or phone calls.
- Typecheck was attempted and failed out of memory. ESLint was run and failed as recorded in P1-14. `npm audit` was run and was not followed by an upgrade.
