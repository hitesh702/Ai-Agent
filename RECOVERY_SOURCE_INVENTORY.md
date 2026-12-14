# CallAI — Recovery source inventory

**Date:** 13 December 2026  
**Scope:** Read-only search for copies of the deleted `users` and `subscriptions` documents.  
**Not done:** No connection to the `callai` database or to any MongoDB server. `MONGODB_URI` was not read. No insert, update, delete, restore, export, or import. No replacement users or subscriptions were created. No passwords, tokens, emails, names, or provider ids are printed here.

SQLite files were opened with a read-only URI (`mode=ro`) so row counts and timestamp ranges could be checked. That is a local file read, not a MongoDB connection.

---

## Conclusion

**No genuine recovery source for the deleted Atlas `users` and `subscriptions` was found.**

The only files that contain user rows are local SQLite databases from the Prisma era, including copies named as pre-MongoDB backups. Every one of those files has an empty `Subscription` table and no `providerSubscriptionId`. They are development databases, not a dump of the Atlas database named `callai`. They are not verified to be the same people or the same ids as the deleted production documents.

No mongodump, mongoexport, BSON, CSV, or JSON export of users or subscriptions was found. Git history has no deleted seed file of those records. Application logs that were searched do not contain user or subscription documents. The local MongoDB data directory does not contain the name `callai`.

Do not import these SQLite files into `callai`.

---

## Candidates

| Source | File type | Original or test | Users / subscriptions | Verified without production? | Next safe step |
|---|---|---|---|---|---|
| `prisma/dev.db` | SQLite | Development mix. Not an Atlas dump. | 18 users, 17 businesses, **0 subscriptions** | Counts and links inside this file only. Match to surviving Atlas businesses is **not** verified. | Keep the file. Do not import. A later approved step may compare `User.id` to `Business.ownerId` against an isolated copy of current businesses. |
| `prisma/dev.db.backup-before-mongodb-20261108-100245` | SQLite | Same family. Filename says it was taken before a MongoDB migration. | 17 users, 16 businesses, **0 subscriptions** | Same limit. | Best labeled pre-migration snapshot in this set. Still not a subscription source. Do not import. |
| `prisma/dev.db.backup-before-mongodb-migration` | SQLite | Same bytes and counts as the 8 Nov 2026 file above (372,736 bytes, same user timestamp range). | 17 users, 16 businesses, **0 subscriptions** | Duplicate of the row above, from counts and timestamps. Checksums were not computed. | Treat as a second copy of that snapshot, not as new records. |
| `prisma/dev.db.backup-before-mongodb` | SQLite | Earlier pre-migration copy. | 14 users, 13 businesses, **0 subscriptions** | Same limit. | Do not import. Superseded by the 8 Nov file if ids are a subset. Not checked id-by-id. |
| `prisma/dev.db.backup-20261030` | SQLite | Development backup. | 13 users, 12 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `prisma/dev-backup-20261021-093011.db` | SQLite | Development backup. | 12 users, 11 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `prisma/dev.db.backup` | SQLite | Development backup. | 11 users, 10 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `prisma/dev-backup-20261015-194801.db` and `prisma/dev.db.bak-before-migrations-20261013-093614` | SQLite | Development backups. Same user count. | 10 users, 9 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `prisma/dev.db.bak-20261002*` and `prisma/dev.db.bak-20261003*` | SQLite | Development backups. Three files, same counts. | 9 users, 9 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `prisma/dev.db.bak-20260929163457`, `...171219`, `...20260930072351` | SQLite | Development backups. Three files, same counts. More example-like emails than later files. | 21 users, 21 businesses, **0 subscriptions** | Same limit. The higher example-like count means this set is a worse production candidate, not a better one. | Do not import. |
| `prisma/dev.db.bak-20260929112313` | SQLite | Development backup. | 17 users, 17 businesses, **0 subscriptions** | Same limit. | Do not import. |
| `dev.db` at the repo root | Empty file, 0 bytes | None | None | Yes | Ignore. |
| `/usr/local/var/mongodb` | Local mongod WiredTiger directory (`dbPath` in `/usr/local/etc/mongod.conf`, bind localhost only) | Not identifiable as CallAI | Catalog text does **not** contain `callai`. No `callai.users` or `callai.subscriptions` string. | The directory was not opened as a database. | Do not start `mongod` or run a query against it for this recovery. It is not a demonstrated copy of Atlas `callai`. |
| `/usr/local/var/log/mongodb/mongo.log` and `output.log` | MongoDB server logs | Not CallAI documents | The string `callai` occurs 0 times in both files. | Yes, by search. Log lines were not copied. | Do not mine the 54 MB log for other projects’ data. |
| Repository JSON / CSV / BSON | `package.json`, `package-lock.json`, `tsconfig.json`, `production-audit.json` | `production-audit.json` is an npm audit report | No user or subscription documents | Yes | Ignore. |
| mongodump / mongoexport outputs | None found under the project, Desktop (depth 3), or Downloads (depth 3) | None | None | Yes | If a dump exists in Atlas or another disk, it was not on this machine in the paths searched. |
| Git history | Commit `0a1b252` deletes an old `frontend/` tree, including `node_modules` | Not customer data | No deleted seed, user JSON, or subscription dump in history | Yes | Do not restore `frontend/node_modules`. |
| `.github/workflows/ci.yml` | CI config | Placeholder | `MONGODB_URI` points at `127.0.0.1` port 9 and database name `smartcall_production`. The address is unreachable. The workflow does not create that database. | Yes. The value is a placeholder, not a copy of data. | Do not treat CI as a database. |
| `tests/` and `lib/**/*.test.ts` | Test source | Test data created only when tests run | No stored user or subscription fixtures on disk. Tests insert through the app database when executed. | Yes | Do not run the suite. It writes to whatever `MONGODB_URI` is set to. |
| `.next/dev/logs` | One dev log file | Not a dump | 0 files mention `passwordHash` or `providerSubscriptionId` | Yes | Ignore. |
| `scripts/dry-run-sqlite-to-mongodb.ts` | Script | Not a data file | It knows how to read SQLite and talk to MongoDB. It was not run. | Yes | Do not run it. |

