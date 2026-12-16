# Final production preflight

Read-only audit on 16 December 2026. Branch `fix/security-dependencies`, commit `ffe2116195c9654c569c3c303eb961a254cb1ed7`. No application code was changed. Nothing was committed, pushed, merged, or deployed.

The session connected to Atlas database `smartcall_production` as `smartcall_prod_v2` and issued only `hello`, `buildInfo`, `connectionStatus`, `listCollections`, `listIndexes`, `find`, and `aggregate`. No insert, update, delete, `createIndexes`, drop, or transaction command was sent. No integration test was pointed at production. The phone-suppression script was inspected and not executed.

## Recommendation

**NO-GO** for merging this branch into the branch Render deploys, and **NO-GO** for deploying it, until the Render environment is confirmed.

The database itself does not block that deploy. Existing indexes match the schemas, unique keys have no duplicate groups, relationships match, and Atlas is a replica set. The blocker is configuration that this session could not see: the new process refuses to boot unless production secrets and an `https` `APP_URL` are set on Render. The local `.env` is a development file and must not be copied onto Render.

## Check results

| Check | Result |
|---|---|
| 1. Connectivity and database identity | PASS |
| 2. Existing collections and indexes | PASS |
| 3. Comparison with current Mongoose schemas | PASS |
| 4. Duplicate records that would block unique indexes | PASS |
| 5. Appointment `slotKey` nulls and active voice sessions | PASS |
| 6. User, business, subscription, and billing relationships | PASS |
| 7. Transaction topology | PASS |
| 8. Phone-suppression backfill, dry-run only | PASS |
| 9. Missing indexes and migration requirements | PENDING |
| 10. Required environment variables | PENDING |
| 11. Production deployment blockers | FAIL |
| 12. Merge and deploy | NO-GO |

## 1. Connectivity and identity — PASS

| Item | Observed |
|---|---|
| Database name | `smartcall_production` |
| Authenticated user | `smartcall_prod_v2` on `admin` |
| Host class | MongoDB Atlas (`*.mongodb.net`) |
| Server | `8.0.40-patch-1d3ae863dea` |
| Topology | Replica set, writable primary |
| Collections | 18 |
| Documents | 8 |

Atlas returned the user with an empty role list, including when privileges were requested. This session could read. It does not prove the user is limited to read-only. The application still needs a user that can write after deploy. No credential was printed.

## 2. Existing collections and indexes — PASS

| Collection | Documents |
|---|---|
| users | 1 |
| businesses | 1 |
| subscriptions | 1 |
| billing_usages | 1 |
| rate_limits | 4 |
| agents, appointments, business_knowledge, call_results, calls, campaign_leads, campaigns, checkout_locks, follow_ups, leads, privacy_audit_events, razorpay_webhook_events, usage_holds | 0 |

The 15:49 backup had 3 `rate_limits` documents. Production now has 4. The live application has written since that backup. `resetAt_1` has no `expireAfterSeconds`, and the schema does not declare a TTL index, so the extra document was not removed by expiration.

Indexes confirmed on the collections that already exist include unique `users.email_1`, sparse unique `appointments.slotKey_1`, unique `billing_usages.businessId_1_periodStart_1_periodEnd_1`, partial unique `calls.provider_1_providerCallId_1` where `providerCallId` is a string, unique `checkout_locks.businessId_1`, and unique `usage_holds.key_1`.

## 3. Schema comparison — PASS

Every index name declared for the 18 existing collections is present. Unique, sparse, and partial flags on the indexes checked above match the schemas. No existing index conflicts with the schema.

These collections are not in production yet, so their indexes are absent:

| Collection | Indexes the schema will create |
|---|---|
| `opt_out_requests` | `opt_out_one_pending_per_lead`, `businessId_1_status_1_requestedAt_1`, `status_1_requestedAt_1` |
| `phone_suppressions` | `phone_suppression_business_key`, `businessId_1_createdAt_1` |
| `recording_deletions` | `recording_deletion_one_per_call`, `status_1_nextAttemptAt_1` |
| `browser_voice_tests` | `businessId_1_agentId_1_createdAt_-1`, `browser_voice_one_active` |
| `call_consent_evidence` | `callId_1` |
| `call_dial_locks` | `leadId_1`, `expiresAt_1` |
| `call_billing_events` | `callId_1`, `businessId_1`, `businessId_1_periodStart_1` |
| `whatsapp_consents` | `whatsapp_consent_lead` |
| `whatsapp_messages` | `whatsapp_message_once` |

