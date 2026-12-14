# CallAI — Complete Project Report

Inspection date: 20 November 2026.

This report describes the CallAI repository as it exists in source. It was produced by reading application code, configuration, tests, and the Prisma schema. No application code, schemas, dependencies, or environment files were changed.

Statements are limited to what the source shows. Where a behavior depends on a live provider, a running server, or a database, that limit is stated. No secret values, connection strings, or customer records are included.

---

## 1. Project overview

### Name and purpose

**CallAI** is a multi-tenant SaaS application for businesses that want an AI voice agent to call leads, qualify them, and record the outcome.

The product is aimed at a single business owner per account. The knowledge base, sample copy, and call-analysis prompts are written for coaching and admissions use (courses, fees, batches, counselling, demos). The data model itself is not limited to that industry: a business stores its own name, knowledge, agents, and leads.

### Problem it addresses

A business collects phone leads and needs outbound calls, a consistent script, a record of interest, follow-ups, and booked appointments, without a human dialing every number. CallAI stores the business profile and leads, places the call through a telephony provider, and writes status, transcript, summary, follow-up, and appointment data back into that business’s account.

### Core capabilities present in code

- Account registration, login, logout, and password reset.
- One business profile per signed-in session, with calling hours and disclosure settings.
- AI agent configuration (language, voice id, objective, system prompt).
- Business knowledge the agent is allowed to say.
- Lead list, create, edit, delete, status, follow-up fields, CSV import, and do-not-call.
- Outbound call start, call history, transcript, recording proxy, and AI summary.
- Campaigns with draft, ready, start, pause, resume, and a queue.
- Appointments with slot rules and in-call booking tools.
- Follow-up jobs that can place later calls.
- Analytics counts for a date range.
- Razorpay checkout for Starter and Growth, plus usage limits enforced before a call.
- Marketing pages: home and “How it works”.

### Current development status

The application is a working codebase with real persistence, auth, and provider integrations, not a UI prototype. It is **not production-complete** for paying customers. The overview dashboard renders fixed sample numbers. Razorpay subscription webhooks are not connected to the database. There is no team model, no in-app live call audio, and no external error-monitoring service. Several libraries (privacy deletion, retention, an alternate system prompt) exist without a page or scheduled job that calls them.

### Architecture

```mermaid
flowchart LR
  Browser[Browser]
  Next[Next.js App Router]
  Proxy[proxy.ts session and CSRF gate]
  API[Route handlers and server actions]
  Data[MongoPrisma compatibility layer]
  Mongo[(MongoDB via Mongoose)]
  Vapi[Vapi voice platform]
  OpenAI[OpenAI summaries]
  Razorpay[Razorpay Checkout]
  Resend[Resend email]

  Browser --> Proxy --> Next
  Next --> API
  API --> Data --> Mongo
  API --> Vapi
  API --> OpenAI
  API --> Razorpay
  API --> Resend
  Vapi -->|webhooks| API
```

Request path for a normal dashboard page:

1. `proxy.ts` checks the session cookie on protected paths and blocks cross-site API writes.
2. The dashboard layout and the page call `getCurrentWorkspace()`, which loads the business only if `Business.ownerId` matches the session user.
3. Pages and route handlers query MongoDB through `prisma` in `lib/db.ts`. That export is a Mongoose-backed client (`MongoPrisma`), not a live Prisma SQLite connection.
4. Outbound calls are created in MongoDB, then sent to Vapi. Vapi runs the spoken conversation. CallAI receives webhooks and, after the call, may ask OpenAI for a structured summary.

There is no separate worker process in the repository. Follow-ups and campaigns run inside HTTP handlers, including the call webhook.

---

## 2. Technology stack

Versions below are the packages installed in `node_modules` at inspection time. `package.json` declares the same packages with ranges, except React, which is pinned.

| Technology | Installed version | Role |
|---|---|---|
| Next.js | 16.3.8 | App Router UI, route handlers, server actions, `after()` for deferred summaries. |
| React / React DOM | 19.2.8 | UI. Most dashboard pages are server components. Interactive screens are client components under `component/`. |
| TypeScript | 5.9.3 | Strict mode (`strict: true` in `tsconfig.json`). |
| Node.js | Not pinned | `@types/node` is `^20`. There is no `engines` field. A specific Node version was not verified by running the app. |
| Tailwind CSS | 4 (`tailwindcss`, `@tailwindcss/postcss`) | Utility CSS. Feature screens also use hand-written CSS files. |
| MongoDB | Atlas-style URI expected | Runtime database. The driver is Mongoose’s MongoDB driver. |
| Mongoose | 9.11.2 | Schemas, indexes, and queries. |
| Prisma | 6.19.3 (`prisma` and `@prisma/client`) | Schema, generated TypeScript types, and SQLite migrations. **Runtime queries do not use the Prisma engine.** |
| jose | 6.2.12 | HS256 session JWT stored in an httpOnly cookie. |
| bcryptjs | 3.0.3 | Password hashing, 12 rounds. |
| zod | 4.6.5 | Request and domain validation. |
| razorpay | 2.9.8 | Subscription create, fetch, and cancel. |
| dotenv | 17.4.2 | Loaded by the Mongo helper if `MONGODB_URI` is missing from the process environment. |

### Where each integration is used

- **Authentication.** `jose` signs `callai_session`. `bcryptjs` hashes passwords. There is no third-party login (no Google or magic link). `authProviderId` exists on the user schema and is unused by the register flow.
- **AI on the live call.** Vapi is configured with OpenAI `gpt-4o` as the assistant model and ElevenLabs as the voice (`voiceId` from the agent, default `sarah`). That request is made by Vapi, not by CallAI’s server, using CallAI’s Vapi API key.
- **AI after the call.** `lib/ai/summarize-call.ts` calls `https://api.openai.com/v1/chat/completions` with `OPENAI_API_KEY`. The model defaults to `gpt-4o-mini` unless `OPENAI_SUMMARY_MODEL` is set. Timeout is 20 seconds. If the key is absent, summary generation is skipped.
- **Voice.** `lib/telephony/providers/vapi.ts` is the only provider. `TELEPHONY_PROVIDER` defaults to `vapi`. The file comment mentions Twilio or Exotel as future providers; no implementation exists.
- **Payments.** Razorpay Subscriptions for Starter and Growth. The browser loads Razorpay Checkout. The server verifies the checkout signature.
- **Email.** Resend, used for password reset and for `POST /api/test-email`.
- **Other.** No chart library, no Redis, no queue product, no Sentry or similar SDK.

---

## 3. Folder structure

The UI folder is `component/` (singular). There is no top-level `components/` or `models/` directory. Models live in `lib/models/`.

### `app/`

Next.js App Router.

- `app/layout.tsx` — root layout and Plus Jakarta Sans.
- `app/(public)/page.tsx` — marketing home.
- `app/(public)/howItWork/page.tsx` — marketing “how it works” page.
- `app/login`, `register`, `forgot-password`, `reset-password` — auth screens.
- `app/onboarding/business/page.tsx` — business profile form after an account already exists.
- `app/dashboard/` — authenticated product. Layout loads the signed-in user and business into `DashboardShell`.
- `app/leads`, `calls`, `agents`, `knowledge`, `campaigns`, `appointments`, `analytics`, `settings`, `billing` — redirects into `/dashboard/...`.
- `app/api/` — route handlers (inventory in section 5).
- `globals.css`, `landing.css`, and feature CSS colocated with pages.

### `component/`

Client and server UI: auth forms, dashboard shell, lead management, campaign and appointment forms, analytics filters, billing checkout button, marketing sections.

`component/dashboard/mock-data.ts` supplies the overview numbers. It is not a placeholder comment left beside a real query. `app/dashboard/page.tsx` renders it directly.

### `lib/`

Application logic.

