# Restore drill runbook

Proves that a nightly encrypted backup in R2 can actually be turned back into a
working database — schema, RLS policies, grants, triggers, and data — inside a
bounded, measured recovery time. This is the only thing that makes the backup
pipeline (`scripts/backup-nightly.ts`) meaningful: an unverified backup is not
a backup.

## Cadence

Run this drill **quarterly**, and again after any schema migration that touches
RLS policies, grants, or the `revision` or `contact_access` immutability
triggers. Log every run in the table at the bottom of this document, whether
it passes or fails.

## Prerequisites

- A **fresh, empty** target Postgres instance the drill can freely `--clean`
  restore into. Never point this at a database anything else depends on —
  `pg_restore --clean` drops existing objects first. Locally this is the
  Docker Postgres from `docker-compose.yml` (`localhost:5433`); create a
  scratch database on it:
  ```
  createdb -h localhost -p 5433 -U postgres familytree_drill
  ```
- `pg_dump`/`pg_restore` (Postgres client tools) installed locally — same
  suite used by `scripts/backup-nightly.ts`. On macOS: `brew install
  libpq` (or `postgresql@16`) and ensure `pg_restore` is on `PATH`.
- Environment variables, sourced from wherever your team escrows production
  secrets (password manager / secrets vault — never from a file in this
  repo):
  - `DRILL_DATABASE_URL` — connection string for the fresh target database
    above (a superuser/owner role, so verification queries can read every
    tenant's rows unscoped by RLS — the same reasoning `MIGRATIONS_DATABASE_URL`
    uses in production).
  - `MIGRATIONS_DATABASE_URL` — the **production** owner connection. Used
    read-only, purely for the drill's comparison queries (row counts, spot
    checks, contact decrypt). The drill never writes to this connection.
  - `BACKUP_ENCRYPTION_KEY` — the escrowed key `scripts/backup-nightly.ts`
    used to encrypt the nightly dump. Base64, 32 bytes.
  - `CONTACT_ENCRYPTION_KEY` — the escrowed key used to encrypt
    `contact_method.value_encrypted`. Base64, 32 bytes.
  - `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` —
    read access to the backup bucket.

  In production, the simplest way to get all of these into your shell at once
  (except `DRILL_DATABASE_URL`, which should always point at your local
  scratch DB, never anything production-adjacent) is to inject the deployed
  `backup` service's environment via the Railway CLI. **But the injected
  `MIGRATIONS_DATABASE_URL` cannot be used as-is from a laptop:** its host is
  `postgres.railway.internal`, a private-network name that resolves only
  inside Railway. Run the documented form and the restore succeeds, then
  verification dies on `getaddrinfo ENOTFOUND postgres.railway.internal` —
  which is how this was found on 2026-08-12, the first time anyone ran the
  drill from a local machine against production.

  Rewrite the host onto the Postgres service's public TCP proxy, keeping the
  owner credentials (`DATABASE_URL` already points at the proxy, but with the
  `app_rw` role, which RLS would scope — the drill needs the owner):
  ```
  DRILL_DATABASE_URL="postgres://postgres:postgres@localhost:5433/familytree_drill" \
    railway run --service backup -- bash -c '
      export MIGRATIONS_DATABASE_URL=$(node -e "
        const u=new URL(process.env.MIGRATIONS_DATABASE_URL);
        const p=new URL(process.env.DATABASE_URL);
        u.hostname=p.hostname; u.port=p.port;
        console.log(u.toString());
      ")
      npx tsx scripts/restore-drill.ts
    '
  ```
  This runs the drill locally with the exact secrets the cron job has, without
  ever writing them to a file or printing them to a terminal.

  Note when reading drill output through a pipe: `... | tail -40` reports
  `tail`'s exit status, not the drill's. The script does `process.exit(1)` on
  failure; check `${PIPESTATUS[0]}` or don't pipe.

## Running the drill

