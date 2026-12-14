# CallAI — Database Recovery Assessment

**Date:** 12 December 2026  
**Stage:** 1, assessment only  
**Decision this document does not change:** NOT READY FOR PRODUCTION

This assessment reads the production-readiness audit and the Mongoose models. It does not connect to MongoDB, read `MONGODB_URI`, run scripts, or restore, export, import, or write any database.

No snapshot time, point-in-time window, cluster tier, or document count is claimed. Those facts are **NOT VERIFIED** until someone inspects MongoDB Atlas for this project and writes the results down without pasting connection strings.

---

## Incident, as already reported

- Database name: `callai`
- `users`: documents were deleted
- `subscriptions`: documents were deleted
- `businesses` and other collections may still hold records
- The existing database must be preserved

The application does not enforce that relationship inside MongoDB. Cascades exist only in `CASCADES` in `lib/mongo-prisma.ts`. A direct delete of `users` or `subscriptions` in Atlas does not delete `businesses`, and it also does not repair them. Surviving businesses can keep an `ownerId` that no longer matches a user. Login then cannot open those businesses, because `findTenantForSession` in `lib/auth/tenant.ts` requires both the user and `businesses.ownerId === users._id`.

The cause of the deletion was not investigated in the database. This assessment does not blame a script, a test, or an operator.

---

## A. MongoDB Atlas backup availability

The repository has no Atlas project file, backup schedule, snapshot inventory, or restore runbook. Backup availability for this cluster is **NOT VERIFIED**.

What to read in the Atlas UI, and only there:

| Question | How to answer it | Status in this assessment |
|---|---|---|
| Are snapshots enabled? | Atlas → the cluster that holds `callai` → Backup. Cloud Backup must show a schedule and at least one completed snapshot. | **NOT VERIFIED** |
| Is point-in-time recovery available? | Same Backup page. Continuous backup / point-in-time restore is an Atlas feature on clusters where Cloud Backup is enabled. Shared and Flex tiers often do not have it. This project’s tier was not inspected. | **NOT VERIFIED** |
| Earliest recoverable timestamp | The oldest completed snapshot time, or the start of the continuous-backup window if point-in-time restore is on. | **NOT VERIFIED** |
| Latest recoverable timestamp | The newest completed snapshot, or “now” minus Atlas’s backup lag if point-in-time restore is on. A time after the deletion is not a recovery point for users and subscriptions. | **NOT VERIFIED** |
| Can the restore target be a separate cluster? | Atlas Cloud Backup can restore a snapshot to a **new** cluster. That is the only restore shape this plan allows. An in-place restore onto the cluster that holds `callai` is rejected. | Capability is an Atlas product behavior. Whether **this** project’s backup is enabled is **NOT VERIFIED**. |
| Can a single collection be restored after that? | The isolated cluster is the place where collection-level work happens. Copy `users` and `subscriptions` out of that copy, compare them, and only later insert missing documents into `callai`. Do not use Atlas “restore this snapshot” as a way to replace `callai`. | Procedure defined below. Not performed. |

If the Backup page shows no snapshots and no continuous backup, there is no Atlas recovery point. Section D then applies in full. Do not invent a dump, and do not recreate users.

Also preserve the damaged database before any later restore work: take a new snapshot, or an Atlas backup of the cluster **as it is today**, and label it `callai-before-recovery`. That snapshot is evidence. It is not the source of the missing users. Do not restore it onto itself.

---

## B. Recovery requirements

### Safest recovery point

A timestamp cannot be chosen from this repository. The deletion time is unknown.

The safest point, once Atlas is visible, is the **latest** snapshot or point-in-time moment that still satisfies all of these:

1. `users` contains documents.
2. `subscriptions` contains documents, and any row that was paid has a non-null `providerSubscriptionId`.
3. The moment is before the deletion. A backup taken after the collections were emptied cannot bring the users back.
4. Among backups that pass 1–3, prefer the newest one. An older backup is missing more of the businesses, leads, and calls that may have been created later. Those later operational records must stay in the current database, which is why the whole database is not replaced.

