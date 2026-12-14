# Stage 1A — MongoDB production readiness

Audit only. No application code was changed. No database was connected, queried, created, copied, or modified. No environment file was opened, and no secret value was read or printed. The existing `MONGODB_URI` was not changed.

The runtime database name the process will accept in production is `smartcall_production`. The name `callai` is refused. Nothing in this stage points the app at either database.

## Runtime database architecture

Production traffic uses one Mongoose connection. The client is `connectMongoDB()` in `lib/mongodb.ts`.

- The only runtime connection string is `process.env.MONGODB_URI`.
- The database name is the URI path. The application does not pass a separate database name, does not call `useDb`, and does not open a second database.
- Connection options set in code: `serverSelectionTimeoutMS: 10000`, `maxPoolSize: 10`, `autoIndex: true`.
- A connected client (`readyState === 1`) is reused. The first connect is stored on `globalThis` so serverless reloads share one promise. A failed connect clears that promise and replaces the error text with `MongoDB connection failed.` The original driver message is not rethrown.
- If `MONGODB_URI` is absent, `connectMongoDB()` loads `dotenv/config` and reads a local `.env`. Production must set `MONGODB_URI` in the host environment so that fallback never runs.
- Queries go through `lib/db.ts`, which wraps Mongoose in `lib/mongo-prisma.ts`. Prisma Client is not the runtime MongoDB driver.

`prisma/schema.prisma` is SQLite. Its URL is `DATABASE_URL`. `npm run db:migrate` and `npm run db:studio` talk to that SQLite file. They are not invoked by `next start`, and they do not migrate MongoDB.

### When a connection opens

`instrumentation.ts` `register()` runs once on the Node.js production server. It checks that secrets exist and that the URI path names `smartcall_production`. It does not call `connectMongoDB()`, does not build indexes, and does not write documents.

The build phase (`NEXT_PHASE=phase-production-build`) skips that check so `next build` does not need a live database.

The first real connection happens on the first request or server action that queries MongoDB. `GET /api/monitoring` also connects: it runs `ping` and returns `up` or `down`. The response contains no URI and no error text.

### Production name guard

`lib/db/database-name.ts` is the gate. `productionStartupDatabaseError()` allows only a name that lowercases to `smartcall_production`.

Refused exact names include `callai`, `callai_test`, `callai_build_unused`, `callai_stage2_test`, and `callai_ci_unused`. A name is also refused when an underscore-separated segment is exactly `test`, `tests`, `testing`, `build`, or `unused`. Any other name, including `smartcall` or `callai_production`, is refused in production.

The guard runs in two places, and only when `NODE_ENV` is `production` and the process is not the production build:

- `instrumentation.ts` `register()` — process start
- `connectMongoDB()` — first connection

The comparison is case-insensitive. The driver uses the path as written. `Smartcall_Production` passes the guard and is a different Atlas database from `smartcall_production`. The production path must be the exact lowercase name.

### What initialization writes

`autoIndex: true` (Mongoose 9, also set explicitly on `mongoose.connect`) calls `Model.init()` for each compiled model. `autoCreate` is left at the driver default, `false`.

`Model.init()` builds indexes declared on the schema. `createIndexes` creates a missing collection and its indexes. It does not insert documents. It does not drop indexes. `syncIndexes()` appears only in an integration test and is not on the server path.

Index builds are not awaited by the request that opened the connection. There is no connection `error` handler for a failed index build.

Models in `lib/models/mongoose.ts` are registered when `lib/db.ts` is first imported. Their indexes are built on the first connection after that import. Feature collections outside that file build indexes on first use of that feature, via an explicit `createIndexes()` call, and also via `autoIndex` once the model is compiled on an open connection.

No startup path inserts a user, business, subscription, plan, or seed row. No startup path runs a migration, a restore, or a database drop.

## Required environment variable names

Names only. Values were not read.

