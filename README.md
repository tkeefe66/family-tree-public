# Family tree

A private, multi-tenant family tree. Each tree is a tenant; people are invited
into one and see only that tree. Deployed at
[family-tree.tomkeefe.ai](https://family-tree.tomkeefe.ai).

## Stack

Next.js 16 (App Router), React 19, Postgres via Drizzle, Vitest. Sessions are
cookie-based; sign-in is a magic link, Google, or a password. Deployed on
Railway — **not** Vercel, and nothing runs migrations on deploy (see below).

Read `AGENTS.md` before writing code: this Next.js version has breaking changes
from what most references describe, and the guides in
`node_modules/next/dist/docs/` are the authority.

## Running it

```bash
npm install
cp .env.example .env        # then fill in the values
npm run db:bootstrap        # creates the roles and database
npm run db:migrate
npm run dev
```

`npm run db:seed` loads a fictional family to click around in.

## Tenancy and the two database URLs

Row-level security does the isolating, so the app connects as `app_rw`, a role
its own policies apply to. Every query runs inside `withTenant`, which sets the
tenant for the transaction; a query outside it sees nothing rather than
everything.

- **`DATABASE_URL`** — the `app_rw` connection. RLS-enforced. What the app uses.
- **`MIGRATIONS_DATABASE_URL`** — the owner connection, which RLS does not
  restrict. Migrations and one-off maintenance only, never request handling.

`tests/import-boundary.test.ts` fails the test suite if a path reachable from
`src/app` imports the database client directly — transitively and through
dynamic imports, with positive controls proving the guard discriminates. That is
how the boundary stays true rather than remembered.

## Migrations are manual

`npm start` is `next start` — deploying does not migrate. A schema change means
running `npm run db:migrate` against the target database yourself, before the
code that needs it serves a request. Twenty-seven migrations are in `drizzle/`
(`0000`–`0026`); `0001` installs the RLS policies and the trigger that makes
`revision` append-only.

The app role (`app_rw`) has no DDL rights, by design. The migration credential
lives on the **`backup`** service — deliberately not on `web`, so a compromise of
the web process cannot alter the schema or the audit trail. Its host is
Railway-internal, so it needs the public-proxy host from `DATABASE_URL` grafted
on before it will resolve from a laptop:

```bash
export MIGRATIONS_DATABASE_URL=$(railway run --service backup -- node -e '
  const u = new URL(process.env.MIGRATIONS_DATABASE_URL);
  const p = new URL(process.env.DATABASE_URL);
  u.hostname = p.hostname; u.port = p.port;
  console.log(u.toString());
')
npx tsx scripts/migrate.ts
unset MIGRATIONS_DATABASE_URL
```

**Migrate before you push, not after.** `docs/runbooks/production-migrations.md`
has the one-time setup this needs, the emergency path when the code is already
deployed and throwing, and why the 2026-08-11 deploy took the site down.

## Services

Three Railway services beyond `web`: **`Postgres`**; **`backup`**, a nightly
cron that dumps to R2 (custom Dockerfile, `backup.Dockerfile`, for a
`pg_dump` client new enough for the server); and **`whisper-transcribe`**, a
self-hosted `whisper.cpp` server the audio-ingest feature transcribes
through instead of a paid API (also a custom Dockerfile, private-network
only, no public domain). Neither `backup` nor `whisper-transcribe`
autodeploys on push — see `AGENTS.md`'s "Traps" section for how each is
actually deployed, and the two different mechanisms that bind their
Dockerfiles to their services.

## Tests

```bash
npm test           # vitest, 1362 tests in 131 files
npx tsc --noEmit
npm run lint
```

Browser checks run headless against installed Chrome via `scripts/qa-viewport.js`;
`scripts/qa-session.ts` mints a session so an authed page can be driven without
the real sign-in.

## Docs

`docs/GATE-*.md` records, per shipped change, what was verified, what was not,
and what is known and accepted — including the defects that reached production
and why. `docs/FOLLOWUPS-*.md` holds what is still open.
`docs/DEFERRALS-single-user.md` is the register of everything deferred on the
grounds that only one person has an account, and is the gate on opening signup.
`docs/runbooks/` holds the manual procedures (migrations, restore drill).
`docs/superpowers/` holds the specs and plans behind the larger features.

**Gate docs are never re-edited after their branch merges**, so an item they
call open may since have been closed — check the code before believing one. The
`outstanding-work-survey` skill covers how.