That is 17 index names across 8 collections. None of those collections contain documents.

## 4. Duplicate keys — PASS

Duplicate-group counts are 0 for every unique index that already exists: user email, call result `callId`, appointment `slotKey`, campaign lead pair, billing period, call provider id, checkout lock, and usage-hold key. The missing collections have no documents, so they cannot block index creation.

## 5. Slot keys and active sessions — PASS

`appointments` has 0 documents. Counts of `slotKey` null, missing, and string values are all 0. Duplicate string `slotKey` groups: 0.

`browser_voice_tests` does not exist. Active sessions: 0. Businesses with more than one `ACTIVE` session: 0.

## 6. Relationships — PASS

No names, emails, phone numbers, or identifiers were printed.

| Link | Result |
|---|---|
| Businesses whose `ownerId` matches the user | 1 of 1 |
| Businesses missing that user | 0 |
| Subscriptions whose `businessId` matches the business | 1 of 1 |
| Billing rows whose `businessId` matches the business | 1 of 1 |

The subscription status is `PENDING`. It has no stored `paymentEnvironment`. Current code treats a missing value as `test`, and a `PENDING` subscription is not an active live entitlement. That matches a Test Mode deploy. It would not become a live entitlement if Render were switched to `RAZORPAY_ENV=live`.

## 7. Transaction topology — PASS

`hello` reported a replica set and a writable primary. `lib/mongo-prisma.ts` accepts a replica set or `mongos` before `withTransaction`. This server qualifies. No transaction was opened during the audit.

## 8. Phone-suppression dry-run — PASS

`scripts/production-phone-suppression-backfill.ts` was read and not run. Its document writes are gated by `--apply`, `PHONE_SUPPRESSION_BACKUP_CONFIRMED=true`, and `PHONE_SUPPRESSION_BACKFILL_CONFIRM=smartcall_production@<host>`. Executing it anyway would import the application client. `connectMongoDB()` uses `autoIndex: true`, so the first connection can create missing indexes. That violates the read-only rule, so the script was left unexecuted.

A separate read-only scan used the same selection rule: leads with `doNotCall: true`, classified with the same Indian and E.164 rules, and compared with `phone_suppressions` by business and lead. Phone numbers were not printed.

| Counter | Value |
|---|---|
| Dry-run | yes |
| Script executed | no |
| Leads scanned | 0 |
| Eligible | 0 |
| Invalid phone | 0 |
| Already suppressed | 0 |
| Documents written | 0 |
| `phone_suppressions` documents | 0 |

There is nothing to backfill. Do not run the script with `--apply`.

## 9. Migration requirements — PENDING

No migration script was run, and no index was created by this audit.

On the first connection after this branch boots, Mongoose `autoIndex: true` builds indexes for models registered at startup. First use of checkout, usage holds, consent evidence, dial locks, call billing, browser voice, opt-out, phone suppression, recording deletion, or WhatsApp calls `init()` or `createIndexes()` for those collections. That creates empty collections and the 17 indexes above. It does not drop indexes and it does not insert business documents. Nothing in the current data would make those unique indexes fail.

`GET /api/ops/preflight` is not a read-only probe. It calls `Model.init()`, which builds indexes. It was not called.

Do not run `syncIndexes()`. Do not create the indexes by hand before confirming the deploy. Take a fresh backup first: the 15:49 archive is one `rate_limits` document behind the live database.

## 10. Environment variables — PENDING

Render’s environment was not readable from this machine. The table below is the local `.env` only. Secret values are not included. That file’s `APP_URL` host is an ngrok development host, so this file must not be uploaded to Render.