| Name | Role |
| --- | --- |
| `MONGODB_URI` | The only runtime MongoDB connection. Production path must be `/smartcall_production`. |
| `NODE_ENV` | The name guard runs only when this is `production`. |
| `NEXT_RUNTIME` | Instrumentation runs only for `nodejs`. |
| `NEXT_PHASE` | `phase-production-build` skips the boot check. |
| `NODE_TEST_CONTEXT` | Must be unset in production. If set, `connectMongoDB()` replaces `MONGODB_URI` with `TEST_MONGODB_URI` before connecting. |
| `TEST_MONGODB_URI` | Integration tests only. Must be unset in production. |
| `DATABASE_URL` | Prisma SQLite file. The running app does not use it for MongoDB. |

Boot also refuses to stay up in production unless these non-database names are present and long enough: `AUTH_SECRET`, `VAPI_WEBHOOK_SECRET`, `CRON_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_KEY_SECRET`, and `APP_URL` (must be `https://`). They do not select a database.

Do not set `NEXT_PUBLIC_` copies of any of these. The example file already forbids that.

## Collections and indexes

Every collection also gets MongoDB’s default `_id` index. Document `_id` values are application strings from `lib/models/ids.ts`, except `rate_limits` (the bucket key) and `razorpay_webhook_events` (the provider event id).

Indexes below are what the schemas declare. They are created by `autoIndex` or by the feature’s `createIndexes()` call. They are not created by a migration script.

### Core collections

Registered from `lib/models/mongoose.ts` on the first import of the runtime client.

| Collection | Indexes beyond `_id` |
| --- | --- |
| `users` | Unique `email`. Non-unique `passwordResetTokenHash`. |
| `businesses` | `ownerId`. |
| `business_knowledge` | `businessId`. `businessId + category`. `businessId + active`. |
| `agents` | `businessId`. `businessId + active`. |
| `leads` | `businessId`. `businessId + status`. `businessId + phone`. `businessId + createdAt`. `businessId + doNotCall`. |
| `calls` | `businessId`, `leadId`, `agentId`, `sourceFollowUpId`, `campaignLeadId`. `businessId + status`. `businessId + createdAt`. Unique partial `provider + providerCallId` where `providerCallId` is a string. |
| `call_results` | Unique `callId`. |
| `appointments` | `businessId`, `leadId`, `callId`, `agentId`. `businessId + date`. Unique sparse `slotKey`. |
| `campaigns` | `businessId`, `agentId`. `businessId + status`. `status`. |
| `campaign_leads` | `campaignId`, `leadId`. Unique `campaignId + leadId`. `campaignId + status`. |
| `follow_ups` | `leadId`, `callId`. `businessId + status + scheduledAt`. `leadId + status`. `scheduledAt + status`. |
| `subscriptions` | `businessId`. `businessId + status`. `providerCustomerId`. |
| `razorpay_webhook_events` | `status + receivedAt`. |
| `billing_usages` | `businessId`. Unique `businessId + periodStart + periodEnd`. |
| `rate_limits` | `resetAt`. |
| `privacy_audit_events` | `businessId + createdAt`. `createdAt`. |

### Feature collections

Created on first use of that feature, not at process start.

| Collection | Module | Indexes beyond `_id` |
| --- | --- | --- |
| `usage_holds` | `lib/billing/capacity.ts` | Unique `key`. `businessId + kind`. `holds.callId`. `holds.expiresAt`. |
| `call_billing_events` | `lib/billing/call-ledger.ts` | Unique `callId`. `businessId`. `businessId + periodStart`. |
| `call_consent_evidence` | `lib/calling/call-evidence.ts` | Unique `callId`. |
| `call_dial_locks` | `lib/calling/dial-lock.ts` | Unique `leadId`. `expiresAt` (not a TTL index). |
| `checkout_locks` | `lib/billing/checkout-service.ts` | Unique `businessId`. `expiresAt` (not a TTL index). |
| `browser_voice_tests` | `lib/voice-test/sessions.ts` | `businessId + agentId + createdAt` descending. Unique partial `businessId` where `status` is `ACTIVE`, named `browser_voice_one_active`. |