| Path | Responsibility |
|---|---|
| `lib/db.ts` | Exports `prisma`, a cached `MongoPrisma` instance typed as `PrismaClient`. |
| `lib/mongodb.ts` | One shared `mongoose.connect` promise on `globalThis`. |
| `lib/mongo-prisma.ts` | Prisma-like `findMany` / `create` / `update` / `count` implemented with Mongoose. |
| `lib/models/mongoose.ts` | Mongoose schemas, indexes, collection names. |
| `lib/models/enums.ts` | Status enums used by application code. |
| `lib/models/types.ts` | Document types. |
| `lib/models/prisma-client.ts` | Re-exports enums and a local error class for code that imports `@/lib/models/prisma-client`. |
| `lib/auth/` | Password, session, login/register/logout, tenant lookup, password reset. |
| `lib/api/http.ts` | JSON helpers, Zod body parsing, 100 KB body cap, `requireApiBusiness`, cron-secret check. |
| `lib/api/schemas.ts` | Zod schemas for API bodies. |
| `lib/security/` | Rate limit, CSRF helpers, redacted security logs, security tests. |
| `lib/telephony/` | Vapi provider, webhook verification, snapshot sync. |
| `lib/ai/` | Summary pipeline, a local conversation demo, and an unused prompt builder. `lead-qualification.ts` is empty. |
| `lib/agents/` | Agent CRUD actions and the system prompt actually sent to Vapi. |
| `lib/knowledge/` | Knowledge CRUD and fixed categories. |
| `lib/leads/` | Lead actions and CSV import. |
| `lib/calls/` | Start-call orchestration, refresh-from-provider, recording path rewrite. |
| `lib/campaigns/` | Lifecycle and queue. |
| `lib/followups/` | Scheduling, validation, and the due-job processor. |
| `lib/appointments/` | Slot booking and Vapi tool webhook handler. |
| `lib/analytics/` | Date-range metrics. |
| `lib/billing/` | Plan catalog, usage, Razorpay client. Includes route files that Next.js does not serve (see section 9). |
| `lib/privacy/` | Opt-out, deletion, retention, audit helpers. Not mounted on a route or page. |
| `lib/logging/` | Logger and health helper. Imported only by `GET /api/monitoring`. |
| `lib/email/resend.ts` | Nodemailer SMTP. The filename is historical; the Resend API is not used. |
| `lib/workspace.ts` | Page-level “must be signed in and own this business” helper. |

### `prisma/`

`schema.prisma` datasource is **SQLite** (`DATABASE_URL`). Migrations under `prisma/migrations/` are SQLite SQL. `.env.example` states that application runtime does not use `DATABASE_URL`. The schema remains the type source for `@prisma/client` enums and models. Runtime rows are written to MongoDB collections named in the Mongoose schemas (`users`, `businesses`, `leads`, `calls`, and so on).

### `proxy.ts`

Project root. Session gate and CSRF check for API writes. There is no `middleware.ts`.

This file was not observed under a running server during this inspection, so live enforcement was not executed. The source is the only request interceptor in the repo, and `app/api/auth/session-expired/route.ts` refers to it by name.

### `scripts/`

- `dry-run-sqlite-to-mongodb.ts` — migration dry run from SQLite to MongoDB.
- `verify-razorpay-plans.ts` and `test-razorpay.ts` — operator scripts that talk to Razorpay. They are not part of `npm test`.

### `tests/`

`tests/security/` holds HTTP-level security and tenant-isolation tests. More tests live next to features under `lib/**/*.test.ts`.

### Configuration

`package.json`, `package-lock.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `prisma.config.ts`, `.env.example`.

`next.config.ts` sets security headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`, Referrer-Policy, Permissions-Policy, and HSTS in production) and `Cache-Control: no-store` on `/api/*`.

---

## 4. Application pages

Only routes with a `page.tsx` are listed. Alias routes that immediately `redirect()` are listed once, under aliases.

### Public

| Page | Purpose | Data | Status |
|---|---|---|---|
| `/` | Marketing home: hero, how it works, industries, features, pricing section, FAQ. | No database. Static sections plus `FAQSection` and `Navbar` client components. | Implemented as marketing content. Pricing on this page was not compared line-by-line with `lib/billing/plans.ts` during this pass. |
| `/howItWork` | Long-form product explanation. | No database. | Implemented. |
| `/login` | Email and password sign-in. | `POST /api/auth/login` via `AuthForms` / server actions in `lib/auth/actions.ts`. | Implemented. |
| `/register` | Name, email, password, business name. Creates user and business, then sets the session. | `POST /api/auth/register`. | Implemented. |
| `/forgot-password` | Asks for email. Always shows the same success copy if the account lookup finishes. | `POST /api/auth/forgot-password`. Nodemailer SMTP. | Implemented. Depends on `APP_URL`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, and `EMAIL_FROM`. Missing SMTP settings discard the token and still return that same copy. |
| `/reset-password` | Sets a new password from a token query parameter. | `POST /api/auth/reset-password`. | Implemented. Token is stored only as a SHA-256 hash, 30-minute expiry. |

### Onboarding

| Page | Purpose | Data | Status |
|---|---|---|---|
| `/onboarding/business` | Edit the business created at registration (phone, website, calling window, disclosures). | `getCurrentWorkspace()` then `BusinessForm`. | Implemented as a form. Nothing in the inspected pages forces a new user to open it before the dashboard. |

### Dashboard

All of these require a session. Data access goes through `getCurrentWorkspace()` and then Mongoose. They do not call a separate public API unless noted.

| Page | Purpose | What the code does | Status |
|---|---|---|---|
| `/dashboard` | Overview: totals, calls today, follow-ups, appointments, conversion, recent calls. | Renders `getDashboardMockData()`. No MongoDB read for those figures. | **Not a live dashboard.** Sample customers and fixed counts. |
| `/dashboard/leads` | Search, filter, sort, create, edit, delete, import, follow-up, start call. | Loads every lead and, through the query layer, related calls. Client component `LeadManagement` then calls lead APIs on change. | Implemented. No server pagination. |
| `/dashboard/leads/[id]` | One lead, calls, appointments. | `lead.findFirst` scoped by `businessId`. | Implemented as a read-only detail page. Editing stays on the list. |
| `/dashboard/calls` | Start a call and list 20 recent calls. | Loads all leads and active agents for the form, plus 20 calls with agent, lead, and result. | Implemented. The list uses `<a href>`, not `next/link`. |
| `/dashboard/calls/[id]` | Transcript, summaries, refresh from Vapi. | Loads the call for this business. Refresh is the server action `refreshCallFromProviderAction`. | Implemented. Not a live audio or live transcript view. The UI tells the user to refresh while a summary is generating. |
| `/dashboard/agents` | List agents. | `listAgentsForWorkspace()`. | Implemented. |
| `/dashboard/agents/new` | Create agent. | `AgentForm`. | Implemented. |
| `/dashboard/agents/[id]` | Edit one agent. | Agent actions, scoped to the business. | Implemented. |
| `/dashboard/knowledge` | Fixed knowledge sections (courses, fees, duration, batch timing, location, contact, and related categories). | `listKnowledgeForWorkspace()`. | Implemented. |
| `/dashboard/campaigns` | List campaigns and create one. | All campaigns, active agents, and all leads. | Implemented. No pagination. |
| `/dashboard/campaigns/[id]` | Review, ready, start, pause, resume. | Campaign detail plus agents and leads when the form needs them. | Implemented in `CampaignControls` and campaign actions. A live call was not placed during this inspection. |
| `/dashboard/appointments` | List and book. | `listAppointments` and all leads. | Implemented. No pagination. |
| `/dashboard/appointments/[id]` | View and change status. | Appointment actions. | Implemented. |
| `/dashboard/analytics` | Today, 7 days, 30 days, custom range. | Server renders today’s `getAnalytics`. Filter changes call `GET /api/analytics`. | Implemented. Cards only. No charts. |
| `/dashboard/settings` | Shows account name and email. Business form. Links to knowledge and billing. | Business update path. | Partial. No password change, sessions list, team, or data-export control. |
| `/dashboard/billing` | Plan, usage meters, Razorpay buttons. | `getUsageForBusiness`. Checkout via `SubscriptionButton` → `POST /api/billing/checkout` and `POST /api/billing/verify`. | Partial. Starter and Growth can start checkout. Business is custom (`monthlyPrice: null`) and the checkout schema rejects it. Subscription lifecycle after the first payment is incomplete (section 9). |
| `/dashboard/business` | Business profile form, same family as settings. | `BusinessForm` in edit mode. | Implemented. Easy to miss because the nav points at Settings, not this URL. |

