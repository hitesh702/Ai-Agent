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
- [ ] Point webhooks at `https://<host>` using `APP_URL`. Authentication links use that same origin.
- [ ] Set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` (32+ characters), and `RESEND_FROM_EMAIL=noreply@mail.smartcall.in`. Set `EMAIL_REPLY_TO=info@smartcall.in`. Keep the Hostinger `SMTP_*` and `EMAIL_FROM` values in place for rollback. Do not put the API key in the client bundle.

## Email

- [ ] In Resend, confirm the domain `mail.smartcall.in` is verified and SPF, DKIM, and DMARC are published.
- [ ] Deploy with `EMAIL_PROVIDER=resend`. Production boot refuses a missing or short Resend key, an invalid sender, or an invalid reply-to. It does not open a mailbox connection during boot.
- [ ] After deploy, send one message only with approval: `npx tsx scripts/send-resend-test.ts --to <your-address> --confirm send-one`. The script prints provider acceptance and a message id. It does not write to the database. Inbox delivery is a separate check.
- [ ] Rollback without a code change: set `EMAIL_PROVIDER=smtp` (or remove it) and restart. Hostinger SMTP is unchanged. Do not leave both providers trying to send the same product event; the app uses only the selected provider.
- [ ] Leave `ENABLE_EMAIL_DIAGNOSTICS` unset. Do not point a public monitor at `POST /api/test-email`.
- [ ] `GET /api/monitoring` stays public and minimal. Email failures still increment the existing `smtp` counter, for both SMTP and Resend, and `GET /api/ops/status` still requires `OPS_MONITORING_SECRET`.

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

`GET /api/ops/status` is not one of those jobs. Call it with header `x-ops-secret` set from `OPS_MONITORING_SECRET`. Do not send `OPS_MONITORING_SECRET` to the routes above, and do not send `CRON_SECRET` to the status route. Leave `GET /api/monitoring` as the public health check. Do not point a platform health check that cannot send headers at `/api/ops/status`. A successful status poll can post a short count summary to `ALERT_WEBHOOK_URL`. The same alert name is claimed in `ops_alert_claims` for 15 minutes, and that claim survives a restart. When `TELEGRAM_ALERTS_ENABLED=true`, that poll sends one Telegram message instead. Telegram acceptance does not also call the webhook. A timeout or network error does not call the webhook either, because Telegram may already have accepted the message. A definite Telegram rejection uses the webhook once. This is not exactly-once delivery.

## Telegram alerts

- [ ] Leave `TELEGRAM_ALERTS_ENABLED=false` until the bot token and private chat id are in the host secret store.
- [ ] Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` only on the server. Do not put them in a client variable or a request URL that gets logged.
- [ ] Production boot fails if alerts are enabled and either value is missing or invalid. The error does not include the token or chat id.
- [ ] After deploy, and only with approval, run `npx tsx scripts/send-telegram-test.ts --confirm send-one`. It sends one synthetic message and writes nothing to the database.
- [ ] Rollback: set `TELEGRAM_ALERTS_ENABLED=false` and restart. After the stored 15-minute cooldown for an alert name ends, `ALERT_WEBHOOK_URL` is used again. Leave `ops_alert_claims` in place. Those documents contain alert names and timestamps, not customer data or the bot token.
- [ ] If the Render process is offline, the application cannot send a Telegram alert. Use the host's own uptime check for that case.
- [ ] A crashed sender blocks that alert name for at most 60 seconds. Another instance can send after that claim expires.
- [ ] If MongoDB is down, only the database-down alert is attempted, and only with a 15-minute cooldown inside that process. Another instance can send its own database alert. That emergency cooldown is lost on restart. Other alerts are skipped until the claim collection is writable.

## Temporary network diagnostic

`GET /api/ops/network-diagnostics` is off unless `OPS_NETWORK_DIAGNOSTICS_ENABLED=true`. It uses the same `x-ops-secret` header as `GET /api/ops/status`. It checks only `api.telegram.org:443` and `api.resend.com:443`. It does not read the bot token, chat id, or Resend key, and it does not send a Telegram message or an email. It does not write to MongoDB. Responses use `Cache-Control: no-store` and omit addresses, errors, and environment values. `https4` is an explicit IPv4 HTTPS GET with a 10 second budget. The other probes stay on a 3 second budget. Telegram `sendMessage` uses that same IPv4 HTTPS transport with certificate verification. It does not retry.

- [ ] Leave `OPS_NETWORK_DIAGNOSTICS_ENABLED=false` except during the check.
- [ ] Enable: set `OPS_NETWORK_DIAGNOSTICS_ENABLED=true` on the web service and restart. Do not mark it for the client build.
- [ ] Execute once: `curl -sS -D - "https://smartcall.in/api/ops/network-diagnostics" -H "x-ops-secret: $OPS_MONITORING_SECRET"`
- [ ] For `api.telegram.org`, compare `checks.https4` with `checks.fetch`. A passing `https4` status and a failing `fetch` confirms the IPv4 client. Do not send a Telegram message from this route.
- [ ] Disable: set `OPS_NETWORK_DIAGNOSTICS_ENABLED=false` and restart. The route then returns 404 after the same authentication check.
- [ ] Remove after the investigation: delete `app/api/ops/network-diagnostics/route.ts`, `lib/ops/network-diagnostics.ts`, and `lib/ops/network-diagnostics.test.ts`, remove the variable from the host and `.env.example`, and redeploy. Keep `lib/ops/network-error.ts` and the IPv4 Telegram client.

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
