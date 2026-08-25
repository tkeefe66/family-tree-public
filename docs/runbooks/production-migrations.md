# Production migrations runbook

⚠ **The P2 branch (`0014`–`0017`) does NOT follow the rule below: `0015` narrows a
grant and must land AFTER its code. See `docs/runbooks/p2-rollout.md` — following
this document instead will break sign-in.**

`npm start` is `next start` — **deploying does not migrate**. A schema change
means running the migration against production yourself, and the app will throw
on any query touching a new column until you do. Drizzle names every column
explicitly in its selects, so a missing column does not degrade one feature; it
breaks every page that reads the table.

Written after the 2026-08-11 person-details-tabs deploy, where the code shipped
and the migration did not. The person page, the tree and the details page all
threw for the fifteen minutes it took to apply four columns and a type by hand.

## The rule

**Migrate before the code that needs it serves a request.** In practice that
means: apply the migration, *then* push. Additive migrations — new nullable or
defaulted columns, new types, new tables — are safe to apply ahead of the deploy
because the old code simply ignores them. That ordering costs nothing and
removes the window entirely.

A migration that is **not** additive (a dropped column, a renamed one, a
narrowed type) cannot be ordered safely either way and needs a two-step release:
ship code tolerant of both shapes, migrate, then ship code that assumes the new
shape.

## Where the migration credential lives

`scripts/migrate.ts` reads **`MIGRATIONS_DATABASE_URL`**, and that variable
already exists — on the **`backup`** service, not on `web`.

⚠ **Corrected 2026-08-13. This section used to say the variable "points at
`postgres@…proxy.rlwy.net`: the superuser role, over Railway's public TCP proxy,
which is reachable from a laptop." It does not.** Its host is
`postgres.railway.internal:5432`, a private-network name that resolves only
inside Railway, so **step 3 below fails from a laptop with
`getaddrinfo ENOTFOUND postgres.railway.internal`** if you use the variable
as-is. `docs/runbooks/restore-drill.md:50-71` had already recorded this on
2026-08-12 for the drill; the same defect sat here uncorrected and was hit again
during a real deploy.

What is true:

- `MIGRATIONS_DATABASE_URL` carries the **owner credentials** (`postgres`) and
  an **unreachable host**.
- `DATABASE_URL` — present on both `backup` and `web` — carries a **reachable
  host** (`…proxy.rlwy.net`, the public TCP proxy) and the **wrong role**
  (`app_rw`, which has no DDL rights: `npm run db:migrate` against it fails with
  `permission denied`).

**The working form takes the credentials from one and the host from the other**,
exactly as `docs/runbooks/restore-drill.md:57-71` already does for the drill.

**`railway run` executes the command on your machine** with the service's
variables injected — it does not run inside Railway's network — which is *why*
the rewrite is needed and not merely convenient. Use it to reach the variables,
then rewrite before connecting:

```bash
export MIGRATIONS_DATABASE_URL=$(railway run --service backup -- node -e '
  const u = new URL(process.env.MIGRATIONS_DATABASE_URL);
  const p = new URL(process.env.DATABASE_URL);
  u.hostname = p.hostname; u.port = p.port;
  console.log(u.toString());
')
```

Verify before using it — the host must end in `proxy.rlwy.net` and the role must
still be the owner, not `app_rw`. Print those two alone rather than the whole
string:

```bash
node -e 'const u=new URL(process.env.MIGRATIONS_DATABASE_URL); console.log(u.host, u.username)'
```

Verified 2026-08-13: this form connects as `postgres` and reads
`drizzle.__drizzle_migrations` (13 rows, i.e. `0000`–`0012`, zero pending). The
in-container alternative is `railway ssh --service backup`, but `backup` is a
cron service that sits `Completed` between fires, so there is often no instance
to attach to — the rewrite above is the reliable path.

That placement is worth preserving deliberately. The credential sits on a cron
service that never serves a request, so a compromise of the web process does not
hand an attacker the ability to drop the `revision` append-only trigger, disable
RLS, or `COPY TO PROGRAM` on the database host. **Do not copy it onto `web`** for
convenience; that undoes the separation for a few saved keystrokes.