If no backup contains both collections, stop. There is no safe recovery point.

Do not choose a point because it “looks about right.” Do not use a SQLite file (`DATABASE_URL`, `prisma/migrations`) as a stand-in. That schema is not the runtime database.

### Collections

Runtime collection names come from `lib/models/mongoose.ts`, `lib/billing/checkout-service.ts`, `lib/billing/capacity.ts`, and `lib/voice-test/sessions.ts`.

**Restore candidates** (missing, or useful only as evidence for the missing rows):

| Collection | Why it is in scope |
|---|---|
| `users` | Reported deleted. Holds `_id`, `email`, `passwordHash`, `sessionVersion`. Without the original `_id`, `businesses.ownerId` cannot be reattached. |
| `subscriptions` | Reported deleted. Holds `businessId`, `plan`, `status`, `providerCustomerId`, `providerSubscriptionId`, and the period dates. |
| `checkout_locks` | May still exist. `providerSubscriptionId`, `businessId`, `plan`, and `attemptId` are local evidence for a Razorpay id. Use them to confirm a backed-up subscription. Do not treat a lock alone as a new subscription row. |

**Do not restore over the live copies.** Compare only:

| Collection | Link used in the check |
|---|---|
| `businesses` | `_id`, `ownerId`, `updatedAt` |
| `business_knowledge` | `businessId` |
| `agents` | `businessId` |
| `leads` | `businessId` |
| `calls` | `businessId`, `leadId`, `agentId` |
| `call_results` | `callId` |
| `appointments` | `businessId` |
| `campaigns` | `businessId` |
| `campaign_leads` | `campaignId`, `leadId` |
| `follow_ups` | `businessId` |
| `billing_usages` | `businessId` |
| `privacy_audit_events` | `businessId`, `actorUserId` |
| `browser_voice_tests` | `businessId` |
| `usage_holds` | `businessId` |
| `razorpay_webhook_events` | The live webhook handler does not write this collection. It may be empty even in a good backup. Do not expect it to reconstruct subscriptions. |
| `rate_limits` | Operational counters, including Razorpay event-id claims (`rzp:` keys). Not customer records. Do not restore them over the live collection. |

### How user ids and ownership will be validated

All of this happens on the isolated restore and on a **read-only** export of the current `businesses` ids and `ownerId` values. It does not run in this assessment.

A recovered user is acceptable only when:

1. The document comes from the chosen backup, unchanged, including `_id`, `email`, and `passwordHash`.
2. `users.email` is unique inside that backup.
3. At least one current `businesses` document has `ownerId` equal to that `users._id`, **or** the backup’s own `businesses` document with that `ownerId` has the same `_id` as a business that still exists. The business `_id` is the join key. The business name is not.
4. If the current `ownerId` and the backup `ownerId` for the same business `_id` differ, do not pick a winner in this step. Record the conflict and stop that business. Do not assign the business to a different user.

A business whose `ownerId` appears in neither the current `users` collection nor the backup `users` collection stays orphaned. Do not create a user for it.

Password hashes, reset-token hashes, and `sessionVersion` come from the backup document only. When a later, approved copy inserts that user, clear `passwordResetTokenHash` and `passwordResetExpiresAt`, and set `sessionVersion` to the backup value plus one. That prevents a restored reset link or an old session cookie from becoming valid again. That write is not part of this assessment.

### How subscriptions will be matched to Razorpay

The local row is defined in `subscriptionSchema`. Checkout stores Razorpay notes `product`, `plan`, `businessId`, and `attemptId` (`lib/billing/checkout-service.ts`). The webhook updates the row it finds by `providerSubscriptionId`. That field is not unique in the schema.

A subscription document may be copied back only if every line below is true:

