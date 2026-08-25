<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- Everything below is ours. `next dev` only rewrites the block above (it
     upserts between those markers and skips CLAUDE.md entirely while this file
     hosts the block — see generate-agent-files.js:102). Editing here is safe. -->

# Orientation

A private family-tree app: relatives, unions, events, stories, and contact
details. Next.js 16 App Router + Server Actions, drizzle-orm, Postgres 18 on
Railway (16 locally), vitest. Production is one tenant — `keefe`.

⚠ **Corrected 2026-08-18.** This paragraph read *"one tenant with one member —
the owner, a curator"* until today. That stopped being true on **2026-08-17**,
when two MEMBER accounts joined: `member-a@example.com` and
`member-b@example.com`, both linked to a person, both still live.
`docs/OPS-account-deletion-2026-08-17.md` records the state and this file was
never updated to match. Production today is **one tenant, three members: one
CURATOR and two MEMBERs**, and **32 person rows**, not the 1 that
`docs/DEFERRALS-single-user.md` D18 still cites. Verified by direct query
against `familytree`, 2026-08-18.

Why this correction is not cosmetic: nearly every deferral in
`docs/DEFERRALS-single-user.md` is defended by "the only person here is the
owner." That premise expired a day before anyone noticed, and the sentence you
are reading is the one that kept the expiry invisible. See that file's
`## Expire on the second USER` section — those rows are **live in production
now**, not pending.

**The single fact that reframes everything else: this was built for one user and
is being opened to more.** Dozens of choices were safe under "the only person
here is the owner" and stop being safe with a second member.
`docs/DEFERRALS-single-user.md` is the audited inventory of those — read it
before designing anything that touches permissions, invites, or privacy. It is
row-by-row verified against the code, with dated corrections where a row went
stale.

**Added 2026-08-24: there is now a platform-operator admin panel** at `/admin`
(`src/app/(admin)/`), reachable only by an account with `app_user.platform_admin
= true` — a flag with no app-pool write path at all, settable only by hand with
the database owner role. It covers identity, an append-only audit log, tenant
suspension, fleet-wide read-only visibility (Tenants/Users lists), and three
operator levers (suspend/reactivate a tenant, force sign-out a user, clear a
rate-limit lockout). See `docs/superpowers/specs/2026-08-24-admin-visibility-design.md`
for what shipped and why, and its §8 for what was deliberately deferred
(session elevation, cross-tenant break-glass, impersonation) and what those
need before anyone builds them. In production, `tkeefe66@gmail.com` is
currently the sole platform admin.

## Before you plan work

Run the `outstanding-work-survey` skill. Open work is parked across four doc
families (`GATE-*`, `FOLLOWUPS-*`, `DEFERRALS-*`, `OPS-*`, plus
`docs/runbooks/`), the heading vocabulary drifts, and `GATE-*` docs are never
re-edited — so they over-report unless you verify each item against the code.
The skill exists because a naive grep found a quarter of it.

## Traps that cost hours, each hit for real

- **RLS is not an error, it is silence.** Every domain table is tenant-scoped by
  RLS. A read or write on the app pool **outside `withTenant` matches nothing** —
  `SELECT` returns zero rows, `UPDATE` changes zero rows, neither throws. A QA
  check "passed" by comparing 0 to 0 this way, and a repair silently did nothing.
  If a query returns empty when data plainly exists, check the tenant before
  anything else.
- **`relation does not exist` is a DIFFERENT trap, and the bullet above sends you
  the wrong way.** RLS silence returns **zero rows and does not throw**. If a table
  that plainly exists reports `relation "x" does not exist`, you are connected to the
  Postgres service's default database — `railway` — which is **empty**. Production is
  **`familytree`**. Check the URL's path component before you check the tenant.
  `docs/runbooks/production-migrations.md` has the working host-rewrite recipe; do not
  re-derive it. (Verified 2026-08-18: `railway run --service backup` and
  `--service Postgres` both work — a classifier refusal names the *command*, usually
  an inlined credential, not the service flag.)
- **Never run `drizzle-kit push` or `drizzle-kit introspect`** against any
  database. Given the enum-order drift already present on `sex_at_birth`, it
  emits `DROP TYPE` plus a full table rewrite. Only `npm run db:generate` +
  `npm run db:migrate`, and read the generated SQL before applying it.
- **Migrations reach production BEFORE the code that reads them.** See
  `docs/runbooks/production-migrations.md` — and note the credential lives on the
  `backup` service and needs its host rewritten from `DATABASE_URL` to be
  reachable from a laptop. `railway run` executes locally with variables
  injected; it does not run inside Railway's network.
- **Pushing `main` deploys.** The `web` service autodeploys every push. `backup`
  deliberately does not — it deploys via `railway up`. The Railway CLI defaults
  to `backup`, so pass `--service web` explicitly.
- **A third service, `whisper-transcribe`, exists** — a self-hosted whisper.cpp
  transcription server, reached by `web` via `WHISPER_TRANSCRIBE_URL`. Like
  `backup`, it does NOT autodeploy — it's deployed manually via `railway up`.
  It has no public domain: private-network-only, by deliberate design (see
  `docs/superpowers/specs/2026-08-24-self-hosted-whisper-design.md` §2).
  **It is bound to its Dockerfile differently than `backup` is bound to
  `backup.Dockerfile`.** `backup` uses the `RAILWAY_DOCKERFILE_PATH` service
  *variable*. `whisper-transcribe` uses the service's `build.dockerfilePath`
  service *config* field instead (set via `railway environment edit --json`,
  not a variable) — two different binding mechanisms in this same project,
  neither discoverable from the other.
- **A schema change blinds the restore drill for up to 24 hours**, because the
  newest backup predates the new table and its row-count check fails on it. Take
  a backup manually first — `docs/runbooks/restore-drill.md` has the working
  invocation.
