# External configuration

Values below are names only. Do not paste live secrets into the repo, logs, or tickets.

| Name | Role | Status |
|---|---|---|
| `MONGODB_URI` | Production database. Name must be `smartcall_production`. | Required. Not verified from this session. |
| `AUTH_SECRET` | Session signing. At least 32 characters. | Required. |
| `APP_URL` | Public https origin. | Required. |
| `SUPPRESSION_HMAC_SECRET` | Phone identity key. At least 32 characters and different from `AUTH_SECRET`. | Required before production boot. |
| `SUPPRESSION_HMAC_VERSION` | Current key version. | Required with the secret. |
| `SUPPRESSION_HMAC_PREVIOUS` | `version:secret` pairs for old keys. | Keep during rotation. |
| `CRON_SECRET` | Scheduler header `x-cron-secret`. At least 16 characters. | Required for unattended jobs. |
| `OPS_MONITORING_SECRET` | Header `x-ops-secret` for `GET /api/ops/status`. The same header also covers the temporary `GET /api/ops/network-diagnostics` route. At least 32 characters and different from `CRON_SECRET` and `AUTH_SECRET`. | Required before production boot. Does not authorize scheduler jobs. |
| `TRUSTED_PROXY_HOPS` | How many proxies append `X-Forwarded-For`. | Leave empty until the host is verified. |
| `VAPI_API_KEY` | Vapi API. | Required for real calls. Not used by tests. |
| `VAPI_PHONE_NUMBER_ID` | Outbound number. | Required for real calls. Indian mobile calling is not assumed. |
| Vapi webhook secret / per-call token | Webhook authentication. | Must stay enforced. |
| `RAZORPAY_ENV` | `test` (default) or `live`. | Required before choosing a mode. Live also needs `RAZORPAY_LIVE_STARTER_PLAN_ID` and `RAZORPAY_LIVE_GROWTH_PLAN_ID`. |
| Razorpay key id, key secret, webhook secret, plan ids | Subscriptions. | Test and live values must not be mixed. Not exercised with real payments. |
| `RETENTION_JOB_ENABLED` | Must be exactly `true` before the retention route deletes data. | Optional until a legal retention policy is approved. |
| `ALERT_WEBHOOK_URL` | Optional generic alert destination. | Used when Telegram is disabled or Telegram returns a definite rejection. Not used after Telegram acceptance or a timeout. Not a public health check. |
| `TELEGRAM_ALERTS_ENABLED`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Telegram operational alerts. Off unless the flag is exactly `true`. | Token and chat id stay on the server. Required at boot only when enabled. |
| `OPS_NETWORK_DIAGNOSTICS_ENABLED` | Temporary fixed-host connectivity check. Off unless exactly `true`. | Does not read Telegram or Resend credentials. Disable and remove the route after the check. |
| `WHATSAPP_ENABLED` and `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_TEMPLATE_FOLLOWUP`, `WHATSAPP_TEMPLATE_APPOINTMENT` | Official WhatsApp. | Leave disabled until templates are approved. |
| `EMAIL_PROVIDER` | `resend` or `smtp`. Blank selects Hostinger SMTP. | Set `resend` for production HTTPS mail. A Resend failure does not fall back to SMTP. |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `EMAIL_REPLY_TO` | Resend HTTPS mail. From address `noreply@mail.smartcall.in`. Reply-to `info@smartcall.in`. | Required before production boot when the provider is `resend`. The key is server-only. |
| SMTP host, user, password, from address | Hostinger mailbox. Kept for `EMAIL_PROVIDER=smtp` and rollback. | Failures must not block the main request. Not sent for real in tests. |
| `OPENAI_API_KEY` | Summaries, if that path is enabled. | Confirm before promising summaries. |

## Must be done outside this repository

- Rotate any credential that has appeared in a shell, ticket, or old env file.
- Prove Render's forwarded-header behavior, then set `TRUSTED_PROXY_HOPS`.
- Schedule the four POST routes in the deployment checklist.
- Provision an Indian calling number only through the provider's supported process.
- Complete Razorpay test-mode and live-mode account checks without treating a browser success redirect as payment.
- Publish SPF, DKIM, and DMARC before relying on email delivery.
- WhatsApp needs an official Business Platform account and approved templates. There is no live WhatsApp sender in this session's work.

## Explicitly not done

- No production MongoDB connection.
- No production migration.
- No real call, payment, email, WhatsApp message, or provider recording delete.