`loading.tsx` exists for analytics, appointments, and campaigns. Other dashboard routes have no loading UI. `error.tsx` exists for those same three routes.

### Aliases

These files only redirect:

`/leads`, `/leads/[id]`, `/calls`, `/calls/[id]`, `/agents`, `/agents/[id]`, `/knowledge`, `/campaigns`, `/campaigns/[id]`, `/appointments`, `/analytics`, `/settings`, `/billing`.

There is no standalone follow-ups page. Follow-ups are fields on leads, rows in `follow_ups`, and jobs processed by the API.

---

## 5. Backend and API inventory

Conventions:

- **Session** means `requireApiBusiness()` or `getBusinessUsage()` / `getBusinessSubscription()`, which call it. The business id is taken from the session, not from the body.
- **Zod** means `parseJsonBody` plus a schema in `lib/api/schemas.ts` or a local schema.
- **CSRF.** `proxy.ts` rejects cookie-authenticated writes that fail the same-origin check, except `/api/webhooks/*`.
- JSON bodies are capped at 100 KB. CSV import has its own 1 MB limit in the import service.
- Unexpected errors return a generic message. `handleApiError` logs a redacted server error.

### Auth

| Method | Path | Auth | Validation | Data / external | Status |
|---|---|---|---|---|---|
| POST | `/api/auth/register` | Public. IP rate limit. | Zod | Creates user and business in one transaction. Sets session cookie. | Implemented. Duplicate email returns 409. |
| POST | `/api/auth/login` | Public. IP and email rate limits. | Zod | Reads user and first business. bcrypt compare. Dummy hash if the user is missing. | Implemented. |
| POST | `/api/auth/logout` | Cookie optional. | None | Increments `sessionVersion` when a session exists, then deletes the cookie. | Implemented. |
| POST | `/api/auth/forgot-password` | Public. Rate limits. | Zod | Stores token hash. Sends SMTP email. Same response whether or not the email exists. | Implemented if SMTP env is set. |
| POST | `/api/auth/reset-password` | Public. IP rate limit. | Zod | Checks hash and expiry, sets password, clears token, bumps `sessionVersion`. | Implemented. |
| GET | `/api/auth/session-expired` | Public | None | Deletes session cookie and redirects to `/login`. | Implemented. |

### Leads, calls, agents, knowledge, business

| Method | Path | Auth | Validation | Notes | Status |
|---|---|---|---|---|---|
| GET, POST | `/api/leads` | Session | POST Zod | GET returns every lead and up to five calls each, after the query layer has loaded related calls. Recordings rewritten to an app path. | Implemented. No pagination. |
| GET, PUT, DELETE | `/api/leads/[id]` | Session | PUT Zod, id parse | Scoped by `businessId`. | Implemented. |
| POST | `/api/leads/import` | Session. Import rate limit. | CSV service | Preview and confirm. | Implemented, with unit tests. A live import was not run. |
| GET | `/api/calls` | Session | None | Latest 100 calls with agent, lead, result. | Implemented. |
| GET | `/api/calls/[id]` | Session | Id | One call for this business. | Implemented. |
| GET | `/api/calls/[id]/recording` | Session | Id | Confirms ownership, then redirects to a short-lived provider URL. | Implemented in `lib/calls/recording.ts`. Provider behavior was not called. |
| POST | `/api/calls/start` | Session. Start-call rate limit. | Zod | `startOutboundCallForBusiness`. | Implemented. Requires Vapi env, an active subscription, and remaining minutes. |
| GET, POST | `/api/agents` | Session | POST Zod | | Implemented. |
| PUT, DELETE | `/api/agents/[id]` | Session | PUT Zod | | Implemented. |
| GET, POST | `/api/knowledge` | Session | POST Zod | | Implemented. |
| PUT, DELETE | `/api/knowledge/[id]` | Session | PUT Zod | | Implemented. |
| GET, PUT | `/api/business` | Session | PUT Zod | | Implemented. |

### Campaigns, follow-ups, appointments, analytics

| Method | Path | Auth | Validation | Notes | Status |
|---|---|---|---|---|---|
| GET, POST | `/api/campaigns` | Session | POST Zod | GET includes every campaign lead row. | Implemented. Large payload. |
| GET, PUT | `/api/campaigns/[id]` | Session | PUT Zod | | Implemented. |
| POST | `/api/campaigns/[id]/ready` | Session | Id | | Implemented. |
| POST | `/api/campaigns/[id]/start` | Session. Campaign-start rate limit. | Zod | | Implemented. |
| POST | `/api/campaigns/[id]/pause` | Session | Id | | Implemented. |
| POST | `/api/campaigns/[id]/resume` | Session | Id | | Implemented. |
| POST | `/api/campaigns/process` | Cron secret processes every running campaign. Otherwise session, one business, rate limited. | None beyond auth | | Implemented. |
| GET, POST | `/api/followups` | Session | POST Zod | GET limited to 100. | Implemented. |
| PATCH, DELETE | `/api/followups/[id]` | Session | PATCH Zod | Reschedule or cancel, scoped to the business. | Implemented. |
| POST | `/api/followups/process` | Same cron-or-session pattern as campaigns. | None beyond auth | Claims due rows, then may start calls. | Implemented. |
| GET, POST | `/api/appointments` | Session | POST Zod | | Implemented. |
| GET | `/api/appointments/availability` | Session | Query params in the handler | Slot list inside calling hours. | Implemented. |
| GET, PUT, DELETE | `/api/appointments/[id]` | Session | PUT status Zod | | Implemented. |
| GET | `/api/analytics` | Session | `analyticsQuerySchema` | Counts plus an ended-call read. | Implemented. |

### Billing

| Method | Path | Auth | Validation | External | Status |
|---|---|---|---|---|---|
| GET | `/api/billing/plans` | Session | None | None. Returns `listPlans()`. | Implemented. |
| GET | `/api/billing/usage` | Session | None | Recounts calls and leads, upserts `billing_usages`. | Implemented. |
| GET | `/api/billing/subscription` | Session | None | Latest subscription. Response type strips provider ids in `toSafeSubscription`. | Implemented. |
| POST | `/api/billing/checkout` | Session | Plan enum `STARTER` or `GROWTH` | Creates or reuses a Razorpay subscription. Returns subscription id and Razorpay key id (the key id is what Checkout expects in the browser). | Implemented for the first checkout. |
| POST | `/api/billing/verify` | Session | Payment id, subscription id, signature | HMAC check with `RAZORPAY_KEY_SECRET`. If pending and signature matches, sets `ACTIVE` and a local period of one month. | Implemented for checkout return. Does not ask Razorpay for payment status. |

There is **no** `app/api/**/route.ts` for Razorpay webhooks. See section 9.

### Webhooks and operational routes