```
DRILL_DATABASE_URL=postgres://postgres:postgres@localhost:5433/familytree_drill npx tsx scripts/restore-drill.ts
```

(or the `railway run` form above, which also supplies the other four
variables). The script:

1. Lists `backups/nightly/*.dump.enc` in R2 and picks the most recent object.
2. Downloads and decrypts it with `BACKUP_ENCRYPTION_KEY` (AES-256-GCM,
   `iv(12) || tag(16) || ciphertext` — the inverse of `encryptBackup()` in
   `scripts/backup-nightly.ts`).
3. Runs `pg_restore --clean --if-exists --no-owner --dbname $DRILL_DATABASE_URL`
   against the decrypted custom-format dump.
4. Runs six verification checks (below) and prints a report, ending with
   total elapsed seconds.

## What each check proves

1. **Row counts per table (drill vs. current production), all `DOMAIN_TABLES`.**
   Proves the restore captured every row that exists in production right now.
   Counts are compared against the *current* production database, not a
   snapshot frozen at backup time — a table can legitimately mismatch if
   production was written to between the backup and the drill; that's noted,
   not treated as failure. In phase 0, before any tenant has real data,
   production's domain tables are all empty, so the meaningful thing this
   check proves is structural: the restored table set is complete and every
   table is queryable.
2. **Spot-check: 3 sample people's preferred name + birth event, byte-for-byte.**
   Proves that restored data isn't just present but *correct* down to the
   individual field — no silent truncation or corruption. If production has
   fewer than 3 people (including zero, as in phase 0), the script samples
   what exists and reports a vacuous pass rather than fabricating a failure
   over data that was never seeded.
3. **Contact decrypt: one `contact_method` row, drill vs. source.** Proves
   `CONTACT_ENCRYPTION_KEY` decrypts restored ciphertext identically to
   production ciphertext — i.e., the encrypted bytes and the tag/IV framing
   both survived the dump/restore roundtrip intact. Vacuous pass if
   production has no contact rows yet.
4. **`media.r2_key` resolution against the bucket.** Proves that, once media
   uploads exist, the restored database's pointers into R2 still resolve —
   a restore that silently lost or renamed the media reference column would
   be a real data-loss bug this catches. Vacuous pass at zero rows (phase 0
   has no media/upload feature yet).
5. **Append-only grants survived the restore, for `revision` and
   `contact_access`.** `REVOKE UPDATE ... FROM app_rw` in the tables' own
   migrations is a one-shot statement — it does not re-fire on a database
   built by `pg_restore` from a dump taken before, or after, that REVOKE ran.
   This check queries `information_schema.role_table_grants` for each table in
   `APPEND_ONLY_TABLES` and fails the drill if `app_rw` holds anything other
   than exactly `INSERT` and `SELECT` — see
   `src/lib/backup/append-only-grants.ts` for the exact-set comparison and why
   it does not merely assert "no UPDATE". A failure here means the trigger is
   the only remaining append-only guarantee; see "Post-restore" below.
6. **Elapsed seconds.** This is the drill's headline number — the practical
   recovery time objective (RTO): how long it actually takes to go from
   "here is an encrypted blob in object storage" to "here is a verified,
   queryable database." Record it in the log below every run.

Independently of the six scripted checks, each drill should also eyeball that
RLS policies and the `revision`/`contact_access` immutability triggers
restored correctly (`--no-owner` deliberately drops object *ownership* from
the dump, not policies/triggers, which are DDL and always included):
```
psql "$DRILL_DATABASE_URL" -c "SELECT tablename, policyname FROM pg_policies;"
psql "$DRILL_DATABASE_URL" -c "SELECT tgname, tgrelid::regclass FROM pg_trigger WHERE NOT tgisinternal;"
```
Expect: a `tenant_isolation` policy on every table in `DOMAIN_TABLES` that
carries `tenant_id`, and both the `revision_no_update` and
`contact_access_no_update` triggers present. Table grants are no longer an
eyeball item — Check 5 above covers `revision` and `contact_access` for you.