There is no TTL index anywhere. Expired rate-limit rows are deleted only inside `consumeRateLimit`, on about 1% of calls, and only where `resetAt` is already in the past. Dial locks and checkout locks expire by query filter, not by a MongoDB TTL.

### Index gaps that do not block an empty database

- `subscriptions.providerSubscriptionId` is not unique and is not indexed. Checkout and webhooks look it up by equality. A fresh database can start without it. Add a unique index in a later code change before payment volume grows.
- `users.authProviderId` is stored and unused. Register does not set it. There is no OAuth login.
- `users.emailVerificationTokenHash` is not indexed. Verification looks up by that hash.

## Fresh database initialization

An empty `smartcall_production` is a supported starting point. The server does not require an existing user, business, subscription, plan row, or any other document.

### First signup

`registerAccount()` in `lib/auth/service.ts` is the initializer. Both `POST /api/auth/register` and the register server action call it.

1. If the request has a client IP, it writes one `rate_limits` document first (outside a transaction). `getClientIp()` returns null when `x-forwarded-for` and `x-real-ip` are missing. In that case this write is skipped.
2. It looks up `users` by email. No row is the expected result.
3. It opens a MongoDB multi-document transaction and inserts one `users` document and one `businesses` document. The business `ownerId` is the new user id. Defaults cover timezone `Asia/Kolkata`, calling windows, and consent disclosure flags.
4. It sets the session cookie. Login requires that business. A user with no business cannot sign in.

Signup does not insert a subscription. The schema default `TRIALING` applies only when a subscription document is created. Checkout creates the first subscription as `PENDING`. Until a subscription is entitled (`ACTIVE` or `TRIALING` and not past `currentPeriodEnd`), lead creation returns 402. That is product behavior on a new account, not a dependency on old data.

The signed-in usage read upserts one `billing_usages` row for the current period, including for a business with no subscription. That write happens when usage is loaded, not at process start.

### Transaction requirement

`MongoPrisma.$transaction` uses a replica-set transaction. Atlas provides that. If the server returns a “not a replica set” error, the helper retries the same writes with no transaction. Any other transaction error is thrown, including a failure to create a namespace.

A multi-document transaction must not be the operation that creates the database. Creating collections inside a transaction is allowed on MongoDB 4.4+ once the database already exists. On a brand-new Atlas database:

- A signup that has a client IP usually creates `smartcall_production` first, via the `rate_limits` upsert, and the transaction can then create `users` and `businesses`.
- A signup with no client IP sends the user and business inserts as the first write, inside the transaction. That can fail until the database exists.

This was not executed. Treat it as an open blocker until the empty database exists before the first signup. Pre-create `smartcall_production` in Atlas (see below). Do not copy data into it.

Index builds are asynchronous. The unique email index may still be building during the first insert. One signup is safe. Two simultaneous signups for the same email, before that index exists, are not serialized by the index. Not a blocker for a controlled first account.

### Hardcoded database names

Runtime code does not embed a connection string or select `callai` as the database to open.

| Location | What the name does |
| --- | --- |
| `lib/db/database-name.ts` | Constant `smartcall_production` and a blocklist that includes `callai`. Guard only. Does not connect. |
| `lib/testing/isolated-mongo.ts` | Tests refuse a database named `callai`. Not used in production unless `NODE_TEST_CONTEXT` is set. |
| `scripts/dry-run-sqlite-to-mongodb.ts` | Refuses to connect when the URI path is `callai` or `smartcall_production`. Not part of `next start`. |
| `.e2e-cleanup.ts` | Refuses to connect when the URI path is `callai` or `smartcall_production`. Not part of `next start`. |
| `prisma/schema.prisma` | SQLite via `DATABASE_URL`. Not the production database. |

Names such as `callai_session` and `x-callai-webhook-token` are a cookie and a header. They do not select a database.