- **A repo method that writes a revision may mint its own `group_id` and not
  tell you.** `personRepo.softDelete` did exactly that, and `contactRepo.suppress`
  wrote none at all — so "the operation's revisions share a group" was assumed by
  a spec and true of nothing. If you need a group to span two repos, thread it in
  explicitly and check what the method already does with one.
- **A Railway service can have every credential it needs and still fail on
  its first real request, silently, in a way vitest can never catch.** The
  `family-tree-backups` R2 bucket had a CORS policy — for `backup`'s
  server-to-server writes, CORS doesn't apply — but no rule allowing a
  *browser* to `PUT` to it from `web`'s own origin. Nothing throws until a
  real browser makes a real cross-origin request; a presigned URL, the
  credentials, and every mocked test can all be correct and this still
  fails. If a browser-originated upload to R2 (or any bucket) mysteriously
  can't complete, check the bucket's CORS policy before anything else —
  Cloudflare dashboard → R2 → bucket → Settings → CORS Policy; the
  `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` pair scoped for object
  read/write cannot read or set it (`GetBucketCors`/`PutBucketCors` both
  return `AccessDenied`), so this is a human-in-the-dashboard fix, not a
  scriptable one.
- **A bare `void someAsyncFn()` in a Server Action is not reliably run to
  completion**, even on this app's persistent Node server (`next start` in
  a long-running container, not serverless) — Next's own docs specify
  `after()` (`next/server`) for background work started inside a Server
  Action, and the reasoning "it's a real container, not serverless, so a
  detached promise will just keep running" is exactly the assumption that
  failed in production: one recording's background pipeline ran, a
  near-identical one silently never started, no error either way. `after()`
  throws when called outside a real request scope, though — a plain vitest
  test calling a Server Action's internals directly has no such scope, so
  code relying on `after()` needs a fallback path for tests (see
  `detachIngestPipeline`, `src/lib/actions/ingest.ts`).

## What is and is not verified

**There is no component-test harness** — vitest only, no jsdom, no Testing
Library, no Playwright. Client components have no automated tests and cannot get
any without adding one. Browser verification is manual and lives in
`docs/QA-contacts.md` (32 checks, last run 2026-08-14, all passing),
`docs/QA-invites.md` (invite sending, sharing and accepting, last run
2026-08-17, all passing) and `docs/QA-signup.md` (open signup and tenant
creation, last run 2026-08-18 — written and ready to run, but the `/signup`
and `/app/new` routes it targets are deliberately unbuilt on this branch, so
every check but one is marked as such rather than executed), driven by
scripts kept under `.superpowers/`, which is gitignored — so screenshots cited
in gate docs exist on one machine and nowhere else.

`docs/QA-audio-ingest.md`'s checklist itself is still unrun — but the
feature it covers is not merely unverified the way `QA-signup.md`'s is. It
got a stronger kind of verification on 2026-08-24: a real recording, by a
real user, against production, end to end, transcribed by the self-hosted
`whisper-transcribe` service and extracted by Claude. Getting there
surfaced and fixed five real production bugs the feature had never hit
before (missing R2 credentials, no CORS policy on the R2 bucket, an
unreliable fire-and-forget pipeline kickoff, two Anthropic strict-schema
violations) — none caught by the vitest suite, all only visible against
the real API and real infrastructure. See `docs/FOLLOWUPS-audio-ingest.md`
for what surfaced immediately after that: the review screen has no
finished state, and suggestions can't yet become the structured
Residence/Education `event` rows the Info tab already supports.

The suite is 1362 tests across 131 files (measured via `npm test`,
2026-08-24 — this line read "1237 across 113" from 2026-08-18 until the D24
invite-link closure and the admin panel's Slice A each added their own test
files, then "1310 across 122" until the self-hosted-whisper switch and its
production fix wave — fetch error handling, the `after()` pipeline fix, and
two Anthropic strict-schema regression tests — added five more) and
genuinely good at the layers it covers: repos, actions, permissions, RLS
isolation, and a `pg_dump` redaction guarantee.

**Read a claim in these docs as a claim, not a fact.** The recurring defect here
is an assertion that reads as verified and is not — six were catalogued in
`docs/GATE-contacts.md`, and four more false statements were found and corrected
on 2026-08-13, including one labelled a hard blocker that had been fixed six days
earlier. Check before you act on one. Corrections are made in place with dated
notes rather than deletions, so the record shows what was believed and when.

## Conventions worth matching

Permission rules are **pure synchronous predicates** in `src/lib/db/queries/`,
deliberately separate from the actions that throw — which is why a TypeScript
predicate and its SQL twin can be asserted to agree row for row. Keep that
property. Removal is **suppression or soft delete**, never `DELETE`; the app role
has no `DELETE` grant on most tables. `revision` and `contact_access` are
append-only by trigger *and* by grant.

**Every write names its author, and the type system is what enforces it.** All
14 mutating repo methods take a required `actor`, `recordRevisions` takes a
required `changedBy`, and every `*Create` type requires `createdBy` — see
`src/lib/db/repos/actor.ts` for why, and `tests/revision-author.test.ts` for
the guard against a silent revert. This is NOT a `NOT NULL` on
`revision.changed_by` and can never become one: twenty production rows hold
NULL and an append-only table cannot be repaired first
(`docs/OPS-unattributed-revisions-2026-08-18.md`).

**An ops script must be told who is running it.** Set `OPS_ACTOR_EMAIL` to the
operator's account email; `scripts/script-actor.ts` resolves it against
`app_user` and throws before any write if it is unset or unknown. The script's
revisions carry that id plus `reason: 'script:<name>'`. There is no default on
purpose — a default is how twenty rows came to read "Unknown" forever.
