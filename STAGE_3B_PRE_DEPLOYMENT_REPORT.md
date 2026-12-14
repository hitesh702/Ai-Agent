# Stage 3B — Pre-deployment security and branding

Local cleanup and verification on 14 December 2026. Nothing was committed, pushed, or deployed. `.env` was not opened or modified. `MONGODB_URI` in `.env` was not changed. MongoDB was not contacted. Database-dependent tests were not run. Git history was not rewritten.

## Decision

**PASS** for this working tree.

Do not deploy yet. `origin/main` is still commit `9c1e8f6`, which does not contain this tree and does not require the database name `smartcall_production`. Shipping waits on your approval to commit and push.

## Files changed in this stage

Customer-facing brand text now says Smartcall. Internal names were left as they are.

| Area | Files |
| --- | --- |
| Metadata | `app/layout.tsx` (`metadataBase` is `https://smartcall.in`) |
| Landing and marketing | `component/Navbar.tsx`, `component/Footer.jsx`, `component/HeroSection.tsx`, `component/FAQSection.tsx`, `component/HowItWorks.tsx`, `component/CoachingSection.tsx`, `component/CallPreview.tsx`, `component/DashboardPreview.tsx`, `app/(public)/howItWork/page.tsx` |
| Auth and dashboard | `app/login/page.tsx`, `app/register/page.tsx`, `app/forgot-password/page.tsx`, `app/reset-password/page.tsx`, `app/verify-email/page.tsx`, `app/onboarding/business/page.tsx`, `component/AuthForms.tsx`, `component/DashboardShell.tsx` |
| Support, contact, legal drafts | `app/support/page.tsx`, `app/contact/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/refund/page.tsx`, `component/legal/LegalDocument.tsx` |
| Checkout and voice copy | `component/billing/SubscriptionButton.tsx`, `lib/billing/checkout-service.ts`, `lib/billing/checkout/route.ts`, `lib/ai/system-prompt.ts`, `lib/ai/summarize-call.ts`, `app/api/test-email/route.ts` |
| Production guards | `instrumentation.ts`, `lib/billing/razorpay/client.ts`, `lib/billing/razorpay.ts` |
| Git ignore | `.gitignore` |

Email templates in `lib/email/templates.ts` already said Smartcall. Loading and error pages do not use the CallAI name. The pricing section uses plan names only and had no CallAI string. Legal pages are still marked draft. No legal entity or street address was added. The public contact address on those pages remains `info@smartcall.in`.

Not renamed, on purpose:

- Session cookie `callai_session`
- Webhook header and metadata names such as `x-callai-webhook-token` and `callaiCallId`
- Database name `callai` in the production blocklist
- Collection names
- TypeScript identifiers `CallAIOutcome`, `CallAISystemPromptOptions`, and `buildCallAISystemPrompt`
- API route paths

## Security findings

### Git

`main` and `origin/main` are both `9c1e8f6`. Ahead 0, behind 0. The production work, including this stage, is uncommitted (modified, deleted, and untracked files).

`.gitignore` already ignored `.env` and its local, production, staging, and test variants, `*.pem`, `*.db`, and `prisma/dev.db*`. It now also ignores sqlite files, SQL dumps, `backups/`, `dump/`, `*.log`, `logs/`, private key names, `*.p12`, `*.pfx`, and `credentials.json`.

`git check-ignore` matches `.env`, `.env.local`, `.env.production`, `prisma/dev.db`, `backup.db`, `backups/x.sql`, `id_rsa`, `secrets.pem`, `app.log`, `dump/a.dump`, and `credentials.json`.

The only tracked env file is `.env.example`. Its MongoDB URI uses `USER:PASSWORD` and `CLUSTER`. `SMTP_USER` and `SMTP_PASS` are empty. No `.db`, `.pem`, or `node_modules` path is tracked on `HEAD`.

### History

Searched without printing values. No commit adds `.env`, a `.pem`, or a `.db` file. `mongodb+srv://` in history is the placeholder in `.env.example` plus the bare scheme text in a doc. `rzp_live_` and `rzp_test_` in `scripts/test-razorpay.ts` have empty suffixes. `AKIA` hits in two old commits are inside a Vite bundle that was committed under `frontend/node_modules`; they are not shaped like AWS access keys, and that path is not on `HEAD`. No `sk_live_` Stripe key, private key block, or `SMTP_PASS=` value is in history.

### Credentials requiring rotation

**None found in tracked files or Git history.**

`.env` exists on disk, is ignored, and was not read. This scan cannot say whether a secret was pasted somewhere outside the repository. A short `sk_live_` string in `lib/telephony/vapi-start.test.ts` is 19 characters and is a test fixture, not a provider key.