## Security requirements

The production database user can be limited to `smartcall_production`. The application never addresses another database. A user with no privilege on `callai` can serve the app.

Use the built-in role `readWrite` on database `smartcall_production` only.

`readWrite` is enough for find, insert, update, delete, and `createIndex`. It also allows `dropCollection` and `dropIndex`. The server startup path does not call either. `dropDatabase` is not included in `readWrite`.

Do not grant `readWriteAnyDatabase`, `dbAdminAnyDatabase`, `atlasAdmin`, `clusterAdmin`, or any role on `callai`. Do not reuse the user that can read the old database.

SCRAM user on `admin`, which is the Atlas default, is correct. The URI still needs the `/smartcall_production` path. An `authSource` query parameter is unnecessary for an Atlas `mongodb+srv` user.

Production host:

- Set `MONGODB_URI` in the host environment. Do not ship a `.env` in the image. The dotenv fallback must not be what production connects with.
- Leave `TEST_MONGODB_URI` and `NODE_TEST_CONTEXT` unset.
- Leave `DATABASE_URL` as a SQLite placeholder, or unset. Do not put the MongoDB URI in `DATABASE_URL`.
- `ENABLE_DB_DIAGNOSTICS` stays unset or any value other than the exact string `true`. `GET /api/mongodb-ts` is off in production unless that flag is `true`, the caller is signed in, and `x-cron-secret` matches. The route returns `{ status: "up" }` only. It does not list collections.
- `GET /api/monitoring` is public and connects. It returns application and database status only.

## Exact Atlas configuration steps

Do these in Atlas. Do not run them from this repository. Do not dump, restore, clone, or copy `callai`.

1. Leave the existing `callai` database and its user unchanged. Do not open it for this project.
2. On the production cluster, add a new database user. Authentication database: `admin`. Password stored only in the host’s `MONGODB_URI`.
3. Built-in role: `readWrite`. Database: `smartcall_production`. Add no other database role. Specifically add no role on `callai`.
4. Network Access: allow only the production application egress addresses, or the private endpoint. Do not add a temporary allow-all entry for this stage.
5. Create an empty database named exactly `smartcall_production` before the first signup, so the register transaction is not the command that creates the database. Atlas asks for an initial collection when you create a database in the UI. Create empty collections named `users` and `businesses` and stop. Insert no documents. Do not import a sample dataset. Do not load a backup.
6. Build the connection string in the Atlas UI and set the path to `/smartcall_production`. Recommended query: `retryWrites=true&w=majority`. The path segment is lowercase. The string must not contain the database name `callai`.
7. Store that string as `MONGODB_URI` on the production host only, in a later approved stage. Do not change the current local `MONGODB_URI` in this stage.
8. Confirm the cluster is a replica set. A standalone node cannot run the register transaction. Atlas clusters are replica sets.

After the app connects, Mongoose will add the indexes in the tables above. Pre-creating `users` and `businesses` does not replace those index builds.

## Production startup operations

`next start` loads `instrumentation.ts` and then serves requests. It does not run Prisma migrate, the SQLite dry run, e2e cleanup, seeds, or integration tests.

| Operation | On process start? | Effect if invoked |
| --- | --- | --- |
| `instrumentation.ts` `register()` | Yes, production Node server | Reads env names and the URI path. No connection. No writes. |
| `autoIndex` / `createIndexes` | First connection after models load | Creates missing collections and indexes. No documents. Does not drop indexes. |
| `GET /api/monitoring` | Only when requested | Connects and runs `ping`. |
| `POST /api/followups/process` and `POST /api/campaigns/process` | No in-process scheduler | Query due work. An empty database returns an empty result. External cron must send `x-cron-secret`. |
| `consumeRateLimit` expired-row delete | About 1% of rate-limit writes | Deletes `rate_limits` rows whose `resetAt` is past. Does not touch other collections. |
| `runRetentionJob` in `lib/privacy/retention-service.ts` | No caller | Would clear old call fields and delete old rate-limit and audit rows if something called it. Nothing does. |
| Account and call deletion in `lib/privacy/deletion.ts` | User action only | Not startup. |
| `npm run db:migrate`, `db:studio` | No | SQLite via `DATABASE_URL`. Do not run them against production. |
| `scripts/dry-run-sqlite-to-mongodb.ts` | No | Refuses `callai` and `smartcall_production` before connect. Do not run it. |
| `.e2e-cleanup.ts` | No | Refuses `callai` and `smartcall_production` before connect. Do not run it. |
| `npm run test:integration` | No | Can drop a test database. Must not run with the production URI. |

