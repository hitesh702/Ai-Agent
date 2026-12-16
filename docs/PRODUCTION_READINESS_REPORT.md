# Production readiness

This report covers the uncommitted work on `fix/security-dependencies`. The automated Node 22.24.0 suite on this code passed. Production launch is still blocked by owner configuration.

## What changed

Recording deletion now has a durable row per business and call. Application playback stops when that row is stored. Vapi is called only after that, and outside a MongoDB transaction. A completion audit is written only when the provider returns confirmation. HTTP 404 is not confirmation. Webhooks cannot put the URL back. An already issued provider URL is not revoked by this application.

Rate limits no longer trust a client-supplied forwarded IP. Set `TRUSTED_PROXY_HOPS` only after the proxy is understood.

## Readiness

| Area | Verdict | Why |
|---|---|---|
| Local development of the previous baseline | PASS | 467 unique tests, Node 22.24.0, build 75 pages, zero advisories. That run predates this diff. |
| This working tree, automated checks | PASS | Node 22.24.0: unit 187/187, integration 321/321 exit 0, security 28/28 inside the 321, typegen, tsc, eslint, production build, and both audits exit 0. Unique tests are 508. |
| Browser voice demonstration | NOT VERIFIED | Unchanged this session. Last full run had passed the voice integration file. |
| Real outbound calling | BLOCKED | No live Vapi call was placed. Indian number provisioning is not verified. |
| Razorpay Test Mode | NOT VERIFIED | Not exercised this session. Do not activate a plan from the browser return alone. |
| Razorpay Live Mode | BLOCKED | The application can boot with `RAZORPAY_ENV=live` and a matching live key and plan ids. No live payment was made, and a test subscription cannot be activated as live. |
| Email delivery | NOT VERIFIED | SMTP was not used to send mail. |
| WhatsApp delivery | BLOCKED | Official Cloud API code is present and disabled by default. No WhatsApp account or approved template was used, and no message was sent. |
| Security readiness | FAIL | Recording deletion and forwarded-IP handling are in place. A full route audit (Phase 1.4) was not done. Cron hosting and proxy hops are still open. |
| Production deployment | FAIL | Full verification of this tree is outstanding. Backup, hop count, secrets, and schedulers are operator steps. |
| Pilot onboarding | BLOCKED | Depends on deployment, calling, billing, and email. |
| Commercial launch | FAIL | External providers and the remaining product audit are not done. Pricing was not changed. |

## Known limitations

- MongoDB cannot make a Vapi delete atomic. HTTP 2xx on a single-call delete is acceptance (`ACCEPTED`), not proof the recording file is gone. Completion requires a later recording lookup that returns 404. A crash after that 2xx keeps access blocked and the next pass verifies without sending another delete. A lookup that still returns a recording URL does not complete. A 404 on the delete itself, or a bulk `ids` acknowledgement, does not complete. A timeout followed by a later 404 also does not complete, because that 404 does not prove the recording was removed.
- Clearing our URL does not invalidate a signed URL that was already handed out.
- `DELETE /call/{id}` is the Vapi operation in this client. Repeating it is not documented here as idempotent.
- Business deletion does not remove `recording_deletions` rows.
- Without `TRUSTED_PROXY_HOPS`, IP rate limits are skipped. Registration, contact, password reset, email verification, and rejected webhooks still have email, token, or global limits. Those limits do not read forwarding headers. Login and forgot-password email limits remain.
- Legal compliance is not established by these features.

## Recommended commits

Do not commit until review.

1. `Record recording deletion before calling the provider.`

   A durable per-call deletion row hides the recording immediately, and the completion audit is written only after the provider confirms deletion.

2. `Ignore forwarded client IPs unless proxy hops are configured.`

   Rate limits no longer trust a caller-supplied X-Forwarded-For address.

## Owner actions

- Review the diff.
- Run the Node 22.24.0 verification before any deploy.
- Back up production before the first boot that creates `recording_deletions`.
- Add the recording reconcile route to the scheduler.
- Verify the proxy, then set `TRUSTED_PROXY_HOPS`.
- Rotate secrets that may have been exposed earlier.
- Do not treat this build as a commercial launch.