## Post-restore: re-close the append-only grants and re-narrow app_user

`app_user` is narrowed to columns rather than stripped of a verb, so it is re-closed by
repeating both revoke-then-grant pairs. A dump carries the production database's own default
privileges, which re-grant table-level INSERT and UPDATE on the recreated table; a bare
`REVOKE UPDATE (email_verified_at)` would not subtract from that, because the privilege check
succeeds on the table ACL before column ACLs are consulted. Check 5 does not cover this table —
it checks `APPEND_ONLY_TABLES` only — so this is an eyeball item until someone extends the
drill script.

**Added 2026-08-18, for `drizzle/0018_wealthy_living_mummy.sql` (the `takedown`
table).** `takedown` is narrowed to columns the same way `app_user` is —
`REVOKE UPDATE` then `GRANT UPDATE (retracted_at, retracted_by)` — for the
identical reason: a dump's default privileges re-grant table-level UPDATE on
the recreated table, and only a column-level re-grant, not a bare REVOKE, can
narrow it back down. `0015_app_user_column_grants.sql`'s own header calls the
runbook update part of that change rather than a follow-up; the same applies
here, so both blocks below now carry a `takedown` entry alongside `app_user`'s.

Check 5 only *detects* a re-opened grant; it does not close it. Which
database you run the REVOKE against depends on *why* you are reading this
section — these are two different situations with two different targets, and
running the right command against the wrong one leaves the real gap open
while the checklist reads "done":

- **You are running the drill itself**, and Check 5 failed. The database
  that reopened the grant is `$DRILL_DATABASE_URL` — your local scratch
  target (see Prerequisites), not production. Re-closing it there is
  optional: it only makes this drill run's report clean, and proves nothing
  about production, which was never touched.
  ```
  psql "$DRILL_DATABASE_URL" -c "$(cat <<'SQL'
  DO $$
  BEGIN
    IF to_regclass('public.revision') IS NOT NULL THEN
      REVOKE UPDATE ON revision FROM app_rw;
    END IF;
    IF to_regclass('public.contact_access') IS NOT NULL THEN
      REVOKE UPDATE ON contact_access FROM app_rw;
    END IF;
    IF to_regclass('public.consent') IS NOT NULL THEN
      REVOKE UPDATE ON consent FROM app_rw;
    END IF;
    IF to_regclass('public.takedown') IS NOT NULL THEN
      REVOKE UPDATE ON takedown FROM app_rw;
      GRANT UPDATE (retracted_at, retracted_by) ON takedown TO app_rw;
    END IF;
    IF to_regclass('public.app_user') IS NOT NULL THEN
      REVOKE UPDATE ON app_user FROM app_rw;
      GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
      REVOKE INSERT ON app_user FROM app_rw;
      GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
    END IF;
  END $$;
  SQL
  )"
  ```
  The `to_regclass` guards are the same form `scripts/bootstrap-db.ts` uses,
  and they matter here: a backup taken before `0012_contact_access.sql`
  restores a database with no `contact_access` at all, and a bare `REVOKE`
  would abort on the missing table instead of doing the half it can.