| Method | Path | Auth | Behavior | Status |
|---|---|---|---|---|
| POST | `/api/webhooks/vapi` | Per-call HMAC header for `end-of-call-report` and `status-update`. Other event types return `{ ok: true }` without writing. | Applies snapshot, follow-ups, campaign outcome, and may run queues before responding. Summary is scheduled with `after()`. | Implemented. |
| POST | `/api/webhooks/call` | Same token, required for the event types it processes. | Same apply function. | Implemented. |
| POST | `/api/webhooks/transcript` | Token required. | Same apply function. | Implemented. |
| POST | `/api/webhooks/call-status` | Token required. | Same apply function. | Implemented. |
| POST | `/api/webhooks/vapi/tools` | Tool token from `lib/appointments/agent-tools.ts`. | Books or lists slots during a call. | Implemented in code. Not executed against Vapi here. |
| GET | `/api/monitoring` | **None** | Returns `{ status: "healthy" }` without checking MongoDB or providers. | Implemented as a static response. |
| GET | `/api/mongodb-ts` | **None** | Calls `connectMongoDB()` and returns success or a generic failure. | Implemented. Exposes whether the database credentials work. |
| POST | `/api/test-email` | **None** | If `RESEND_TEST_EMAIL` is set, sends a test message through SMTP. | Implemented and unauthenticated. |
| GET | `/api/ai` | **None** | Runs `decideConversation` in `lib/ai/conversation-logic.ts` on a query string. | Local keyword rules. This is not the voice agent. |

Webhook bodies go through `readWebhookBody` in `lib/telephony/webhook-guard.ts` (size limit and rejection counter). That helper was not re-read line by line in this pass; the routes that use it are listed above.

---

## 6. Database architecture

### Connection

`connectMongoDB()` uses `MONGODB_URI`. If Mongoose is already connected, it returns. Otherwise one module-level promise is shared. Pool size, server selection timeout, and socket timeout are driver defaults. The helper does not open a new client per request.

### Runtime versus Prisma

| Layer | What it is |
|---|---|
| MongoDB collections | Where rows actually live. |
| Mongoose schemas | Field definitions and indexes applied by Mongoose. |
| `MongoPrisma` | Translates Prisma-style calls into Mongoose queries, including relations. |
| `prisma/schema.prisma` | SQLite schema and Prisma Client types. Migrations are historical SQLite files. |
| `DATABASE_URL` | Declared for Prisma and the SQLite dry-run script. Not used by the request path described in `lib/db.ts`. |

### Collections and relationships

Ids are string ids from `lib/models/ids.ts`, stored as `_id`.

Ownership is `Business.ownerId → User`. Almost every business record carries `businessId`.

| Model | Collection | Main links | Notable indexes in the schema |
|---|---|---|---|
| User | `users` | Owns businesses | Unique `email`. Index on `passwordResetTokenHash`. |
| Business | `businesses` | `ownerId` | `ownerId`. |
| BusinessKnowledge | `business_knowledge` | `businessId` | `businessId`, plus category and active compounds. |
| Agent | `agents` | `businessId` | `businessId`, `{businessId, active}`. |
| Lead | `leads` | `businessId` | `businessId`, status, phone, createdAt, doNotCall compounds. |
| Call | `calls` | `businessId`, `leadId`, `agentId` | Unique partial `{provider, providerCallId}`. `businessId` + status and + createdAt. |
| CallResult | `call_results` | `callId` unique | Unique `callId`. |
| Appointment | `appointments` | `businessId`, `leadId`, optional `callId` and `agentId` | `businessId` + date. Unique sparse `slotKey`. |
| Campaign | `campaigns` | `businessId`, `agentId` | `businessId` + status. Also a non-tenant `{status}` index. |
| CampaignLead | `campaign_leads` | `campaignId`, `leadId` | Unique pair. `{campaignId, status}`. |
| FollowUp | `follow_ups` | `businessId`, `leadId`, optional `callId` | `{businessId, status, scheduledAt}`, `{leadId, status}`, `{scheduledAt, status}`. |
| Subscription | `subscriptions` | `businessId` | `businessId`, status compound, `providerCustomerId`. |
| BillingUsage | `billing_usages` | `businessId` | Unique `{businessId, periodStart, periodEnd}`. |
| RateLimit | `rate_limits` | Key is `_id` | `resetAt`. |
| PrivacyAuditEvent | `privacy_audit_events` | `businessId` | `businessId` + createdAt, and `createdAt`. |

Cascade rules are implemented in `lib/mongo-prisma.ts` (`CASCADES`), not as MongoDB transactions across all deletes. User delete cascades businesses. Business delete cascades knowledge, agents, leads, calls, appointments, campaigns, follow-ups, subscriptions, and billing usage. Lead delete cascades calls, appointments, campaign leads, and follow-ups.

Mongoose `required` and `enum` cover some fields. API writes are also checked with Zod. The compatibility layer does not send a field projection to MongoDB: `select` is applied in JavaScript after a full document read. `include: { take: n }` loads the related documents and slices afterward.

### Tenant isolation in queries

`findTenantForSession` loads a business only when `id` equals the session `businessId` **and** `ownerId` equals the session `userId`, and `sessionVersion` matches. Route handlers observed in section 5 then pass `business.id` into queries.

This is the correct pattern. It is not a database-level row policy. A query that forgets `businessId` would not be stopped by MongoDB. The campaign queue’s “no active call” filter loads matching calls without a `businessId` predicate, then excludes those lead ids. The lead filter that wraps it still includes `businessId`, so the queue result stays inside the business. The scan itself is cross-collection and unbounded. That is a performance defect, not a response that returns another tenant’s leads.

Login uses the oldest business for the user (`take: 1` by `createdAt`). The schema allows multiple businesses per owner. There is no switcher.

### Problems visible in the data layer

- List pages and several GET routes read entire tenant collections.
- Analytics and list `select` objects do not reduce bytes read from MongoDB.
- Follow-up and appointment analytics filter on `createdAt`, while their best indexes are on `scheduledAt` and appointment `date`.
- Single-field `businessId` indexes repeat the prefix of compound indexes. They were not dropped, and Atlas `explain` output was not collected.
- Prisma SQLite migrations can drift from Mongoose. Nothing in the app runs `prisma migrate` against MongoDB.
- Rate-limit and usage paths write on read-like requests (`billing_usages` upsert, rate-limit increment). That is intentional in the comments, and it adds write load.

No production query timings or index usage stats were available.

---

## 7. Authentication and security

### What is implemented

| Control | Evidence |
|---|---|
| Password hashing | bcrypt, 12 rounds. Passwords longer than 72 bytes are rejected. Minimum length 8 at registration. |
| Login timing | Missing users are compared against a dummy hash. Failure message is always “Invalid email or password”. |
| Session | HS256 JWT, 7 days, httpOnly, `SameSite=Lax`, `Secure` in production. Payload is `userId`, `businessId`, `sessionVersion`. Production requires `AUTH_SECRET` of at least 32 characters. |
| Logout everywhere | `sessionVersion` increments. Later requests fail the tenant check. |
| Password reset | Random 32-byte token, only the SHA-256 hash is stored, 30-minute expiry, session version bumped on success, generic response to the client. |
| API authorization | Session business only. Tests under `tests/security/` and `lib/security/` assert tenant rules. Those tests were not executed in this inspection. |
| Rate limits | Login, register, forgot/reset password, call start, campaign start, import, queue process, webhook failures. Stored in MongoDB. If the database errors, the limiter **allows** the request unless `failClosed` is set. |
| CSRF | Cross-site cookie writes to `/api` return 403, except webhooks. |
| XSS | React’s default escaping on the pages inspected. Security tests include an HTML payload check. CSP is set globally. `script-src` includes `'unsafe-inline'` because Razorpay Checkout needs it. Production CSP does not add `'unsafe-eval'`; development does. |
| Webhook authenticity | Call webhooks require an HMAC bound to the call id (`AUTH_SECRET`). Appointment tools use a separate tool token. Razorpay checkout verify uses HMAC of payment id and subscription id. |
| Recording URLs | API responses replace provider recording URLs with `/api/calls/[id]/recording`, which checks ownership. |
| Logging | `securityLog` redacts keys that look like passwords, tokens, phone numbers, emails, and transcripts. |
| Security headers | Set in `next.config.ts`, including HSTS when `NODE_ENV` is production. |

