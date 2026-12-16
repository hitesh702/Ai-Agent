# Test verification

Date: 2026-12-15. System Node remained v24.18.0. Tests used the disposable MongoDB launcher, not the shared mongod on port 27017 and not Atlas.

## Final Node 22.24.0 suite on this tree

Official `node-v22.24.0-darwin-x64` SHA-256 `c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741` matched. `process.execPath` was the extracted binary. System Node stayed v24.18.0.

| Check | Result | Exit |
|---|---|---|
| `npm ci` | 447 packages, 0 vulnerabilities | 0 |
| `npm test` | 187/187 | 0 |
| `npm run test:integration` | 321/321 | 0 |
| `npm run test:security` | 28/28, already inside the 321 | 0 |
| Prisma validate and generate | pass | 0 |
| `next typegen`, `tsc --noEmit`, eslint | pass | 0 |
| `npm run build` | webpack production build, 100 route rows | 0 |
| `npm audit` and `npm audit --omit=dev` | 0 vulnerabilities | 0 |
| `git diff --check` | clean | 0 |

Unique tests are 187 + 321 = 508. An earlier run of this same tree failed typecheck because an appointment status update referenced an undefined lead and the recording-deletion delegate had no `count`. Those two defects were fixed and this suite was run again on the corrected tree. No real payment, call, email, or WhatsApp message was made.

## Previous tree

## Measured on the previous tree

| Suite | Tests | Exit |
|---|---|---|
| Node 22.24.0 unit | 174 pass / 0 fail | 0 |
| Node 22.24.0 integration, counted across files | 315 pass after the redirect rerun | see progress doc |
| `lib/privacy/recording-deletion.integration.test.ts` | 15 pass / 0 fail | 0 |
| `lib/security/public-abuse.integration.test.ts` | 5 pass / 0 fail | 0 |
| `lib/security/app-security.test.ts` | 18 pass / 0 fail | 0 |

Recording coverage that passed:

- Provider HTTP 200 plus a recording lookup of 404 completes once and writes one `DATA_DELETED` audit.
- HTTP 200 while the recording lookup still returns a URL stays `ACCEPTED` and writes no completion audit.
- A later lookup of 404 completes without a second DELETE.
- A bulk `ids` acknowledgement does not complete.
- The provider call is not inside a MongoDB transaction.
- HTTP 500 and HTTP 404 do not complete.
- A timeout stores `provider_uncertain` and does not log the recording URL.
- An audit insert failure leaves the row recoverable; a later reconcile completes it once.
- One transient transaction retry does not write a second audit.
- A repeated delete does not call the provider again.
- Two overlapping deletes produce one provider call and one audit.
- A later webhook does not restore the URL.
- Another business gets 404 and no provider call.
- Retention clearing an old URL leaves the unresolved deletion row.

## Not measured this session

The previous baseline, before these edits, was:

- Unit 172/172
- Integration 295/295
- Security 28/28, already inside the 295
- Unique 467
- Node 22.24.0, TypeScript, ESLint, production build 75 pages, and both audits at zero vulnerabilities

That baseline does not cover this working tree. Do not add the new tests to 295 and call the full suite green until `npm run test:integration` is run again.

Expected unique count after a green full run is unit total plus integration total. The 28 security tests must not be added again. Recording deletion now has 14 tests. Public abuse limits add 4 integration tests. The session-expiry unit test adds 1 to the unit file.

## Isolated Node 22

Not run for this tree.