| Name | Local file |
|---|---|
| `MONGODB_URI` | Set. Database `smartcall_production`, user `smartcall_prod_v2`, Atlas host. |
| `AUTH_SECRET` | Set, at least 32 characters. |
| `SUPPRESSION_HMAC_SECRET` | Set, at least 32 characters, different from `AUTH_SECRET`. |
| `SUPPRESSION_HMAC_VERSION` | Set and numeric. |
| `SUPPRESSION_HMAC_PREVIOUS` | Not set. Acceptable today because no phone-suppression rows exist. |
| `CRON_SECRET` | Set, at least 16 characters. |
| `VAPI_WEBHOOK_SECRET` | Set, at least 16 characters. |
| `VAPI_API_KEY`, `VAPI_PHONE_NUMBER_ID` | Set. |
| `RAZORPAY_ENV` | `test`. |
| `RAZORPAY_KEY_ID` | Present, Test Mode prefix. |
| `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Set, at least 8 characters. |
| `RAZORPAY_STARTER_PLAN_ID`, `RAZORPAY_GROWTH_PLAN_ID` | Set. |
| `RAZORPAY_LIVE_STARTER_PLAN_ID`, `RAZORPAY_LIVE_GROWTH_PLAN_ID` | Not set. Required only for `RAZORPAY_ENV=live`. |
| `APP_URL` | `https`, but the host is ngrok, not Render. |
| `TRUSTED_PROXY_HOPS` | Not set. Leave it unset until Render’s forwarded-header behavior is measured. |
| `RETENTION_JOB_ENABLED` | Not `true`. The retention route will skip. |
| `WHATSAPP_ENABLED` | Not `true`. |
| `ALERT_WEBHOOK_URL` | Not set. |
| SMTP host, user, password, from | Set. No mail was sent. |
| `OPENAI_API_KEY` | Not set. |

`instrumentation.ts` stops a production boot when `AUTH_SECRET` or `SUPPRESSION_HMAC_SECRET` is shorter than 32 characters, when those two match, when the webhook and cron secrets are short, when `APP_URL` is not `https`, or when the database name is not `smartcall_production`. The current live process can stay up without the suppression secret if it is an older build. This branch will not.

## 11. Deployment blockers — FAIL

| Blocker | Evidence |
|---|---|
| This commit is not the running build | `fix/security-dependencies` at `ffe2116` is not deployed. |
| Render environment is unverified | Boot requirements for this branch were checked only in the local file. |
| Local `APP_URL` is not the public origin | The local host is an ngrok tunnel. |
| `smartcall.in` does not serve the app | `https://smartcall.in/api/monitoring` returned HTTP 200 as a Hostinger parked page, not the health JSON. |
| Live app is healthy on its Render host | `https://smartcall-2fy1.onrender.com/api/monitoring` returned HTTP 200 with `application: "up"` and `database: "up"` at `2026-12-16T11:08:03.114Z`. |
| GitHub CI was not re-queried here | `gh` was not available in this session. The operator report that CI passed was not independently confirmed. |
| Schedulers were not verified | Campaign, follow-up, opt-out, and recording-deletion routes still need an external caller with `x-cron-secret`. |
| Backup is slightly stale | The 15:49 archive has 3 rate-limit documents. Production now has 4. |

No production record was created, updated, or deleted. The original backup files were not modified.

## What is safe to do next

1. Confirm the Render service, not the local `.env`, has the boot variables in section 10, with `APP_URL` set to `https://smartcall-2fy1.onrender.com` until `smartcall.in` DNS points at Render.
2. Keep `RAZORPAY_ENV=test` unless the live key and both live plan ids are set together.
3. Leave `TRUSTED_PROXY_HOPS` empty, `WHATSAPP_ENABLED` unset, and `RETENTION_JOB_ENABLED` unset.
4. Take a new backup of `smartcall_production` immediately before the first boot of this commit.
5. Deploy only after that. The first boot will create the empty collections and indexes listed in section 9.
6. Do not call `GET /api/ops/preflight` until that index build is an accepted part of boot. Do not run the phone-suppression script.
