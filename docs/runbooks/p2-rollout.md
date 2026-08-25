# Runbook — releasing P2 (open-signup machinery) to production

**Written:** 2026-08-18, against branch `p2-open-signup` at `0e6f12b`.
**Read `docs/runbooks/production-migrations.md` first** — this runbook assumes its
credential rewrite and does not repeat it.

**What this releases.** The machinery for open signup: a stored `email_verified_at`,
column-level `app_user` grants, a shared tenant-creation module, total slug derivation,
an append-only `consent` table, a tenant dimension on the rate limiter, and
`createTenantAction`. **It does NOT open signup.** `/signup` and `/app/new` are
deliberately unbuilt, so `createTenantAction` has no caller and nothing new is reachable
by a user. The only user-visible change in the whole branch is the `/members` role
wording.

---

## Why this is three pushes and not one

Four migrations reach production, and **one of them is not additive**:

| Migration | Contents | Additive? | Must land |
|---|---|---|---|
| `0014_condemned_red_ghost` | `ADD COLUMN app_user.email_verified_at` | yes | **before** its code |
| `0015_app_user_column_grants` | REVOKE/GRANT, table-level → column-level | **no** | **after** its code |
| `0016_brown_the_santerians` | `CREATE TABLE consent` + CHECK + trigger + REVOKE | yes | **before** its code |
| `0017_milky_red_ghost` | `ADD COLUMN rate_limit_hit.tenant_id` + COMMENT | yes | **before** its code |

`0015` inverts this repo's usual rule, and the naive orderings both break something:

- **Migrate everything, then push.** `0015` lands while the *old* `acceptInvite` is still
  serving. That code uses drizzle's insert builder, which names **every** column of
  `app_user`, and Postgres checks INSERT privilege on every column named — so invite
  acceptance breaks for any invitee without an existing account, for the whole
  build-and-deploy window.
- **Push, then migrate.** The new code calls `recordConsentIfNeeded` on every
  account-creating path, and `assertRateLimit` writes `tenant_id`. Without `0016`/`0017`
  those throw, and the magic-link and Google routes catch and redirect to an error — so
  **all sign-in** breaks for the window. Strictly worse.

Splitting at the grant migration removes the window entirely. `git push` is a
fast-forward of a linear branch, so the stages are pushes of successive commits — no
merge commits, no rebasing.

**Do not run `scripts/bootstrap-db.ts` against production, at any stage.** Its blanket
`GRANT SELECT, INSERT, UPDATE ON ALL TABLES` re-opens exactly what `0015` and `0016`
close. The in-transaction re-close added in this branch makes it safe *for local and
test* use; production has no reason to run it at all.

---

## Before you start

- [ ] `git log --oneline origin/main -1` → `27ddaca`. If it is anything else, someone
      else pushed; stop and reconcile.
- [ ] Confirm the deployed commit matches: `railway deployment list --service web`, newest
      `SUCCESS`. **"Already deployed" is a claim to check, not a precondition to trust.**
- [ ] Suite green at the head you are shipping: `npm test` → **1131 tests / 103 files**,
      `npm run lint` → 0 errors (1 known pre-existing warning in
      `tests/rls-isolation.test.ts`).
- [ ] `npm run build` passes.
- [ ] Export the migration URL **with the host rewrite** — a bare read gives
      `postgres.railway.internal` and dies with `ENOTFOUND` from a laptop:

```bash
export MIGRATIONS_DATABASE_URL=$(railway run --service backup -- node -e '
  const u = new URL(process.env.MIGRATIONS_DATABASE_URL);
  const p = new URL(process.env.DATABASE_URL);
  u.hostname = p.hostname; u.port = p.port;
  console.log(u.toString());
')
node -e 'const u=new URL(process.env.MIGRATIONS_DATABASE_URL); console.log(u.host, u.username)'
```

Unset it when finished. Never paste it into `.env`, where it sits next to the dev
database and invites a `db:migrate` against the wrong target.

### Take a backup first — a schema change blinds the restore drill for up to 24h

`docs/runbooks/restore-drill.md`'s 2026-08-14 log records this exact situation: the drill
could not pass at all because the newest backup predated a new table, and Check 1 failed
on the missing table before reaching anything useful. Take one manually before Stage A
and before Stage C.

**Proven path — run it in the container**, where the internal host resolves and the image
carries `postgresql-client-18`:

```bash
railway up --service backup --detach     # the service's CMD is backup-nightly.ts
railway deployment list --service backup # wait for SUCCESS
```

**Laptop path** — `scripts/backup-nightly.ts` has the *same* `ENOTFOUND` defect as the
migrator and needs the rewritten URL above. Local `pg_dump` is 18.4, so the version check
passes. ⚠ **The exact composition of `railway run` with an overridden
`MIGRATIONS_DATABASE_URL` is not verified in this runbook** — `railway run` re-injects the
service's own value. Prefer the container path, or verify the laptop form before relying
on it.