### Browser exposure

No `NEXT_PUBLIC_` secret, key, token, or database variable is defined. Checkout returns the Razorpay key id to the browser, which Razorpay’s checkout script requires. The key secret stays in `getRazorpayClient()` and is not part of that response. Production now refuses a key id that does not start with `rzp_test_`, so a live key id cannot be sent to the browser while `NODE_ENV` is `production`.

### Diagnostics

`GET /api/mongodb-ts` and `POST /api/test-email` stay off in production unless the matching flag is exactly `true`, the caller sends a valid `x-cron-secret`, and a business session exists. Those flags were not turned on. `GET /api/monitoring` is the public health ping. It returns `up` or `down` and does not return the URI.

### Database guard

`productionStartupDatabaseError()` accepts only `smartcall_production`. `callai` and every other name are refused. `instrumentation.ts` and `connectMongoDB()` both use that check in production, outside the build phase. This code is in the working tree. It is not on `origin/main`.

### Render port, Node, scripts

`package.json` `build` is `next build`. `start` is `next start`. There is no custom server and no hardcoded port. `next start` listens on Render’s `PORT`.

Next.js 16.4.6 requires Node `>=20.9.0`. These checks ran on Node **v24.18.0**. Set `NODE_VERSION=22` on Render, or leave a current 22 or 24 runtime. Do not use Node 18.

### Razorpay

Live mode is not enabled. In production, `instrumentation.ts`, `lib/billing/razorpay/client.ts`, and `lib/billing/razorpay.ts` throw if `RAZORPAY_KEY_ID` is set and does not start with `rzp_test_`. The error does not include the key. An empty key id still fails closed at checkout, because the client requires the variable, and it does not fall through to a live key.

## Branding changes

Public copy uses **Smartcall**, **https://smartcall.in**, and **info@smartcall.in**.

The Razorpay checkout display name and the subscription note `product` are `Smartcall`. Webhook matching uses `businessId` and `attemptId`, not the old product string.

The default spoken agent name and the summary prompt say Smartcall. The diagnostic test-email subject says Smartcall. That route is still disabled unless diagnostics are explicitly enabled.

## Test results

Command: `npm test`, with `MONGODB_URI` set in the process to `mongodb://127.0.0.1:9/smartcall_production` so a stray connect could not open a real database. The first sandbox run failed before any test with `EPERM` on a tsx pipe. The same command outside the sandbox completed.

| Result | Count |
| --- | --- |
| Pass | 146 |
| Fail | 0 |
| Suites | 40 |
| Duration | 7.2s |

`test:integration` was not run. That script uses a real database.

## Build results

Command: `npm run build` with a 2048 MB heap. For that process only, `MONGODB_URI` was `mongodb://127.0.0.1:9/smartcall_production` (unreachable port, required database name). `DATABASE_URL` was `file:./dev.db`. Razorpay was a `rzp_test_` placeholder. The `.env` file was not edited. Next.js reported that it loaded `.env`, and the process environment override is what kept the database URI off the real cluster.

| Step | Result |
| --- | --- |
| Compile | Success in 5.2s |
| TypeScript during build | Success in 18.1s |
| Static pages | 74/74 generated |
| Exit code | 0 |
| Memory error | None |

`npx tsc --noEmit --incremental false` with the same 2048 MB heap exited 0 in 16.8s. `npm run lint` (ESLint 9.39.5) exited 0 with no findings.

The build did not print a connection to Atlas and did not fail on a database timeout. Pages that need the database are dynamic (`ƒ` in the route list).

## Remaining blockers

1. This tree is not on GitHub. Deploying `origin/main` would ship the old app and would not enforce `smartcall_production`.
2. Render is not created. Use a paid instance with at least 2 GB RAM so Hostinger port 465 is allowed. Free instances block that port.
3. Atlas still needs an empty `smartcall_production` database, a user limited to that database, and network access for Render’s outbound addresses. This stage did not connect.
4. `APP_URL` on Render must be the host that is actually serving. Use the `onrender.com` HTTPS origin until `smartcall.in` DNS points at Render.
5. Customer-facing CallAI strings in this tree are updated. Comments and internal identifiers still say CallAI. That is intentional.

## Files recommended for the future commit

Include the application source, tests, `package.json`, `package-lock.json`, `.gitignore`, `.env.example`, and the stage reports if you want them in the repo.

Do not add `.env`, any `.env.local` or `.env.production`, database files, `backups/`, dumps, logs, or private keys. Those are ignored. Do not commit `node_modules` or `.next`.

## Approval stop

No commit and no push were made. Waiting for approval before anything is sent to GitHub.