- **You are recovering production from this backup for real.** The database
  that needs the REVOKE is the restored production database itself, reached
  through its owner connection — the same connection the Prerequisites
  section calls `MIGRATIONS_DATABASE_URL` ("the production owner
  connection"). `$DRILL_DATABASE_URL` is the wrong variable for this case: by
  definition (Prerequisites, above) it names your local scratch database,
  never anything production-adjacent, so running the REVOKE against it
  re-closes nothing that matters and leaves production's `app_rw` holding
  `UPDATE` while you believe the incident is handled. Run this against the
  actual restored production database, before the app is pointed at it —
  note this is a manual write against `MIGRATIONS_DATABASE_URL`; the drill
  *script* itself only ever reads that connection, this step is you, by hand,
  going further:
  ```
  psql "$MIGRATIONS_DATABASE_URL" -c "$(cat <<'SQL'
  DO $$
  BEGIN
    IF to_regclass('public.revision') IS NOT NULL THEN
      REVOKE UPDATE ON revision FROM app_rw;
    END IF;
    IF to_regclass('public.contact_access') IS NOT NULL THEN
      REVOKE UPDATE ON contact_access FROM app_rw;
    END IF;
    IF to_regclass('public.consent') IS NOT NULL THEN
      REVOKE UPDATE ON consent FROM app_rw;
    END IF;
    IF to_regclass('public.takedown') IS NOT NULL THEN
      REVOKE UPDATE ON takedown FROM app_rw;
      GRANT UPDATE (retracted_at, retracted_by) ON takedown TO app_rw;
    END IF;
    IF to_regclass('public.app_user') IS NOT NULL THEN
      REVOKE UPDATE ON app_user FROM app_rw;
      GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
      REVOKE INSERT ON app_user FROM app_rw;
      GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
    END IF;
  END $$;
  SQL
  )"
  ```
  If your incident procedure reaches the restored production database
  through some other connection string than `MIGRATIONS_DATABASE_URL`, use
  that one instead — the requirement is the actual restored production
  database, however you reach it, and specifically *not* the drill's scratch
  target.

The immutability triggers on both tables still block every mutation even if
this step is skipped, but skipping it leaves `app_rw` holding an `UPDATE`
grant it should never have — belt-and-braces reduced back to trigger-only.

### The grant drift is real but conditional — two runs, two different results

**2026-08-12:** production had `app_rw` → `INSERT, SELECT` on `revision`, while
the restored drill database had `INSERT, SELECT, UPDATE`. Recorded cause:
production's default privileges are `app_rw=arw/postgres` (the `w` is UPDATE),
the dump carries those default ACLs, and the recreated `revision` picks UPDATE
back up — whereas in production the grant was revoked *after* creation by a
one-shot statement in `drizzle/0001_rls.sql` that no restore replays.

**2026-08-13: the same check passed, on the same backup object.** Restored
`revision` came back `app_rw=ar/postgres` — `INSERT, SELECT`, correct. The
difference is not the dump. Verified during that run:

- The dump *does* carry production's permissive default ACL: a `familytree_drill`
  created seconds earlier and never bootstrapped still showed
  `app_rw=arw/postgres` in `pg_default_acl` after the restore.
- But the dump also carries an explicit per-table `GRANT` reflecting
  production's *current* ACL, and that wins. `revision` restored to
  `relacl = {postgres=arwdDxt/postgres,app_rw=ar/postgres}` — no `w`.

The likeliest difference between the two runs is the state of the drill target
before `pg_restore --clean` ran: the 08-12 run reused a `familytree_drill`
surviving from the 2026-08-05 drills, the 08-13 run restored into a database
created moments before.

**What to take from this.** The drift is not guaranteed by the dump, so do not
read a passing grant check as proof that a real recovery is safe, and do not
read a failing one as a regression in production — verify production directly,
as the 08-12 run did. Because it is conditional, it is exactly the kind of
thing a human eyeball misses and a scripted check does not, which is why
Check 5 asserts the *exact* grant set rather than merely the absence of
`UPDATE`: an empty grant list passes any not-contains check vacuously.

Either way, **re-apply the revokes after any real recovery** — it is cheap,
idempotent, and correct whether or not the drift occurred on that particular
restore. The procedure, including which database to run it against, is in
"Post-restore: re-close the append-only grants and re-narrow app_user" above;
it is written once,
there, deliberately.

## Known cross-version quirk

If the nightly backup was produced by a `pg_dump` newer than the drill
target's Postgres server (e.g. production on Postgres 18, drill target on
Postgres 16), `pg_restore` may report exactly one ignorable error:
```
pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"
Command was: SET transaction_timeout = 0;
pg_restore: warning: errors ignored on restore: 1
```
`transaction_timeout` is a session GUC introduced in Postgres 17 that newer
`pg_dump` versions emit unconditionally as part of the custom-format archive's
connection preamble. It only affects the restore session's own configuration,
not the data being restored. `scripts/restore-drill.ts` recognizes this exact,
narrow signature and treats it as non-fatal (logging a warning) — any other
`pg_restore` error still fails the drill. If you see a *different* error here,
treat it as a real finding and do not proceed past it: it means the backup
would not actually recover cleanly onto your target Postgres version.