## Risks and blockers

Blockers to clear before production traffic. None of them were tested against a live cluster in this stage.

1. **Production `MONGODB_URI` is not set by this stage.** The host value must be a new string whose path is exactly `smartcall_production`. The current local value stays as it is until a later approved change. This audit did not read it.
2. **First signup on a database that does not exist yet.** Register writes the user and business inside a transaction. Pre-create the empty `smartcall_production` database, with empty `users` and `businesses` collections and no documents, before the first account.
3. **URI path case.** The guard accepts any capitalization that lowercases to `smartcall_production`. Atlas treats those as different databases. Use the lowercase path only.
4. **`NODE_TEST_CONTEXT` must stay unset.** If it is set, the runtime URI is replaced with `TEST_MONGODB_URI`.

Risks that do not block an empty production database:

5. **`autoIndex: true` in production.** On an empty database the index build is the right way to install the indexes above. It can create empty collections as soon as something connects after the models load, including a health check that happens to share a process where models are already imported. It does not insert business data. A later schema change that conflicts with an existing index will not drop the old index; `createIndexes` will error. There is no handler dedicated to that error.
6. **`readWrite` can drop collections and indexes.** Application startup does not. A custom role that omits `dropCollection` and `dropIndex` is tighter than this stage requires. `createIndex` must remain allowed, or set indexes once with a setup user and turn `autoIndex` off in a later code change.
7. **No unique index on `providerSubscriptionId`.** Safe for the first account. Needed before real payments.
8. **Retention code is unused.** Wiring it to cron later would start deleting aged data. It is not a startup hazard today.
9. **Public health check opens the production connection.** It does not prove that signup, indexes, or authorization against `callai` work.
10. **Dotenv fallback.** A missing host `MONGODB_URI` loads `.env` from the process working directory. Production images should not contain one.

## Safe verification plan

Do not run this plan until a later stage is approved. Do not point it at `callai`. Do not print the URI, username, password, or host.

1. Parse the production `MONGODB_URI` with the existing `databaseNameFromUri()` helper and print only the database name. Stop if it is not exactly `smartcall_production`.
2. With the new user, `ping` `smartcall_production` and read `db.getName()`.
3. Attempt `listCollections` on `callai` with that same user. The expected result is unauthorized. Disconnect. Do not retry with a broader user.
4. On `smartcall_production`, list collections and document counts before signup. Expected: no documents. Empty `users` and `businesses` are acceptable if step 5 of the Atlas setup created them.
5. Start the app with the production environment and confirm the process stays up. `GET /api/monitoring` should report database `up` and nothing else about the cluster.
6. Create one real account through the register page. Confirm the new documents are one user, one business owned by that user, and at most one `rate_limits` row. Confirm `subscriptions` has no documents.
7. Sign in with that account. Confirm the dashboard loads. A `billing_usages` row may appear. Leads should refuse with the subscribe response until checkout.
8. `listIndexes` on `users` and `businesses` and confirm the unique email index and the `ownerId` index exist.
9. Do not run `db:migrate`, the SQLite dry run, e2e cleanup, or `test:integration`.

## Approval stop

No code changes and no database connection are proposed as part of this stage. Waiting for approval before any production URI is written, any Atlas user is created, or any verification command is run.