### Confirmed issues

These are visible in source without a penetration test.

1. **`POST /api/test-email` has no authentication.** If `RESEND_TEST_EMAIL` is set, anyone who can reach the server can trigger an SMTP send.
2. **`GET /api/mongodb-ts` has no authentication.** It reports whether MongoDB connected. It does not return documents. It still reveals infrastructure status.
3. **`GET /api/ai` has no authentication.** It only runs local phrase rules. It is still an open endpoint that is not part of the product.
4. **`GET /api/monitoring` does not check dependencies** and does not require a caller. A load balancer would treat the process as healthy while MongoDB is down.
5. **Registration confirms that an email is already registered** (`409`). Password reset does not. The difference allows account enumeration on register.
6. **Razorpay webhook processing does not update subscriptions**, and the handler is not a Next.js route (section 9). Renewal, cancellation, and payment failure from Razorpay are not applied.
7. **Checkout activation trusts the browser return** after signature verification and sets the billing period to one month on the server clock. It does not store Razorpay’s period end.
8. **Rate limits fail open** when MongoDB throws, so a database outage also disables throttling.
9. **The overview dashboard shows invented metrics** (`component/dashboard/mock-data.ts`). That is a product integrity problem if customers can see it.
10. **CSP allows inline scripts** (`unsafe-inline`). That weakens XSS containment. It is there for Razorpay.

### Needs further testing

- Whether `proxy.ts` is actually invoked on every deployment target. The file exists. This inspection did not start Next.js.
- HTTP security tests in `tests/security/` against a running server.
- Webhook replay, clock skew, and Vapi header forwarding with a real call.
- Whether any server action accepts a `businessId` from the client. The tenant helper’s comment says actions must use the session. Each action file was not re-audited line by line in this pass.
- Content-Security-Policy compatibility with every Razorpay checkout step. Checkout code is present; a payment was not completed.
- NoSQL injection. Writes go through Zod objects and the query builder, not through a raw user-supplied query document. That reduces risk. It was not proven by a fuzz test.
- Dependency CVEs. `npm audit` was not run.

### Not implemented

- SSO, MFA, password change while logged in, session list, or device revoke beyond the global `sessionVersion` bump.
- Staff roles. Every user is the business owner.
- A customer-facing privacy export or delete button. `lib/privacy/deletion.ts` and `runRetentionJob` have no route or cron entry in `app/`.

---

## 8. AI voice calling system

```mermaid
sequenceDiagram
  participant User
  participant Dashboard
  participant API
  participant Mongo
  participant Vapi
  participant Customer
  participant OpenAI

  User->>Dashboard: Start call
  Dashboard->>API: POST /api/calls/start
  API->>Mongo: Create QUEUED call, set lead CALLING
  API->>Vapi: POST /call with assistant, knowledge, tools
  Vapi->>Customer: Phone call
  Note over Vapi,Customer: Speech, turns, and interruption run on Vapi
  Vapi->>API: Webhook with per-call token
  API->>Mongo: Status, transcript, analysis, follow-up, campaign
  API-->>Vapi: HTTP response
  API->>OpenAI: Summary after the response, if configured
  OpenAI->>Mongo: Call result summary
```

### What actually runs

- **Agent creation.** Dashboard forms write `agents` rows: name, language (`HINGLISH`, `HINDI`, `ENGLISH`), voice id, objective, system prompt, active flag.
- **Knowledge.** Category rows in `business_knowledge`. `startOutboundCallForBusiness` loads active rows and passes them into the provider payload.
- **Prompt used on calls.** `lib/agents/prompt.ts` (`buildAgentSystemPrompt`, first message). It includes a Hinglish instruction and an explicit “do not invent” line. `lib/ai/system-prompt.ts` is a second prompt builder. Nothing imports it. `lib/ai/lead-qualification.ts` is an empty file.
- **Call start.** Checks telephony configuration, agent and lead ownership, do-not-call, an in-progress call in the last 15 minutes, subscription, and remaining minutes. Creates the call, marks the lead `CALLING`, then calls Vapi. On provider failure the call becomes `FAILED` and the lead `NO_RESPONSE`.
- **Live conversation.** Not implemented inside CallAI. Vapi uses OpenAI `gpt-4o`, ElevenLabs voice, interruptions, and a 600 second max. The dashboard does not open a microphone or a websocket to the call. Status appears after webhooks or after “Refresh from provider”.
- **Classification.** Vapi’s `analysisPlan` must return `INTERESTED`, `NOT_INTERESTED`, `FOLLOW_UP`, or `NO_RESPONSE`, plus follow-up date/time and `optOut`. `applyProviderSnapshot` maps that onto the lead and can cancel follow-ups on opt-out. A separate OpenAI summary later writes a structured `CallResult` and will not overwrite a completed summary with the provider’s earlier text.
- **Hindi and Hinglish.** Supported as agent language and as prompt text, including relative dates such as “kal”. Quality of recognition and speech was not measured.
- **Appointments during a call.** If `APP_URL` or `VAPI_SERVER_URL` is set, the assistant gets tools whose webhook is `/api/webhooks/vapi/tools`. Booking rules live in `lib/appointments/booking.ts` (calling hours, slot taken, past time).
- **Follow-ups.** Created from call analysis when `followUpRequired` is true and the campaign allows it. `processDueFollowUps` claims a batch of 20 by conditional status update, then starts calls. The same function also runs at the end of a terminal webhook for that business.
- **Campaigns.** Leads are attached, the user marks the campaign ready, then starts it. The queue respects calling windows, max attempts, do-not-call, and a concurrency cap from `CALLING_MAX_CONCURRENCY` or `CALL_CONCURRENCY_LIMIT`.
- **Failure handling.** Provider start errors are caught and stored. Webhook queue errors are logged and do not fail the whole handler after the call row is updated. Summary failure sets a failed summary state and a fixed user-facing message. Pending summaries older than five minutes can be retried. There is no unlimited retry loop in the summary client.

### Incomplete

- No browser live transcript or listen-in.
- No second telephony provider.
- Overview “recent calls” are sample rows, not this pipeline.
- Post-call work (more follow-ups and campaign dials) runs inside the webhook request. Vapi is given `timeoutSeconds: 20` on the assistant server URL. A slow queue can exceed that. The summary itself is correctly deferred with `after()`.
- A scheduler is not defined in the repo. Without an external cron calling `/api/followups/process` and `/api/campaigns/process`, due work waits for the next call webhook or a signed-in user hitting those routes.
- `GET /api/ai` must not be described as the calling brain.

End-to-end calling **cannot be marked verified**. It requires Vapi, a phone number, a funded subscription, and a real handset. The code path is complete enough to attempt that in a configured environment.

---

## 9. Billing and payment system

### Plans in `lib/billing/plans.ts`

| Plan | Monthly price | Minutes | Leads | Checkout |
|---|---|---|---|---|
| STARTER | ₹2,999 | 500 | 100 | `POST /api/billing/checkout` accepts it. |
| GROWTH | ₹6,999 | 1,500 | 500 | Accepted. |
| BUSINESS | Custom (`null`) | Custom | Custom | Button is rendered with `isCustom`. Checkout schema does not accept `BUSINESS`. No in-app purchase path. |

Comments in the plan file say these prices are configuration, and `lib/billing/costs.ts` exists to compare provider cost. Prices are still what the billing page displays.

### Usage