1. The document’s `_id`, `businessId`, and `providerSubscriptionId` come from the backup, not from a new insert.
2. `businessId` equals the `_id` of a business that still exists in the current database.
3. `providerSubscriptionId` is a non-empty string that was already on that backup document.
4. A later, approved, read-only Razorpay fetch of **that same id** returns a subscription.
5. If Razorpay returns `notes.businessId`, it equals `subscriptions.businessId`. If it returns `notes.attemptId`, and a `checkout_locks` document exists for that business, the attempt id matches.
6. The Razorpay plan id matches the backup `plan` (`STARTER` or `GROWTH`) for the mode (test or live) that owns the keys. A test-mode id must not be attached to a live plan, or the reverse.
7. If two backup rows share one `providerSubscriptionId`, copy neither until a person chooses the row whose `businessId` matches Razorpay notes. Do not keep both.

If the backup row has no `providerSubscriptionId`, do not look for “the” Razorpay subscription by customer name, email, amount, or date. Leave the row unrestored, or restore it only as a non-entitled historical row with `providerSubscriptionId` still null and status not changed into `ACTIVE`. A null period end with status `TRIALING` grants free access in `subscriptionIsEntitled` (`lib/billing/usage.ts`). Do not insert a `TRIALING` row to fill a gap.

Razorpay can show a subscription that is absent from the backup. That id may be copied into `callai` only when a surviving `checkout_locks` document already stores that same `providerSubscriptionId` and the same `businessId`, and the Razorpay fetch agrees. Otherwise it is not a match. Do not guess the id.

`providerCustomerId` is copied only when it is already on the backup row or on the Razorpay object fetched by the known subscription id. Do not search customers by email and attach the first result.

### Records that must not be overwritten

Do not replace the `callai` database. Do not drop a collection. Do not run a restore with a drop or overwrite flag. Do not update a surviving document in place.

Leave these current documents as they are, even if a backup has an older copy of the same `_id`:

- Every `businesses` document
- Every `business_knowledge`, `agents`, `leads`, `calls`, `call_results`, `appointments`, `campaigns`, `campaign_leads`, and `follow_ups` document
- Every `billing_usages`, `usage_holds`, `browser_voice_tests`, `privacy_audit_events`, and `checkout_locks` document that still exists
- `rate_limits`
- Any `users` or `subscriptions` document that is still present. Insert a backup document only when its `_id` is absent. If the same `_id` exists in both places and the fields differ, stop and record a conflict. Do not overwrite.

Operational data created after the recovery point exists only in the current database. Overwriting those collections with the backup would delete that newer work. That is the failure this plan is written to avoid.

---

## C. Recovery procedure

Nothing in this section is authorized yet. Each write step needs a separate approval after the read-only checks are reviewed.

### 1. Keep the original cluster unchanged

- Confirm the application is not running a test suite, migrate, seed, or the SQLite-to-Mongo dry-run against `callai`.
- In Atlas, take a snapshot of the cluster in its current state and label it as the pre-recovery evidence snapshot.
- Do not restore that snapshot onto this cluster.

### 2. Create an isolated restore target

- In Atlas Backup, restore the **chosen earlier** snapshot or point-in-time to a **new** cluster.
- Name the new cluster so it cannot be confused with production, for example `callai-recovery`.
- Use a database user that can read that new cluster and cannot authenticate to the original cluster.
- Do not change the application’s `MONGODB_URI`. The app keeps pointing at the original database.

### 3. Validate the restore without touching `callai`

On `callai-recovery` only, record counts and id sets. Do not print passwords, hashes, or connection strings.

- Count `users`, `subscriptions`, and `businesses`.
- List `users._id` and `users.email` uniqueness. Fail the backup if emails collide.
- List `businesses._id` and `businesses.ownerId`.
- List `subscriptions._id`, `businessId`, `plan`, `status`, and whether `providerSubscriptionId` is present. Do not paste the provider ids into chat logs if the review is shared widely. The operator doing the Razorpay fetch needs them. The assessment file must not gain them.
- Mark every business whose `ownerId` is missing from `users`.
- Mark every subscription whose `businessId` is missing from that backup’s `businesses`.

Separately, a **read-only** export of the original database’s `businesses` (`_id`, `ownerId`, `updatedAt`) and of the `_id` sets of `users` and `subscriptions` is required for the comparison. That export is a later approved step. It was not done here. Until it exists, overlap counts are **NOT VERIFIED**.

### 4. Compare restored users and subscriptions with surviving businesses

