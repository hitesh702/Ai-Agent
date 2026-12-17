# Deployment checklist

Do not deploy this working tree until the full Node 22.24.0 verification passes and the items below are done. Nothing in this session was deployed.

## Before the build

- [ ] Re-run unit, integration, security, typecheck, lint, production build, and both npm audits on isolated Node 22.24.0.
- [ ] Confirm `MONGODB_URI` uses database name `smartcall_production`.
- [ ] Confirm `AUTH_SECRET` and `SUPPRESSION_HMAC_SECRET` are set, at least 32 characters, and different.
- [ ] Keep `SUPPRESSION_HMAC_PREVIOUS` until a planned rotation is finished. Do not drop a version that still has stored phone HMACs.
- [ ] Leave `TRUSTED_PROXY_HOPS` empty until the host's `X-Forwarded-For` behavior is observed. Then set the hop count. Do not guess Render.
- [ ] Set `CRON_SECRET` to at least 16 characters.
- [ ] Set `OPS_MONITORING_SECRET` to at least 32 characters. It must be different from `CRON_SECRET` and `AUTH_SECRET`. Generate it in the host secret store. Do not commit it.
- [ ] Point webhooks at `https://<host>` using `APP_URL`.

## Database

- [ ] Take a backup of the production database before the first boot of this build.
- [ ] The new collection is `recording_deletions`.
- [ ] The unique index is `recording_deletion_one_per_call` on `{ businessId: 1, callId: 1 }`.
- [ ] The app builds that index on first use through Mongoose `init()`. No migration script was run.
- [ ] Do not run the historical phone-suppression backfill against production from this repo state without a separate reviewed plan.

## Scheduler

These routes are not on an in-process timer. An external scheduler must call them with `x-cron-secret`:

- [ ] `POST /api/campaigns/process`
- [ ] `POST /api/followups/process`
- [ ] `POST /api/privacy/opt-outs/reconcile`
- [ ] `POST /api/privacy/recording-deletions/reconcile`
- [ ] `POST /api/privacy/retention/run` only after `RETENTION_JOB_ENABLED=true` and a written retention decision. Until then the route returns skipped.
- [ ] `GET /api/ops/preflight` with `x-cron-secret` and review any `manual_review` row. Do not drop indexes from that report.

`GET /api/ops/status` is not one of those jobs. Call it with header `x-ops-secret` set from `OPS_MONITORING_SECRET`. Do not send `OPS_MONITORING_SECRET` to the routes above, and do not send `CRON_SECRET` to the status route. Leave `GET /api/monitoring` as the public health check. Do not point a platform health check that cannot send headers at `/api/ops/status`. A successful status poll can post a short count summary to `ALERT_WEBHOOK_URL` at most once every 15 minutes per alert name.

Campaign and follow-up processing also run both reconcilers for the business they touch. That does not replace a scheduler for quiet tenants.

## After deploy

- [ ] Hit the health endpoint over HTTPS.
- [ ] Confirm the app started and did not refuse the database name.
- [ ] Send one signed test webhook only in a non-production provider project.
- [ ] Watch logs for `provider.error` on `deleteCallArtifacts` and `reconcileRecordingDeletion`. Logs must not contain recording URLs.

## Rollback

- [ ] Do not roll back to a build that skips phone suppression, consent, or recording-deletion checks.
- [ ] Redeploy the previous build only when that build still enforces those checks. A build that rejects `rzp_live_` will not boot if `RAZORPAY_ENV=live` is left set with a live key. Switch the key and `RAZORPAY_ENV` together.
- [ ] Leave `paymentEnvironment` on existing subscription rows. Missing values mean test.
- [ ] Leave `recording_deletions` in place. Old code ignores it. Do not drop it if any row is not `COMPLETED`.
- [ ] Restoring a database backup from before this build drops those rows. Provider deletes that were only recorded there would have to be reviewed by hand.