## Backup service operations

The Railway `backup` service (cron `0 7 * * *`) builds from **`backup.Dockerfile`**
at the repo root, not Railpack — set via the `RAILWAY_DOCKERFILE_PATH=backup.Dockerfile`
service variable. This exists solely so the image's `pg_dump`/`pg_restore` client is
PGDG **postgresql-client-18**, matching (or exceeding) production Postgres's major
version. Railpack's default `postgresql-client` apt package resolves to Debian's v15,
and `pg_dump` refuses to dump from a server newer than itself — every on-platform
cron backup failed with `server version mismatch` before this fix. Bump the
Dockerfile's `postgresql-client-<N>` package in lockstep whenever production Postgres
is upgraded to a newer major version.

**Autodeploy is OFF for `backup`** (deliberately — see
`.superpowers/sdd/2026-08-06-phase-1b-tree/cron-fix-report.md` for why: GitHub-push
churn was blocking the cron scheduler from ever landing on a stable deployment).
Pushes to `main` do **not** redeploy this service. After changing backup-related code
(`scripts/backup-nightly.ts`, `src/lib/backup/*`, or `backup.Dockerfile` itself),
deploy manually:

```
railway up --service backup --detach
```

(or trigger a redeploy from the Railway dashboard). Confirm the resulting deployment
reaches `SUCCESS` before relying on the next cron fire.

**Temp-schedule proof procedure** (to verify the cron end-to-end without waiting for
07:00Z): read the current `cronSchedule`/`nextCronRunAt` via
`serviceInstance(serviceId, environmentId)` (GraphQL v2), set `cronSchedule` to a
one-off time 10-15 minutes out via `serviceInstanceUpdate`, poll
`railway deployment list --service backup --json` until a new run appears and goes
terminal, `railway logs --service backup --deployment <id>` for the run's output, spot
check the R2 object's `lastModified` moved past the fire time
(`railway run --service backup -- npx tsx -e '...listR2("backups/nightly/")...'`), then
immediately restore `cronSchedule` back to `0 7 * * *` and re-read
`nextCronRunAt` to confirm it rolled to the correct next slot.

## Log