Join on ids, not names.

| Check | Pass condition |
|---|---|
| Owner link | Current `businesses.ownerId` equals a restored `users._id` |
| Same business | That user owned a backup business with the same `_id` as the current business |
| Owner changed | Current and backup `ownerId` differ for one business `_id` → conflict, do not copy |
| No user anywhere | `ownerId` missing from current users and from the backup → orphan, do not create a user |
| Subscription target | Restored `subscriptions.businessId` equals a current `businesses._id` |
| Extra subscription | Backup `businessId` is not in the current businesses → do not insert |
| Already present | Same `subscriptions._id` or `users._id` still exists in `callai` → do not overwrite |

Produce a review table with four labels only: `insert`, `already-present`, `conflict`, `unrecoverable`. No row labeled `insert` is written during the review.

### 5. Collection-level recovery plan, after approval

Approved inserts, and only inserts:

1. Insert missing `users` documents from the isolated copy. Keep `_id`, `name`, `email`, and `passwordHash`. Clear reset-token fields. Set `sessionVersion` to the backup value plus one.
2. Insert missing `subscriptions` documents that passed the Razorpay match in section B. Keep `_id` and `businessId`. Do not change `status` into `ACTIVE` unless the backup status was already `ACTIVE` or `PAST_DUE` **and** the Razorpay fetch shows a captured payment and a period end. If Razorpay shows the subscription cancelled or halted, keep the non-entitled status even if the backup said `ACTIVE`.
3. Do not insert a subscription that fails the Razorpay match. Record it as unrecoverable or as unpaid history with a null provider id, never as `ACTIVE`.
4. Do not update `businesses` or any other surviving collection.
5. Stop on the first duplicate-key error. A duplicate means the “missing” judgment was wrong.

`checkout_locks` are not copied over existing locks. They are read as evidence.

### 6. Approval gate

Copying into `callai` requires a new explicit approval after the review table exists. This document is not that approval. Until then, no restore, import, export, or write is allowed.

---

## D. Recovery limitations

These cannot be recovered by guessing, and must not be recreated from memory or from the Razorpay dashboard alone:

- A user who is in neither the current database nor the chosen backup. A new registration would be a new `_id` and would not own the old business.
- A password hash that is not on the backup document. Do not set a new password inside the recovery insert. The person can use the existing forgot-password flow only after the original user row is back and mail is known to work.
- A subscription with no `providerSubscriptionId` on the backup and no matching `checkout_locks.providerSubscriptionId`. Amount, date, or email is not an id.
- A Razorpay subscription whose notes do not contain the CallAI `businessId`, unless the id is already stored on a backup subscription or a checkout lock.
- Businesses, leads, calls, and campaigns created after the recovery point, if someone were to overwrite those collections. They are protected by not restoring those collections. They are not “in the backup.”
- Webhook history in `razorpay_webhook_events`, if the handler never wrote it. Idempotency keys that lived only in `rate_limits` are not a billing ledger.
- Session cookies from before the deletion. They must stay invalid. Raising `sessionVersion` on insert is what enforces that.
- Any row lost in a gap where Atlas has no snapshot and no point-in-time coverage. If section A comes back as “no backups,” the deleted users and subscriptions are **unrecoverable**. Do not fill them in.

If Atlas has backups but the newest intact one is old, recovery can restore accounts that existed at that moment and cannot restore accounts created after it. Those later businesses remain in `callai` without owners until a person decides, in a separate approval, to leave them orphaned or to handle them outside this procedure. They are not given a fabricated owner.

---

## What this assessment did not do

- No MongoDB connection and no read of `MONGODB_URI`
- No Atlas login, so snapshot and point-in-time facts are **NOT VERIFIED**
- No `mongodump`, `mongorestore`, snapshot restore, script, test, or migration
- No application code change
- No users or subscriptions created

The next allowed step is an Atlas backup-page reading: snapshots yes or no, point-in-time yes or no, earliest and latest recoverable times, and the cluster tier. That reading still must not restore anything. Copying data back into `callai` waits for another approval after the isolated comparison table exists.