`prisma/dev.db*` is gitignored, so these SQLite files exist only on this disk. They are not in Git.

---

## What the SQLite files actually contain

All 16 non-empty files under `prisma/` have a `User` table and a `Subscription` table. In every file:

- `Subscription` count is **0**.
- Non-null `providerSubscriptionId` count is **0**.
- Every `Business.ownerId` matches a `User.id` inside that same file (0 orphans inside the file).
- Every user row has a non-empty `passwordHash`. The hashes were not read or printed.
- Earliest `User.createdAt` in the set is **2026-09-16**.
- Newest `User.updatedAt` is in `prisma/dev.db`: **2026-11-16**.
- The named pre-Mongo copies stop at **2026-11-07**.

An email heuristic (`@example.com`, `@test.`, or a local part starting with `test`) was used only to avoid calling the rows production. It is not proof either way.

| File | Users | Example-like emails | Other emails | Businesses |
|---|---|---|---|---|
| `prisma/dev.db` | 18 | 3 | 15 | 17 |
| 8 Nov 2026 pre-Mongo copies (2 files) | 17 | 3 | 14 | 16 |
| `prisma/dev.db.backup-before-mongodb` | 14 | 3 | 11 | 13 |
| `prisma/dev.db.backup-20261030` | 13 | 3 | 10 | 12 |
| `prisma/dev-backup-20261021-093011.db` | 12 | 3 | 9 | 11 |
| `prisma/dev.db.backup` | 11 | 3 | 8 | 10 |
| 13–15 Oct backups (2 files) | 10 | 3 | 7 | 9 |
| 2–3 Oct backups (3 files) | 9 | 2 | 7 | 9 |
| 29–30 Sep backups with 21 users (3 files) | 21 | 14 | 7 | 21 |
| `prisma/dev.db.bak-20260929112313` | 17 | 10 | 7 | 17 |

“Other emails” means the address did not match the example pattern. That includes ordinary development accounts. It does **not** mean those rows are the deleted Atlas customers. No email address is listed in this report.

These files also contain leads, calls, agents, and campaigns from the SQLite period. Those tables were not exported. They must not be written over surviving Atlas collections.

---

## Search locations

1. **Current repository.** Models define `users` and `subscriptions`, but the repo does not store those documents. Audit markdown describes the incident and does not include ids.
2. **Local project backup folders.** The `prisma/` SQLite copies above are the only backup files found. No `backups/` or `dumps/` directory in the project.
3. **Local MongoDB data directory.** `/usr/local/var/mongodb` exists and is the configured `dbPath`. It was not opened with `mongod` or a shell. A string search of the catalog file and of the server logs found no `callai`.
4. **JSON, BSON, CSV, backup files.** No BSON, CSV, or user/subscription JSON export in the project.
5. **mongodump / mongoexport.** No output files found in the project, or by filename under Desktop and Downloads at depth 3.
6. **Git history.** No deleted seed or sample user/subscription data file. `prisma/dev.db*` never entered Git.
7. **Application logs.** `.next/dev/logs` has no `passwordHash` or `providerSubscriptionId`. MongoDB server logs have no `callai` string.
8. **Test fixtures and seed data.** No fixture directory. Tests build rows in code and persist them only if the suite runs. They are not production records.
9. **Deployment configuration.** One CI workflow uses a placeholder URI and the database name `smartcall_production` on an unreachable port. No Docker, Vercel, or Atlas backup config with a previous environment’s data.

Atlas snapshot and point-in-time availability remain **NOT VERIFIED**. That check is in `DATABASE_RECOVERY_ASSESSMENT.md` and was not repeated against Atlas here.

---

## Why these sources cannot replace the deleted documents

- A user can be reattached to a surviving business only when `Business.ownerId` equals that user’s original `_id`. The SQLite `User.id` values might be those ids, because the app used the same string ids before the Mongo migration. That is a hypothesis. It was not checked against the live `businesses` collection, because that collection was not opened.
- Even if some SQLite user ids match, accounts created in MongoDB after 16 November 2026 are absent from `prisma/dev.db`. Accounts created after 7 November 2026 are absent from the named pre-Mongo backups.
- Subscriptions are absent from every local file that was found. There is no `providerSubscriptionId` to match to Razorpay. Creating a subscription from a plan name, a date, or an email would be a guess. Do not do that.
- Importing SQLite businesses, leads, or calls on top of Atlas would risk overwriting records that survived the deletion.

The next safe step is still the one in the recovery assessment: look at Atlas Backup for a snapshot from before the deletion, and restore it only to a new cluster after a separate approval. These SQLite files do not change that step. They are not approval to copy anything into `callai`.