`getUsageForBusiness` counts calls, summed call duration (rounded up to minutes), and leads created in the subscription period, or the current calendar month in the business timezone if the subscription has no active period. It upserts one `billing_usages` row. `startOutboundCallForBusiness` refuses the call when there is no active subscription or no minutes left.

Trial status is in the enum (`TRIALING`) and is treated as active by `ACTIVE_STATUSES` in `lib/billing/usage.ts`. Registration does **not** create a trial subscription. A new account has no plan until checkout or some other writer inserts one.

Lead-cap helpers exist (`hasLeadCapacity`). This inspection did not trace every lead-create path to confirm the cap is enforced on CSV import and manual create. Call minutes are enforced on call start. Treat lead-cap enforcement as **needs verification** beyond the helper’s existence.

### Razorpay

Implemented:

- Server client using `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
- Checkout creates a subscription against `RAZORPAY_STARTER_PLAN_ID` or `RAZORPAY_GROWTH_PLAN_ID`.
- Pending checkouts are reused or cancelled based on Razorpay’s remote status.
- Browser Checkout in `component/billing/SubscriptionButton.tsx`.
- Signature verification on return, then local status `ACTIVE`.

Not implemented:

- `lib/billing/webhook/route.ts` verifies `x-razorpay-signature` and then **only logs the event**. The comment in that file says database updates are still to be added. The file is not under `app/api`, so Next.js does not expose it. Renewals, `subscription.halted`, cancellations, and refunds do not update `subscriptions`.
- Duplicate unused modules `lib/billing/checkout/route.ts` and `lib/billing/verify/route.ts` are not the live routes. The live routes are under `app/api/billing/`.
- No invoice list, no card update, no cancel button was found on the billing page.
- No dunning emails.

Payment success was not executed against Razorpay in this inspection.

---

## 10. Performance analysis

No Lighthouse run, no browser profile, and no Atlas profiler were collected. No latency numbers are invented. `npm run build` was not run, because it writes `.next`. The existing `.next` directory is about 593 MB and has no `BUILD_ID`. About 458 MB of that is the dev Turbopack cache. That is not a production bundle size.

### Bottlenecks supported by code

| Area | What the code does |
|---|---|
| Lead, campaign, and appointment screens | Load every lead for the business into the page. |
| Lead calls | `take: 5` is applied in memory after related call documents, including transcripts, are loaded. |
| `select` | Strips fields in JavaScript after the full MongoDB document is read. Analytics still reads full ended-call documents. |
| Dashboard overview | Does not query the database. It renders mock data, so it is fast and wrong. |
| Navigation | Layout and page both call `getCurrentWorkspace()` with no `React.cache()` wrapper, so the business and owner are loaded twice per request. |
| Webhook | After saving the call, the handler runs follow-up and campaign processors before it returns. |
| Campaign queue | “No active call” matching reads calls by status and time across the whole `calls` collection. |
| Lists | Leads, campaigns, appointments, and knowledge have no page size. `GET /api/calls` stops at 100. Follow-up GET stops at 100. |
| Client rendering | Lead search filters the in-memory array. That is fine for small lists and blocks the main thread for large ones. Modals are imported eagerly. |
| Caching | API responses are `no-store`. There is no cross-request cache of tenant data. That is the safe default. |
| Fonts | `next/font` with four weights of Plus Jakarta Sans. |
| Listeners | Navbar overflow, media-query, and toast timers clear on cleanup. A heap snapshot was not taken. |

`tsc --noEmit` was run in this environment. It ran out of memory at a 4 GB heap and again at 8 GB, including a run with the Next.js TypeScript plugin disabled, and printed no type errors. That is a tooling failure, not evidence that the project typechecks.

---

## 11. Testing and code quality

### Tests present

`npm test` runs `tsx --test` on:

- `lib/followups/*.test.ts`
- `lib/leads/*.test.ts`
- `lib/campaigns/*.test.ts`
- `lib/ai/*.test.ts`
- `lib/appointments/*.test.ts`
- `lib/analytics/*.test.ts`
- `lib/billing/*.test.ts`
- `lib/security/*.test.ts`

`npm run test:security` runs `tests/security/*.test.ts`.

Coverage includes follow-up scheduling and engine, CSV import, campaign rules and queue, appointment booking, analytics math and database rows, billing limits, call summary parsing, and tenant security. Many of these files create real MongoDB documents (they import `prisma` from `lib/db.ts`). They are integration tests against whatever `MONGODB_URI` points at.

They were **not executed** for this report, so pass/fail and coverage percentages are unknown. Running them would write test users and businesses into that database.

### Checks run for this report

| Check | Result |
|---|---|
| TypeScript `tsc --noEmit` | Out of memory. No diagnostic list. |
| `npm run lint` | Not run. |
| `npm run build` | Not run. |
| `npm test` | Not run. |
| Browser pass | Not run. |

### Error handling and logging

API routes generally use `handleApiError`. Call start, webhooks, and billing verify log failures without putting provider secrets into the JSON body that was read. Operational logging is `securityLog` plus `console`. The structured logger in `lib/logging/` is only wired to the health route. There is no Sentry, Datadog, or OpenTelemetry SDK in `package.json`.

### Duplication and unused code

- Two Razorpay client modules: `lib/billing/razorpay.ts` and `lib/billing/razorpay/client.ts`.
- Billing route copies under `lib/billing/*/route.ts` that Next does not serve.
- `lib/ai/system-prompt.ts` is unused. `lib/ai/lead-qualification.ts` is empty.
- Prisma SQLite schema duplicates the Mongoose models.
- README is the create-next-app text. It still mentions the Geist font. The app uses Plus Jakarta Sans. It does not document CallAI setup.
- `@prisma/client` is required for types and for `Prisma` namespace checks. The Prisma query engine is not the runtime database.

No dependency was removed or audited for size.

---

## 12. Environment and deployment

Values are not listed. Names below appear in source or `.env.example`.

### Required for a minimal running app

| Name | Used for |
|---|---|
| `MONGODB_URI` | Runtime database. |
| `AUTH_SECRET` | Session JWT and call webhook tokens. At least 32 characters in production. |
| `NODE_ENV` | Cookie `Secure`, HSTS, CSP differences. Set by the host in production. |

### Calling

| Name | Used for |
|---|---|
| `TELEPHONY_PROVIDER` | Defaults to `vapi`. Any other value throws. |
| `VAPI_API_KEY` | Vapi REST. |
| `VAPI_PHONE_NUMBER_ID` | Outbound caller id on Vapi. |
| `APP_URL` | Public base URL for webhooks and password-reset links. |
| `VAPI_SERVER_URL` | Optional override for the webhook base. |
| `CALLING_MAX_CONCURRENCY` | Campaign and queue cap. |
| `CALL_CONCURRENCY_LIMIT` | Older name, still read as a fallback. |
| `VAPI_ASSISTANT_ID` | Referenced in a test, not in the provider that builds a transient assistant. |

### AI summaries

| Name | Used for |
|---|---|
| `OPENAI_API_KEY` | Post-call summaries. Optional. Calls still complete without it. |
| `OPENAI_SUMMARY_MODEL` | Optional. Default `gpt-4o-mini`. |

The in-call model is selected in code (`gpt-4o` inside the Vapi assistant), not by an env var. Vapi must be allowed to use that model on the account tied to `VAPI_API_KEY`.

### Email

| Name | Used for |
|---|---|
| `SMTP_HOST` | SMTP server. Required. |
| `SMTP_PORT` | Optional. Defaults to 465. |
| `SMTP_SECURE` | Optional. Implicit TLS unless the value is exactly `false`. |
| `SMTP_USER` | SMTP username. Required. |
| `SMTP_PASS` | SMTP password. Required. |
| `EMAIL_FROM` | From header, including an optional display name in the same value. Required. |
| `RESEND_TEST_EMAIL` | Only `POST /api/test-email`. The name is historical; sending uses the SMTP variables above. |

### Payments

| Name | Used for |
|---|---|
| `RAZORPAY_KEY_ID` | API client and Checkout. The id is returned to the browser on purpose. |
| `RAZORPAY_KEY_SECRET` | API and checkout signature. Server only. |
| `RAZORPAY_WEBHOOK_SECRET` | Signature helper. No mounted route reads webhooks today. |
| `RAZORPAY_STARTER_PLAN_ID` | Razorpay plan id for Starter. |
| `RAZORPAY_GROWTH_PLAN_ID` | Razorpay plan id for Growth. |

There is no `RAZORPAY_BUSINESS_PLAN_ID`.

### Jobs, privacy, Prisma

| Name | Used for |
|---|---|
| `CRON_SECRET` | Header `x-cron-secret` for all-tenant queue routes. |
| `DATABASE_URL` | Prisma SQLite file. Not the runtime store. |
| `CALLING_ENABLED` | Deployment default in `lib/privacy/config.ts`. |
| `CALL_RECORDING_ENABLED` | Same. |
| `CALL_RECORDING_DISCLOSURE_ENABLED` | Same. |
| `CALL_RECORDING_DISCLOSURE_TEXT` | Same. |
| `AI_DISCLOSURE_ENABLED` | Same. |
| `AI_DISCLOSURE_TEXT` | Same. |
| `OPT_OUT_ENABLED` | Same. |
| `MAX_CALL_ATTEMPTS` | Same. |
| `CALLING_WINDOW_START` | Same. |
| `CALLING_WINDOW_END` | Same. |
| `DATA_RETENTION_DAYS` | Retention helper. No scheduler calls it. |
| `TRANSCRIPT_RETENTION_DAYS` | Same. |
| `RECORDING_RETENTION_DAYS` | Same. |
| `LOG_RETENTION_DAYS` | Same. |
| `TEST_BASE_URL` | Security tests only. |

### Development setup, as the repo is written

1. Install dependencies (already present in this workspace; this report did not run install).
2. Copy `.env.example` to `.env` and fill values outside git.
3. `npm run dev`.
4. Open the site. The stock README says port 3000. The actual dev script is `next dev` with no custom port.

`npm run db:migrate` runs Prisma against SQLite. It does not create MongoDB indexes. Indexes are declared on Mongoose schemas and are created when those models are used against MongoDB. That behavior was not executed here.

### Production requirements that follow from the code

- Node process able to run Next.js 16.
- `MONGODB_URI` reachable from the host.
- `AUTH_SECRET` long and random.
- HTTPS. HSTS is sent in production. Session cookies are `Secure` only in production. Vapi and Razorpay need a public HTTPS `APP_URL`.
- A cron or worker that calls the process routes with `CRON_SECRET` if follow-ups and campaigns must run when no webhook is in flight.
- Razorpay plan ids created in the Razorpay dashboard to match the prices in code. `scripts/verify-razorpay-plans.ts` checks that the ids exist. It was not run.
- Backups are **not** implemented in the app. They are an Atlas (or host) responsibility. No backup schedule is in the repo.
- No process manager, Dockerfile, or CI workflow was found in the file search. Deployment target is undocumented. The README still points at a generic Vercel guide.

---

## 13. Feature completion

| Feature | Status | Evidence | Remaining work |
|---|---|---|---|
| Marketing site | COMPLETE | `app/(public)/page.tsx`, `howItWork/page.tsx` | Keep public prices aligned with `BILLING_PLANS` if they differ. Not rechecked line by line. |
| Register, login, logout | COMPLETE | `lib/auth/service.ts`, auth routes, session cookie | MFA and in-app password change are absent. |
| Password reset email | COMPLETE | `lib/auth/password-reset.ts`, Resend | Needs env and a real mailbox to confirm delivery. |
| Business profile | COMPLETE | Business form, `PUT /api/business` | Onboarding is optional. |
| Multi-user teams | NOT IMPLEMENTED | Login binds one owner and the oldest business | Roles, invites. |
| AI agent CRUD | COMPLETE | Agent pages and `/api/agents` | Voice is an id string passed to ElevenLabs via Vapi, not a voice picker backed by a catalog API. |
| Knowledge base | COMPLETE | Categories and knowledge routes | No file upload. Text fields only. |
| Lead CRM | COMPLETE | `LeadManagement`, lead routes | Pagination and server-side search. |
| CSV import | COMPLETE | `lib/leads/csv-import-service.ts` and its test | Live file not imported in this audit. |
| Outbound call | PARTIALLY COMPLETE | `start-call.ts`, Vapi provider, webhooks | Not executed against a phone. Depends on env, subscription, and Vapi. |
| Live in-dashboard conversation | NOT IMPLEMENTED | No browser audio or call websocket | Product would need a separate design. |
| Hindi / Hinglish prompts | COMPLETE | `lib/agents/prompt.ts`, agent language enum | Speech quality not measured. |
| Transcripts | COMPLETE | Stored from webhook snapshot on the call | Delivery depends on Vapi. |
| AI summary | PARTIALLY COMPLETE | `summarize-call.ts`, deferred with `after()` | Requires `OPENAI_API_KEY`. Not called live. |
| Interest classification | COMPLETE | Vapi analysis schema and `applyProviderSnapshot` | Accuracy not measured. |
| Follow-up engine | PARTIALLY COMPLETE | `lib/followups/process.ts` | Needs a scheduler outside the webhook for reliable timing. |
| Campaigns | PARTIALLY COMPLETE | Lifecycle and queue code, UI controls | Same scheduler gap. Not dialed in this audit. |
| Appointments | COMPLETE | Booking module, pages, tool webhook | In-call booking not executed against Vapi. |
| Analytics | COMPLETE | `getAnalytics`, analytics page | No charts. Ended-call query is heavy. |
| Overview dashboard | NOT IMPLEMENTED | `getDashboardMockData()` | Replace with real counts. |
| Starter and Growth checkout | PARTIALLY COMPLETE | Checkout, verify, billing page | Webhooks do not update the database. No live payment in this audit. |
| Business plan purchase | NOT IMPLEMENTED | Custom price, checkout enum excludes it | Sales process or a real plan id. |
| Usage limits on calls | COMPLETE | `getUsageForBusiness` inside call start | Lead-cap on every create path needs a dedicated check. |
| Subscription renewal and dunning | NOT IMPLEMENTED | Webhook file logs only and is not routed | Persist Razorpay events idempotently. |
| Privacy deletion and retention | PARTIALLY COMPLETE | `lib/privacy/*` | No UI, API, or cron. |
| Rate limit, CSRF, tenant checks | COMPLETE | `proxy.ts`, `lib/security`, tenant helper | Fail-open limiter. Tests not run here. |
| Health monitoring | NOT IMPLEMENTED | `/api/monitoring` does not check MongoDB | Real health and an error tracker. |
| Production deploy assets | NOT IMPLEMENTED | README is the Next.js starter. No Dockerfile or CI found | Host, domain, backups, cron. |

---

## 14. Known bugs and technical debt

Confirmed from source:

1. **Overview metrics are fake.** `app/dashboard/page.tsx` imports `getDashboardMockData`. Customers would see “Riya Sharma”, “Arjun Mehta”, and fixed totals.
2. **Razorpay lifecycle is unfinished.** Signature verification on the return URL can activate a subscription. Later Razorpay events are not applied. The webhook module says persistence is still to be added, and it is not mounted.
3. **Billing period is invented locally** as one month from verification time (`addOneMonth` in the verify route), not read from Razorpay.
4. **Unauthenticated test email route** can spend Resend quota.
5. **Unauthenticated MongoDB probe** at `/api/mongodb-ts`.
6. **Query layer ignores `take` and `select` at the database.** Lead pages pull call transcripts for every call, then keep five. This will get slow as soon as a tenant has real history, and it was not timed.
7. **Webhook does queue work inline**, against a 20 second Vapi server timeout configured in the assistant payload.
8. **Follow-ups and campaigns do not run on their own.** Nothing in the repo schedules them.
9. **Typecheck cannot finish** in this environment because `tsc` exhausts the heap. That blocks a normal CI typecheck until the cause is isolated.
10. **Two sources of schema truth** (SQLite Prisma migrations and Mongoose). They can diverge without a test that compares them.
11. **Dead or empty modules** (`lead-qualification.ts`, unused `system-prompt.ts`, unused billing route copies, logging package used only by a shallow health check).
12. **README describes the wrong product** (starter Next.js, Geist font, edit `app/page.tsx`).

Not claimed as bugs, because they were not observed at runtime:

- A specific failed call, a wrong charge, a cross-tenant data response, or a memory leak.

---

## 15. Production readiness

| Area | Assessment |
|---|---|
| Security baseline | Better than a typical prototype: hashed passwords, httpOnly session, tenant check, CSRF on cookie writes, webhook HMAC, redacted logs, security headers. Open test routes and fail-open rate limits should be closed before a public URL. |
| Authentication | Usable for a single owner. No MFA. Reset depends on email delivery. |
| Multi-tenancy | Application-level and consistent on the routes inventoried. Not enforced inside MongoDB. One owner, one active business in the session. |
| Database | Shared connection is sound. Query shape will not hold up once transcripts accumulate. Backups are outside the app and were not verified. |
| AI calling | Architecture is coherent and provider-backed. Reliability was not proven with a call. Queue work inside the webhook is a real timeout risk. |
| Payments | Checkout and first activation are coded. Renewals and failures are not. Do not charge customers until webhook persistence exists and a test payment has been watched end to end. |
| Monitoring | Console and security logs only. Health URL does not check the database. |
| Performance | No production measurements. The list-query design is the main scaling limit. |
| Privacy | Disclosure flags and opt-out on calls exist. Retention and deletion are not operational. Recording storage stays at the voice provider; the app stores the URL and proxies it. |
| Support | No in-app support workflow. Business plan copy mentions priority support. There is no ticket system. The billing page links a `mailto:support@callai.com` in `SubscriptionButton`. Whether that mailbox exists was not checked. |

**The application is not ready for real paying customers.** It can be used by a founder for a controlled pilot only after secrets are set, the mock dashboard is replaced, test routes are removed or locked, a payment is verified in Razorpay’s test mode, and one real call is completed and reconciled in the database.

---

## 16. Future development roadmap

### Phase 1 — Critical defects and exposure

- Remove mock dashboard data or hide the page until it reads the database.
- Disable or authenticate `POST /api/test-email` and `GET /api/mongodb-ts`.
- Make `/api/monitoring` check MongoDB and require a private caller, or do not expose it publicly.
- Mount a Razorpay webhook that verifies the signature, stores the event id once, and updates subscription status, period, and cancellation. Do not activate or extend paid access from the browser alone.
- Confirm `proxy.ts` runs in the chosen Next.js host.

### Phase 2 — Core product completeness

- Overview counts from the same definitions as analytics (leads, calls today, completed, interested, follow-ups, appointments, conversion) using counts, not full documents.
- A scheduler for follow-ups and campaigns with `CRON_SECRET`.
- Move post-call queue processing out of the webhook response, keeping the existing claim-before-dial behavior.
- Password change, and a decision on whether registration should keep the 409 email response.
- Wire or delete privacy deletion so it is not an unused promise. Empty `lead-qualification.ts` should be removed or implemented. That cleanup is a later change; this report does not delete it.

### Phase 3 — Performance

- Teach `MongoPrisma` to push `select`, `limit`, and tenant-scoped relation filters into MongoDB.
- Paginate leads, calls, campaigns, and appointments in the UI and, with an explicit contract decision, on list APIs.
- Add the missing `{businessId, createdAt}` support for follow-up and appointment analytics only after an `explain` on real data.
- Add loading UI for leads and calls.
- Re-measure TTFB, list API time, and bundle size after a production build. Do not quote the mock dashboard as a performance win.

### Phase 4 — Payments

- Test-mode checkout, verify, webhook, failed payment, and cancel.
- Align the billing period with Razorpay.
- Decide whether Business is “contact us” only, and make the button match.
- Confirm lead quotas on create and CSV import.

### Phase 5 — Production deployment

- Replace the starter README with the env names in section 12.
- HTTPS domain, `APP_URL`, HSTS, secure cookies.
- Atlas backups and a restore drill.
- Process manager or platform config, and a cron.
- CI that runs typecheck, tests against a disposable database, and `next build`.
- Fix the `tsc` out-of-memory failure before trusting CI.

### Phase 6 — Scale and product depth

- Teams and roles.
- Server-side lead search.
- Optional second telephony provider, only if the `TelephonyProvider` interface is still the boundary.
- Error tracking with the existing redaction rules.
- Live call status in the UI if the product needs it. That is new scope, not a bugfix.

---

## 17. Final summary

### Successfully developed

A Next.js application with owner accounts, a business profile, agents, knowledge, leads, CSV import, campaigns, appointments, follow-up jobs, analytics, usage accounting, and a Vapi-based outbound calling design. MongoDB is the real database, behind a compatibility layer that lets the rest of the code look like Prisma.

### Working in code, not re-proven live

Login and session checks, tenant-scoped CRUD, call-start guards, webhook token checks, summary generation when an OpenAI key exists, Razorpay checkout creation, and checkout signature verification.

### Partially working

Voice calls (complete in code, unverified on a phone), follow-ups and campaigns (no scheduler), billing (first payment only), privacy (libraries only), the health check (always “healthy”).

### Not implemented

Live overview metrics, team accounts, Razorpay renewal and failure handling, in-dashboard live audio, a second telephony provider, operational retention, production deployment assets, and the empty lead-qualification module.

### Largest technical risks

Mock dashboard, webhook timeout from inline queue work, unbounded transcript reads, and two schema histories (Prisma SQLite and Mongoose).

### Largest security risks

Unauthenticated email and database-status routes, subscription state that Razorpay can change without the app noticing, and rate limits that allow traffic when the database is down.

### Performance opportunities

Database projections and limits inside `MongoPrisma`, pagination, one tenant lookup per request, and moving campaign and follow-up work off the webhook. Measure after those changes.

### Priority

Lock down open routes, replace the mock dashboard, finish Razorpay webhooks, then fix query shape and add a scheduler. Only then run a paid pilot.

### Ready for real customers?

**No.** A supervised technical pilot is reasonable after phase 1 and one successful test call and test payment. Charging arbitrary businesses is not.

### Recommended next step

Treat section 16 phase 1 as the next build, with the mock dashboard and the unauthenticated routes first. Do not start a UI redesign.

---

## What this inspection could not verify

- A running `next dev` or `next start` process, including whether `proxy.ts` is loaded.
- Any real phone call, transcript, or summary against Vapi or OpenAI.
- Any Razorpay payment, webhook delivery, or subscription state in the Razorpay dashboard.
- Resend delivery.
- MongoDB Atlas latency, index use, backups, and network rules.
- TypeScript error output (`tsc` ran out of memory).
- ESLint, production build, test pass/fail, and test coverage.
- Browser LCP, INP, CLS, and TTFB.
- Whether the public marketing prices match `BILLING_PLANS` exactly.
- Whether `mailto:support@callai.com` is a monitored inbox.
- CVE status of dependencies.
- That every server action, beyond the tenant helper and the routes in section 5, ignores client-supplied business ids. The helper is the documented path. A line-by-line action audit was not repeated for every file in this pass.