| Date | Operator | Elapsed | Result |
|------|----------|---------|--------|
| 2026-08-05 | phase-0 automation | 1.7s | PASS — 5/5 checks completed (row counts: 12/12 tables match, all 0 rows; spot-check/contact-decrypt/media-key checks vacuous — no production domain rows exist yet). RLS policies (12/12), `revision_no_update` trigger, and `app_rw` grants (no UPDATE on `revision`) verified intact by manual follow-up query. One ignorable `pg_restore` error (`transaction_timeout` GUC, Postgres 17+ dump vs. Postgres 16 drill target — see "Known cross-version quirk" above). |
| 2026-08-05 | phase-0 automation (real-data drill, local source) | 0.5s | PASS — 4/4 data checks completed against real rows: dumped the local dev DB (36 people, 4 contacts, seeded via `npm run db:seed`), encrypted + uploaded it to a scratch R2 prefix (`backups/drill-scratch/`, not `backups/nightly/`) via `scripts/restore-drill.ts`'s new `DRILL_OBJECT_PREFIX` override, then restored into a fresh `familytree_drill`. Row counts: 12/12 tables match, non-zero and equal (e.g. person=36, contact_method=4) — no longer vacuous. Spot-check: 3/3 sampled people MATCH on preferred name + birth event. Contact decrypt: 1/1 sampled `contact_method` row MATCH — first proof `CONTACT_ENCRYPTION_KEY` correctly decrypts data that has round-tripped through dump/encrypt/upload/download/decrypt/restore. Media-key check remains a vacuous pass (0 rows — no media/upload feature exists yet in phase 0, unrelated to this drill). Distinguishing note vs. the 2026-08-05 entry above: that run proved the pipeline mechanics against an empty production DB; this run proves the same pipeline against real data by substituting the local dev DB as source and a scratch R2 prefix as destination, so it never touched production data or the `backups/nightly/` prefix. Scratch R2 object deleted after the drill (`backups/drill-scratch/` confirmed empty via `listR2`). Same ignorable `transaction_timeout` `pg_restore` warning as above. |
| 2026-08-06 | backup-image fix verification | n/a (nightly cron, not a drill) | **First verified automated on-platform cron backup.** After switching the `backup` service to `backup.Dockerfile` (PGDG `postgresql-client-18`, matching production Postgres 18), temp-scheduled `cronSchedule` to `34 15 * * *` and confirmed the cron fired the deployment for real (deploy-time build logs show `postgresql-client-18` installed; runtime logs show `Starting Container` → `nightly: pruned 0 rate-limit rows` → `nightly: pg_dump` → `nightly: uploaded backups/nightly/2026-08-06.dump.enc (67435 bytes plain)`). R2 object `backups/nightly/2026-08-06.dump.enc` `lastModified` moved from the stale `2026-08-06T01:04:33.324Z` (prior manual backup) to `2026-08-06T15:38:22.018Z`, after the 15:34:00Z scheduled fire — confirming the object was actually rewritten by this run, not stale. `cronSchedule` restored to `0 7 * * *` immediately after; read-back confirmed `nextCronRunAt: 2026-08-07T07:00:00.000Z`. Every prior on-platform cron attempt had failed (autodeploy churn, then `pg_dump` version mismatch — see `.superpowers/sdd/2026-08-06-phase-1b-tree/cron-fix-report.md` and `backup-image-fix-report.md`); this is the first end-to-end success. |
| 2026-08-12 | quarterly drill, overdue | 1.6s | **PASS — 4/4 checks completed against production's `backups/nightly/2026-08-12.dump.enc`** (76508 bytes decrypted). Row counts 12/12 tables match (person=1, person_name=1, place=1, event=2, revision=60, rest 0 — the 2026-08-11 tenant reset, see `docs/OPS-tenant-reset-2026-08-11.md`). Spot-check 1/1 MATCH on preferred name + birth event. **Contact-decrypt and media-key checks were vacuous passes (0 rows), so this run proves nothing about `CONTACT_ENCRYPTION_KEY`** — the last real proof of that is the 2026-08-05 real-data drill. Once the contacts feature lands, this check regains teeth. Overdue by the cadence rule: last drill 2026-08-06, and migrations 0004–0010 landed since, including `0009_membership_delete_grant.sql`, a grant change. **First end-to-end exercise of the benign-error carve-out rewritten in `61af11f`/`242cc42`** — the run hit exactly one ignored error (`transaction_timeout`, PG18 dump into the PG16 drill target), correctly judged it benign, and continued to verification; prior to this only `tests/restore-errors.test.ts` covered that logic. Two runbook defects found and fixed in the same commit: the documented `railway run` recipe cannot work from a laptop (private-network DB hostname), and piping the drill's output hides its exit status. **Independent eyeball checks: RLS 12/12 `tenant_isolation` policies present, `revision_no_update` trigger present — but the grant check FAILED and the failure is real.** Restored DB has `app_rw` → `INSERT, SELECT, UPDATE` on `revision`; production has `INSERT, SELECT`. Production's default privileges (`app_rw=arw/postgres`) ride along in the dump and re-grant UPDATE on the recreated table, while the revoke that removed it was a one-shot migration statement no restore replays. The trigger survives, so the append-only guarantee holds and no data is at risk, but a real recovery would come back one layer weaker. Recovery procedure updated to re-apply the revokes as a final step. Not a regression — production is correct, verified directly. |
| 2026-08-14 | first drill with `contact_access` in production | 1.5s | **PASS — 5/5, exit 0**, against `backups/nightly/2026-08-14.dump.enc` (80704 bytes decrypted). **First run of Check 5 against a genuine restore**: `revision` and `contact_access` both came back `app_rw=[INSERT, SELECT]`, which the vitest coverage of `appendOnlyGrantProblem` could never establish — that proves the predicate discriminates, not that a real restore preserves the grants. Row counts 13/13 including `contact_access`. Spot-check 1/1 MATCH. Contact-decrypt and media-key still vacuous (0 rows) — production has no contact rows yet, so `CONTACT_ENCRYPTION_KEY` remains unproven against production data. Same single ignorable `transaction_timeout` error. **Two findings, both about running the drill rather than about the restore.** (1) **A schema change opens a window in which this drill cannot pass at all.** The newest backup was 2026-08-13 07:03 UTC; migrations `0011`/`0012` were applied ~15:20 UTC the same day. Restoring the newest backup therefore produced a database with no `contact_access`, and Check 1 — which iterates `DOMAIN_TABLES` — failed on the missing table before reaching anything useful. The window is up to 24 hours wide and nothing warned about it. Resolved here by taking the nightly early rather than waiting; the 07:00 UTC cron rewrites the same object. (2) **`scripts/backup-nightly.ts` has the same laptop defect this document already records for the drill** — it reads `MIGRATIONS_DATABASE_URL` and dies on `getaddrinfo ENOTFOUND postgres.railway.internal` when run by hand. The host rewrite documented above works for it verbatim, and taking a manual backup is exactly what the situation in finding (1) demands. |
| 2026-08-13 | pre-merge drill, contacts branch | 1.5s | **PASS — 4/4 checks, exit 0**, against the same `backups/nightly/2026-08-12.dump.enc` (76508 bytes decrypted; the 07:00Z cron had not yet produced an 08-13 object when this ran). Row counts 12/12 match (person=1, person_name=1, place=1, event=2, revision=60, rest 0). Spot-check 1/1 MATCH. Contact-decrypt and media-key vacuous again (0 rows) — still no proof of `CONTACT_ENCRYPTION_KEY` against production data, and that stays true until the contacts feature ships and someone saves a contact. Same single ignorable `transaction_timeout` error, correctly judged benign. **Run from a `main` worktree, not the contacts branch:** that branch's `DOMAIN_TABLES` already includes `contact_access`, so Check 1 would query a table pre-migration production does not have and fail before reaching anything useful. Worth knowing for anyone drilling from a feature branch. **The grant check PASSED this time, contradicting the 08-12 entry above** — restored `revision` came back `app_rw=ar` (INSERT, SELECT), `relacl = {postgres=arwdDxt/postgres,app_rw=ar/postgres}`. Mechanism checked rather than either result assumed: the dump does carry production's `app_rw=arw/postgres` default ACL (present in `pg_default_acl` of a scratch DB created seconds earlier and never bootstrapped), but the dump's explicit per-table GRANT overrides it. Most likely difference: the 08-12 run reused a `familytree_drill` left over from the 08-05 drills; this one restored into a freshly created database. **So the drift is conditional on the drill target, not guaranteed by the dump** — see "The grant drift is real but conditional" above, which this run prompted. RLS 12/12 `tenant_isolation` policies and the `revision_no_update` trigger both present. Purpose of the run was to exercise the pipeline before merging the contacts branch; `contact_access` and Check 5 do not exist in production yet, so neither was exercised — the first drill after that deploy is the one that tests them. |