---

## Stage A — verification column, and the magic-link code that must precede the narrowing

Ships commits `53550cc` (Task 1) and `17ff5db` (Task 2). Migration `0014`, additive, so
the normal rule applies: migrate, then push.

- [ ] **A1.** Backup taken and `SUCCESS` (above).
- [ ] **A2.** Check out the Stage A head. The migrator applies whatever `drizzle/`
      holds in the CURRENT checkout, so this is what limits the run to 0014. The
      worktree already has `node_modules`, so a detached checkout is enough — no
      fresh `npm ci` needed:

```bash
git checkout 17ff5db
```

- [ ] **A3.** Assert the state before running anything. If this prints anything other
      than `0014_condemned_red_ghost.sql`, STOP — you are about to apply `0015` under
      code that cannot survive it:

```bash
ls drizzle/*.sql | tail -1
```

- [ ] **A4.** Apply:

```bash
npx tsx scripts/migrate.ts
npx tsx scripts/migrate.ts   # second run must be a clean no-op — proves it recorded itself
```

- [ ] **A5.** Return to the branch head:

```bash
git checkout p2-open-signup
```

- [ ] **A6.** Confirm the column exists and is null everywhere — no backfill, deliberately:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c \
  "select count(*) total, count(email_verified_at) verified from app_user"
```

Expect `verified = 0`. Every existing row predates the column and no proof was ever
recorded for them; inventing one is the lie the INSERT grant exists to prevent.

- [ ] **A7.** Push Stage A:

```bash
git push origin 17ff5db:main
```

- [ ] **A8.** Wait for `SUCCESS` and confirm the deployed commit is `17ff5db`.
- [ ] **A9. The checkpoint this whole inversion exists for — sign in with a magic link.**
      Request one, follow it, confirm you land signed in. Then confirm the fact was
      recorded:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c \
  "select email, email_verified_at from app_user where email_verified_at is not null"
```

**If sign-in fails here, stop.** Do not proceed to Stage B. See Rollback.

---

## Stage B — the grant narrowing (the one inverted step)

Ships commit `0b6e310` (Task 3). Its code — `acceptInvite` rewritten to raw SQL naming
two columns — works under **both** the wide and the narrow grants. That is what makes a
windowless narrowing possible: deploy the tolerant code first, then narrow.

- [ ] **B1.** Push the code **before** the migration:

```bash
git push origin 0b6e310:main
```

- [ ] **B2.** Wait for `SUCCESS` and confirm the deployed commit is `0b6e310`.
- [ ] **B3.** Check out the Stage B head:

```bash
git checkout 0b6e310
```

- [ ] **B4.** Assert the state before running anything. If this prints anything other
      than `0015_app_user_column_grants.sql`, STOP — the checkout is wrong and applying
      now would either skip `0015` or apply migrations beyond it:

```bash
ls drizzle/*.sql | tail -1
```

- [ ] **B5.** Now apply `0015`:

```bash
npx tsx scripts/migrate.ts
npx tsx scripts/migrate.ts   # clean no-op
```

- [ ] **B6.** Return to the branch head:

```bash
git checkout p2-open-signup
```

- [ ] **B7.** Verify the boundary landed, in **both** catalogues. A table-level grant is
      reported by `column_privileges` as one row per column, so that view alone cannot
      tell a column grant from a table grant expanded — only `table_privileges` losing
      the verb proves the table grant is gone:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c "
  select privilege_type, string_agg(column_name, ', ' order by column_name) cols
    from information_schema.column_privileges
   where grantee='app_rw' and table_schema='public' and table_name='app_user'
   group by privilege_type order by privilege_type"

psql "$MIGRATIONS_DATABASE_URL" -c "
  select distinct privilege_type from information_schema.table_privileges
   where grantee='app_rw' and table_schema='public' and table_name='app_user'"
```

Expect exactly:
- INSERT → `display_name, email, google_sub, password_hash`
- UPDATE → `email_verified_at, google_sub, password_hash`
- table privileges → **`SELECT` only**

`email_verified_at` appears in UPDATE and deliberately **not** in INSERT. That asymmetry
is the whole guarantee: a signup path that could write it on INSERT could mint a
pre-verified account.

- [ ] **B8.** Exercise both live write paths that touch `app_user`: sign in by magic link
      again, and **accept an outstanding invite** (production has 2). A `permission denied
      for table app_user` here means a column the app writes is missing from a grant list.

---

## Stage C — consent, the rate-limiter dimension, and the rest

Ships everything through `0e6f12b`. Migrations `0016` and `0017` are additive, so the
normal rule returns: migrate, then push. **No checkout step here** — Stage B's B6
already returned you to `p2-open-signup`, which is the branch head this stage ships,
so run everything below from the checkout you already have.

- [ ] **C1.** Take a second backup — `0016` adds a table and `0017` a column, and the
      drill is blind to both until the next nightly.
- [ ] **C2.** Apply `0016` and `0017`. `0015` is already journaled and will be skipped:

```bash
npx tsx scripts/migrate.ts
npx tsx scripts/migrate.ts   # clean no-op
```

- [ ] **C3.** Verify `consent` is append-only by **both** mechanisms — the trigger stops
      the owner too, the grant stops `app_rw` even if someone drops the trigger:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c \
  "select distinct privilege_type from information_schema.role_table_grants
    where grantee='app_rw' and table_name='consent'"          # expect INSERT, SELECT only

psql "$MIGRATIONS_DATABASE_URL" -c "update consent set version='x'"   # expect: append-only
```