The lesson from the 2026-08-11 outage still stands, in a sharper form: the
database *is* reachable from a laptop, but not by the variable that names the
owner. **Look at what the other services already use** before concluding a path
does not exist — and check the host you actually got, rather than the host a
runbook says you got.

## The procedure

### Getting the URL

Use the rewriting form from "Where the migration credential lives" above — **not**
a bare read of the variable:

```bash
export MIGRATIONS_DATABASE_URL=$(railway run --service backup -- node -e '
  const u = new URL(process.env.MIGRATIONS_DATABASE_URL);
  const p = new URL(process.env.DATABASE_URL);
  u.hostname = p.hostname; u.port = p.port;
  console.log(u.toString());
')
```

⚠ The bare read that used to stand here —
`railway variables --service backup --kv | sed -n 's/^MIGRATIONS_DATABASE_URL=//p'` —
yields the internal hostname and fails at step 3 with `ENOTFOUND`.

Export it for the length of the migration and unset it after; do not paste it
into `.env`, where it would sit next to your local development database and
invite a `db:migrate` against the wrong target.

### Every migration

```bash
# 1. Generate and review. Confirm the SQL is what you expect —
#    additive means CREATE/ADD only, no DROP, no table rewrite.
npm run db:generate
cat drizzle/00NN_*.sql

# 2. Apply locally and run the suite against the new shape.
npm run db:migrate && npm test

# 3. Apply to production, BEFORE pushing. Note the host rewrite — a bare read of
#    MIGRATIONS_DATABASE_URL gives postgres.railway.internal and dies on ENOTFOUND.
export MIGRATIONS_DATABASE_URL=$(railway run --service backup -- node -e '
  const u = new URL(process.env.MIGRATIONS_DATABASE_URL);
  const p = new URL(process.env.DATABASE_URL);
  u.hostname = p.hostname; u.port = p.port;
  console.log(u.toString());
')
node -e 'const u=new URL(process.env.MIGRATIONS_DATABASE_URL); console.log(u.host, u.username)'
npx tsx scripts/migrate.ts

# 4. Verify it landed. A second run must be a no-op — Drizzle skips what its
#    journal already records, so a clean repeat proves the first run both
#    applied AND recorded itself.
npx tsx scripts/migrate.ts
unset MIGRATIONS_DATABASE_URL

# 5. Now push. The deploy lands on a database that already has the columns.
git push origin main
```

## If the code is already deployed and broken

You are in the outage case. The fastest path back is step 3 above. If the
credential is unavailable for some reason, the emergency route is a
shell on the database container itself:

1. Railway dashboard → Postgres service → **Console** tab. This is a bash shell,
   not psql.
2. `PGHOST` in that shell points at the network listener and wants a password
   you do not have. Go through the **local socket** instead, which authenticates
   by peer:

```bash
psql -h /var/run/postgresql -U postgres -d familytree -c "<the migration SQL>"
```

The database is named **`familytree`**, not Railway's default `railway`. The
dashboard's Data tab is pinned to the default database and will report
`relation "story" does not exist` — a safe failure, but a confusing one.

3. Applying SQL by hand leaves Drizzle's journal thinking the migration never
   ran, so the next `db:migrate` will try to re-apply it and fail. Record it,
   using the hash and timestamp from the same migration in your local database:

```bash
# locally — against your LOCAL dev database, so the plain .env value is the right
# one here. If you exported the rewritten production URL for step 3, unset it
# first, or you will read production's journal instead of your own.
psql "$MIGRATIONS_DATABASE_URL" -Atc \
  "select hash, created_at from drizzle.__drizzle_migrations order by created_at desc limit 1"

# then, in the Postgres console
psql -h /var/run/postgresql -U postgres -d familytree -c \
  "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('<hash>', <created_at>);"
```

4. Verify the columns exist and the pages load before calling it done.

## Rollback

There is no `down` migration in this project and there should not be one — an
additive migration needs no reversal, and a destructive one cannot be reversed
by SQL alone once data is gone.

If a deploy must be undone, revert the **code** (`git revert` the merge, push)
and leave the new columns in place. Unused columns cost nothing. Restoring data
is `docs/runbooks/restore-drill.md`, which is a different and much slower
operation — which is the point of drilling it quarterly.