The second command must fail with `consent table is append-only`. It runs as the owner,
which is the point — a consent log the operator can edit is not evidence of consent.

- [ ] **C4.** Confirm `rate_limit_hit.tenant_id` exists and is nullable:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c \
  "select column_name, is_nullable from information_schema.columns
    where table_name='rate_limit_hit' and column_name='tenant_id'"
```

- [ ] **C5.** Push the remainder:

```bash
git push origin 0e6f12b:main
```

- [ ] **C6.** Wait for `SUCCESS`, confirm the deployed commit is `0e6f12b`.
- [ ] **C7.** Sign in once more. A `consent` row should now exist for the signing-in
      account, both documents, at the current version:

```bash
psql "$MIGRATIONS_DATABASE_URL" -c \
  "select document, version, ip, accepted_at from consent order by accepted_at desc limit 4"
```

- [ ] **C8.** Open `/t/<slug>/members` and confirm each role shows its label and one-line
      explanation. This is the branch's only user-visible change.
- [ ] **C9.** `unset MIGRATIONS_DATABASE_URL`.
- [ ] **C10.** Run the restore drill once the next nightly backup exists (it will be the
      first to contain `consent`), per `docs/runbooks/restore-drill.md`. Its Check 5 walks
      `APPEND_ONLY_TABLES`, which now includes `consent` (added in this branch's
      `src/lib/backup/append-only-grants.ts`). **Run it from a local checkout at or past
      `0e6f12b`.** `scripts/restore-drill.ts` imports `APPEND_ONLY_TABLES` from source, and
      even the `railway run --service backup -- ...` invocation form in
      `docs/runbooks/restore-drill.md` executes the script **locally** with the service's
      env vars injected (`railway run` does not run inside Railway's network — see
      `AGENTS.md`) — so it is your local checkout's list that Check 5 uses either way, not
      the `backup` service's deployed image. The `backup` service does not autodeploy, but
      that only matters for the *nightly cron itself*, not for running this drill by hand.
      ⚠ The drill still has **no** check for `app_user`'s column grants — that remains an
      eyeball item, and the post-restore section this branch extended is what re-closes
      them.

---

## Rollback

**Code** rolls back by pushing the previous commit; Railway redeploys.

**Migrations do not roll back automatically, and two of these should not be rolled back
at all:**

- `0014`, `0016`, `0017` are additive. Older code ignores them. **Leave them.** Rolling
  back the code is sufficient and dropping the column or table would lose real consent
  records.
- `0015` is the only one worth reversing, and only if the narrowing itself is the
  problem. It is one statement:

```sql
GRANT INSERT, UPDATE ON app_user TO app_rw;
```

A table-level grant supersedes the column grants (the privilege check succeeds on the
table ACL before column ACLs are consulted), so this restores the previous behaviour
without touching the column grants. **Re-narrowing afterwards means re-running `0015`'s
four statements by hand** — its journal entry will already be recorded, so
`scripts/migrate.ts` will not re-apply it.

**If sign-in breaks after Stage B**, the likely cause is a column the app writes that is
missing from a grant list. Widen it with the statement above to restore service, find the
call site, then add the column to **all three** places — the migration, the
`bootstrap-db.ts` re-close, and the exact-set assertions in
`tests/app-user-grants.test.ts`.

---

## What this release deliberately does not do

- **It does not open signup.** No `/signup`, no `/app/new`. `createTenantAction` exists,
  is tested, and has no caller — an exported Server Action no client component imports
  registers no action id and is unreachable over the wire.
- **It records consent and builds nothing behind it.** No takedown, no export, no
  erasure. That is `admin-panel-design.md` §13.1 and it is unowned. The spec names this
  as the decision it is least comfortable with.
- **It does not revisit the member-authority cluster** (D14/D22/D23/D24). Their stated
  revisit trigger is a second tenant, which this release makes *possible* but does not
  create. `docs/DEFERRALS-single-user.md` records that the trigger has not been pulled.
- **It does not fix email deliverability** — one global sandbox sender, no bounce or
  complaint webhook, no suppression list. `admin-panel-design.md` §13.3.

All four are prerequisites for the front door, not for this release.
