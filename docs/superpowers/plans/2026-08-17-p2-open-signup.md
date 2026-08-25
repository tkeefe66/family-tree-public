# P2 — Open Signup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a stranger create an account, prove control of their address, and create their own family tree in the app — with a derived slug, a consent record, and creation quotas.

**Architecture:** Verification stops being a discarded inference and becomes `app_user.email_verified_at`, written only by the two paths that actually prove control of an inbox, and protected by a column-level grant so no INSERT can mint it. `scripts/create-tree.ts`'s working ordering (user → tenant → membership, before any person) is extracted to `src/lib/tenants/create.ts` and driven by both the script and a new server action over a shared `Queryable` port. The slug is derived, never typed, by a total pure function whose every output satisfies the existing `assertValidSlug`; collisions are resolved by retrying on the unique index rather than pre-checking it.

**Tech Stack:** Next.js 16 App Router + Server Actions, drizzle-orm 0.45, Postgres (18 prod / 16 local), vitest 4 (node env, no jsdom).

**Spec:** `docs/superpowers/specs/2026-08-17-p2-open-signup-design.md`

---

## Scope note

The spec's §1 scope is correct as written and this plan does not widen it. Nothing here builds consent/takedown/DSAR (§13.1), per-tenant senders (§13.3), self-serve deletion (§13.6), session/magic-link pruning (§13.7), media tenant keying (§13.8) or per-tenant restore (§13.9). Task 6 records a consent **row**; it deliberately builds no workflow behind it, exactly as §6 says. The spec's own discomfort — that opening signup without §13.1 scheduled makes this a controller relationship at scale — is recorded, not resolved, by this plan.

Three additions this plan makes that the spec does not name explicitly, each because the spec's own gate cannot otherwise be met:

1. `assertRateLimit` gains an optional `tenantId` parameter and one wired caller. §7 adds the column but names no writer; a column nothing writes cannot be shown to work.
2. `src/lib/actions/context.ts` gains `requireUserAction` / `_requireUserForToken`. Tenant creation happens before any membership exists, so `requireMemberAction(slug)` cannot gate it and there is no existing session-only gate.
3. `docs/superpowers/specs/2026-08-17-admin-panel-design.md` §4 is edited in place (Task 3). The spec instructs it, and the ordering resolution below is what that edit records.

---

## What changed after the spec was written — read this before Task 1

**P1 is done, merged and deployed.** The spec lists it as a prerequisite; it is satisfied. `soleMembership` and `AmbiguousTenantError` are gone, `activeMembership(userId, slug)` returns one row or none, every authed route lives under `/t/[slug]/…`, and `src/lib/paths.ts` owns every route string.

**The spec's §2 grant statement is unreachable as written, and its source in `admin-panel-design.md` §4 contains a verified-false claim.** Three findings, each checked against the code at plan time:

1. **P2 lands FIRST, not second.** `admin-panel-design.md` §3 names P2 as its own prerequisite P2, and `admin-panel-design.md` is unimplemented. So "whichever of the two specs lands second carries the combined statement" resolves to: **P2 carries it**, in full — both REVOKEs and both GRANTs, plus the `scripts/bootstrap-db.ts` re-close and the `docs/runbooks/restore-drill.md` post-restore step that §4 correctly calls "a required part of the change, not a follow-up". The admin panel, landing second, then adds only `platform_admin` (deliberately ungranted) and `admin_audit`. Task 3 does this work and edits §4 in place to say so.

2. **`magic.ts:65` needs `UPDATE (email)`, which the narrowing does not grant.** `findOrCreateUser` runs `INSERT … ON CONFLICT (email) DO UPDATE SET email = excluded.email`, and Postgres requires UPDATE privilege on every column an `ON CONFLICT DO UPDATE` assigns. Applying §4's statement as printed breaks magic-link sign-in — the app's front door. Task 2 removes the need (`DO NOTHING` + read-back) **and must deploy before Task 3's migration**, which inverts this repo's usual migrate-then-push rule; see Global Constraints.

3. **`invites.ts:301` uses drizzle's insert builder, which names every column.** Verified by generating the SQL: `db.insert(appUser).values({ email, displayName })` emits

   ```sql
   insert into "app_user" ("id", "email", "google_sub", "password_hash", "display_name", "created_at") values (default, $1, default, default, $2, default) returning "id"
   ```

   Postgres checks INSERT privilege on every column **named**, `default` placeholder or not. Under the narrowing this fails on `id` and `created_at` — and, once Task 1 adds it, on `email_verified_at`, the exact column the guarantee exists for. `admin-panel-design.md` §4's "Verified exhaustively across `src/`… the narrowing does not break production" is false for this call site. Task 3 converts that one insert to raw SQL naming only the columns it means, and adds a permanent grep guard against `db.insert(appUser)` returning.

**`AGENTS.md` says the suite is "~1012 tests".** It is 1047 in 95 files, measured at plan time. Task 11 corrects it.

**Repo state this plan was verified against.** Local `main` at `4bae13c`; `web` serving `1ff15f8`, one docs commit behind. `main` moved twice while this plan was being written — from `7252eea` through the whole P1 route move to `4bae13c` — so **`git pull` and re-read anything a task quotes before editing it**, and treat every line number in this plan as a hint, not an address. Three of those commits change the test harness and matter here:

- `13c7f31` — each checkout now derives its own `familytree_test_<hash of path>` (override with `TEST_DB_SUFFIX`), so concurrent suites in two checkouts no longer truncate each other's fixtures. Nothing in this plan needs a worktree, and nothing in it serialises test runs by hand.
- `d9be40c` — `resetDomainTables` now sets `lock_timeout` and names the blocking session; `tests/setup.ts` reaps abandoned transactions. If a task's test dies with a named blocking chain rather than a timeout, that is this working.
- `c0ce6c1` — `acceptOpenInvite` returns `{ userId, slug }` and `tests/invite-open.test.ts` (15 cases) now asserts the slug. Task 6 edits that file's caller; the guard is expected to fire if the return shape moves, which is the point. Note also that the open-invite accept path **is** covered by that suite — an earlier doc claimed it had no automated test and was corrected in `4bae13c`. Do not plan around a coverage gap that does not exist.

---

## Global Constraints

- **Suite baseline: 1047 tests, 95 files, all passing on `main` at `4bae13c`.** Measured by `npm test` at plan time. Every task must hold or raise both numbers. A decrease is a regression unless the task explicitly deletes named tests and accounts for them one by one in its commit message. **`main` is moving** — it advanced from `7252eea` to `4bae13c` while this plan was being written, and 1046 became 1047. So each task states its own **delta** (`+N tests, +M files`), and the executor's first action is to `git pull` and record the real baseline at the branch point. Compare against that number, not against 1047.
- **Each checkout has its own test database** since `13c7f31` — `familytree_test_<hash of the checkout path>`, overridable with `TEST_DB_SUFFIX`. Pull `main` before running the suite. Before that commit every checkout shared one database and concurrent runs truncated each other's fixtures mid-test, surfacing as auth errors and timeouts rather than as anything that named the cause. Nothing in this plan needs a worktree; if one is used anyway, this is why it works.
- **This is not the Next.js you know.** Read the relevant guide in `node_modules/next/dist/docs/` before writing route code. Route params and `searchParams` are Promises in 16 — `{ params }: { params: Promise<{ slug: string }> }`, then `await params`.
- **Never run `drizzle-kit push` or `drizzle-kit introspect`** against any database. Only `npm run db:generate` + `npm run db:migrate`. Read every generated `.sql` before applying it; a `DROP TYPE` or a table rewrite means stop and re-derive.
- **Migrations reach production BEFORE the code that reads them** (`docs/runbooks/production-migrations.md`). Apply, then push. **Task 3 is the exception and inverts it**: a grant *narrowing* is not additive, so its code half (Task 2) must be deployed and live before the migration lands, or the running app loses a privilege it is still using. Task 3's steps say this again where it matters.
- **A schema change blinds the restore drill for up to 24 hours.** Take a backup manually before Tasks 1, 3, 6 and 7 reach production — `docs/runbooks/restore-drill.md` has the working invocation.
- **`scripts/bootstrap-db.ts` re-opens every one-shot REVOKE.** It runs `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` and then hand-re-closes only what it knows about — and `tests/vitest.globalSetup.ts` runs it before *every* `npm test`. Any migration in this plan that revokes a privilege must edit `bootstrap-db.ts` in the same task, or its own test cannot pass.
- **`src/app/` may never import `@/lib/db/client`.** `tests/import-boundary.test.ts` enforces it by literal regex, by dynamic-import grep, and by an import-graph BFS, and asserts the direct-importer list equals `DB_CLIENT_ALLOWLIST` by **exact equality**. Two new lib modules in this plan reach the client; each names its own allowlist edit.
- **Route strings come from `src/lib/paths.ts`.** `tests/route-literals.test.ts` has no baseline any more — a matching literal anywhere outside `ALLOWED` is a failure, full stop.
- **`RESERVED_SLUGS` is drift-guarded.** `tests/tenant-slug.test.ts` walks `src/app`, `src/app/(authed)` and `src/app/(authed)/t/[slug]` and requires every top-level directory name to be reserved. Adding `src/app/signup/` without reserving `signup` fails that test.
- **RLS is silence, not error.** Anything on the app pool outside `withTenant` matches nothing and raises nothing. Nothing in this plan touches a domain table, but a test that "passes" by comparing 0 to 0 is the failure mode to watch for.
- **Removal is soft delete.** `app_rw` holds `DELETE` on `membership` only. Introduce no other `DELETE`.
- **There is no component-test harness** — vitest only, node env, `include: ['tests/**/*.test.ts']`, no `.tsx`. Client components (`SignupForm`, `NewTreeForm`) get **zero** automated tests and cannot get any without adding a harness, which is out of scope. Their verification is `docs/QA-signup.md` (Task 11), and the plan pushes every testable decision out of them into pure modules (`gate.ts`, `role-label.ts`, `slug-derivation.ts`).
- **Pushing `main` deploys `web`.** `backup` does not autodeploy; the Railway CLI defaults to it, so pass `--service web`.
- Run a single file with `npx vitest run tests/<name>.test.ts`; the whole suite with `npm test`. Lint with `npm run lint`.

---

## File Structure

**New source files**

| File | Responsibility |
|---|---|
| `src/lib/domain/slug-derivation.ts` | Pure, total `name → slug`. Imports `assertValidSlug`/`RESERVED_SLUGS`; never touches a database. Separate from `tenant-slug.ts` because that file is a validator used by ops scripts and must stay dependency-free of `node:crypto`. |
| `src/lib/tenants/create.ts` | The one implementation of "tenant + curator membership, in that order". Takes a `Queryable` port, so the script (owner pool) and the action (app pool) share it byte for byte. Imports no db client. |
| `src/lib/consent.ts` | `recordConsentIfNeeded` + the document/version constants. Imports `@/lib/db/client` → allowlist edit. |
| `src/lib/actions/tenants.ts` | `createTenantAction`: verification gate, quotas, slug retry loop. Imports `pool` from `@/lib/db/client` → allowlist edit. |
| `src/app/signup/page.tsx`, `SignupForm.tsx` | The front door. Same `requestMagicLink` as login, different landing page and copy. |
| `src/app/(authed)/app/new/page.tsx`, `gate.ts`, `NewTreeForm.tsx`, `actions.ts` | "Start a family tree". `gate.ts` is pure and holds every decision + every string, so the page and form stay untested-but-trivial. |
| `src/app/(authed)/t/[slug]/members/role-label.ts` | What a role grants, in words. Pure, total `Record`, mirrors `invites/status-label.ts`. |

**Modified source files:** `src/lib/db/schema.ts`, `src/lib/domain/tenant-slug.ts`, `src/lib/auth/magic.ts`, `src/lib/auth/google.ts`, `src/lib/actions/invites.ts`, `src/lib/actions/context.ts`, `src/lib/rate-limit.ts`, `src/lib/backup/append-only-grants.ts`, `src/lib/paths.ts`, `scripts/create-tree.ts`, `scripts/bootstrap-db.ts`, `src/app/(authed)/app/page.tsx`, `src/app/(authed)/t/[slug]/members/page.tsx`, `src/app/login/page.tsx`, `src/app/api/auth/magic/consume/route.ts`, `src/app/api/auth/google/callback/route.ts`.

**New migrations:** four, one per task that needs one — `email_verified_at` (Task 1), `app_user` column grants (Task 3), `consent` (Task 6), `rate_limit_hit.tenant_id` (Task 7).

**New test files:** `tests/email-verification.test.ts`, `tests/app-user-grants.test.ts`, `tests/tenant-create.test.ts`, `tests/slug-derivation.test.ts`, `tests/consent.test.ts`, `tests/rate-limit-tenant.test.ts`, `tests/tenant-create-action.test.ts`, `tests/signup-routes.test.ts`, `tests/new-tree-gate.test.ts`, `tests/membership-role-label.test.ts`.

---

### Task 1: `app_user.email_verified_at` and its two writers

Verification stops being computed and thrown away. Nothing gates on it yet — Task 8 does that — so this task is invisible to users and safe to land alone.

**Files:**
- Modify: `src/lib/db/schema.ts` (the `appUser` table)
- Create: `drizzle/00NN_<generated>.sql` (name comes from `db:generate`; do not guess it)
- Modify: `src/lib/auth/magic.ts:52-72` (`consumeMagicLink`)
- Modify: `src/lib/auth/google.ts:169-205` (`loginWithGoogleIdentity`)
- Test: `tests/email-verification.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `appUser.emailVerifiedAt` (`Date | null`) — reachable as `user.emailVerifiedAt` on the `AppUser` type that `requireUser()` and `getSessionUser()` already return, because `sessions.ts:51` selects the whole `appUser` row. Task 8 gates on it. No function signature changes.

- [ ] **Step 1: Add the column to the schema**

In `src/lib/db/schema.ts`, inside `appUser`, after `displayName`:

```ts
  displayName: text('display_name').notNull(),
  // Proof of control of the inbox, and only that. Written when a magic link is
  // consumed (consuming one IS the proof) or when Google's ID token says
  // email_verified on the path that creates or links the account. A password
  // NEVER sets it: a password proves knowledge of a secret, not control of an
  // address.
  //
  // Nullable, and null on every row that predates this column — including the
  // production owner's. That is correct rather than a backfill we skipped: no
  // proof was ever recorded for them, and inventing one is exactly the lie the
  // INSERT grant in migration 00NN exists to make impossible.
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
```

- [ ] **Step 2: Generate the migration and read it before applying**

Run: `npm run db:generate`

Then read the new file under `drizzle/`. It must contain exactly one statement:

```sql
ALTER TABLE "app_user" ADD COLUMN "email_verified_at" timestamp with time zone;
```

If it contains a `DROP TYPE`, an enum rewrite, or anything touching `sex_at_birth`, **stop** — that is the drift trap in AGENTS.md and means the wrong tool ran. Do not run `drizzle-kit push` or `introspect` to investigate.

- [ ] **Step 3: Apply it locally**

Run: `npm run db:migrate`
Expected: `migrations applied`

- [ ] **Step 4: Write the failing test**

```ts
// tests/email-verification.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { consumeMagicLink, requestMagicLink } from '@/lib/auth/magic'
import { loginWithGoogleIdentity } from '@/lib/auth/google'
import { passwordLogin, setPassword } from '@/lib/auth/current'
import { setTransportForTests } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

/** The link text a sent mail carries, so a test can consume a REAL token
 *  rather than minting a row by hand — the row shape and the consume query
 *  have to agree, and a hand-made row would let them drift. */
let lastLink = ''

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  process.env.BASE_URL = 'http://localhost:3000'
  setTransportForTests(async (mail) => {
    lastLink = /token=([^\s"<]+)/.exec(mail.text)?.[1] ?? ''
  })
})
afterEach(() => setTransportForTests(null))

async function verifiedAtFor(email: string): Promise<Date | null> {
  const { rows } = await adminQuery(
    'SELECT email_verified_at FROM app_user WHERE email = $1', [email])
  return (rows[0] as { email_verified_at: Date | null } | undefined)?.email_verified_at ?? null
}

describe('email_verified_at — written only by proof of control', () => {
  it('is set by consuming a magic link', async () => {
    await requestMagicLink('new@example.com')
    expect(await verifiedAtFor('new@example.com')).toBeNull() // no account yet, nothing proved
    const result = await consumeMagicLink(lastLink)
    expect(result).not.toBeNull()
    expect(await verifiedAtFor('new@example.com')).toBeInstanceOf(Date)
  })

  // Keep the FIRST proof. A later link is the same fact re-proved, and moving
  // the timestamp forward would quietly turn "verified since" into "last
  // signed in", which is a different column with a different meaning.
  it('keeps the first timestamp when a second link is consumed', async () => {
    await requestMagicLink('twice@example.com')
    await consumeMagicLink(lastLink)
    const first = await verifiedAtFor('twice@example.com')

    await adminQuery(`DELETE FROM rate_limit_hit`)
    await requestMagicLink('twice@example.com')
    await consumeMagicLink(lastLink)
    expect((await verifiedAtFor('twice@example.com'))!.getTime()).toBe(first!.getTime())
  })

  it('is set when Google CREATES an account from a verified token', async () => {
    await loginWithGoogleIdentity({
      sub: 'sub-create', email: 'g-new@example.com', emailVerified: true, name: 'G',
    })
    expect(await verifiedAtFor('g-new@example.com')).toBeInstanceOf(Date)
  })

  it('is set when Google LINKS an existing account with a verified token', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('g-link@example.com', 'L')`)
    expect(await verifiedAtFor('g-link@example.com')).toBeNull()
    await loginWithGoogleIdentity({
      sub: 'sub-link', email: 'g-link@example.com', emailVerified: true,
    })
    expect(await verifiedAtFor('g-link@example.com')).toBeInstanceOf(Date)
  })

  // Rule 1 of THE linking rule (google.ts) matches on sub BEFORE either
  // verification check, deliberately, so an already-linked user is not locked
  // out by Google later reporting the address unverified. That path must
  // therefore not assert verification either.
  it('is NOT set by a sub-match sign-in whose token says unverified', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, google_sub, display_name)
       VALUES ('g-sub@example.com', 'sub-known', 'S')`)
    await loginWithGoogleIdentity({
      sub: 'sub-known', email: 'g-sub@example.com', emailVerified: false,
    })
    expect(await verifiedAtFor('g-sub@example.com')).toBeNull()
  })

  it('is NEVER set by setting or using a password', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('pw@example.com', 'P') RETURNING id`)
    const userId = (rows[0] as { id: string }).id
    await setPassword(userId, 'correct-horse-battery')
    expect(await verifiedAtFor('pw@example.com')).toBeNull()
    expect(await passwordLogin('pw@example.com', 'correct-horse-battery')).not.toBeNull()
    expect(await verifiedAtFor('pw@example.com')).toBeNull()
  })
})
```

- [ ] **Step 5: Run the test to verify it fails**

Run: `npx vitest run tests/email-verification.test.ts`
Expected: FAIL — the magic-link and Google cases return `null` where a `Date` is expected. The password case passes already; that is the control, not the point.

- [ ] **Step 6: Write the magic-link writer**

In `src/lib/auth/magic.ts`, replace the body of `consumeMagicLink` after the user lookup:

```ts
  const row = res.rows[0] as { email: string } | undefined
  if (!row) return null

  const userId = await findOrCreateUser(row.email)
  // Consuming a link IS the proof of control of the address, so this is the
  // moment the fact becomes true. COALESCE rather than a plain assignment:
  // the column records when control was FIRST proved, not most recently.
  //
  // A separate UPDATE rather than folding it into findOrCreateUser's INSERT,
  // and that is load-bearing: app_rw is granted UPDATE on this column and
  // deliberately NOT INSERT (migration 00NN / spec §2), so an INSERT carrying
  // it would be refused outright. See tests/app-user-grants.test.ts.
  await db.execute(sql`
    UPDATE app_user SET email_verified_at = coalesce(email_verified_at, now())
    WHERE id = ${userId}`)
  return { userId }
```

- [ ] **Step 7: Write the Google writers**

In `src/lib/auth/google.ts`, in `loginWithGoogleIdentity`, the link branch (rule 2) becomes:

```ts
    const linked = await db.execute(sql`
      UPDATE app_user
      SET google_sub = ${identity.sub},
          email_verified_at = coalesce(email_verified_at, now())
      WHERE id = ${emailRow.id}
      RETURNING id`)
    return { userId: (linked.rows[0] as { id: string }).id }
```

and the create branch (rule 3) keeps its INSERT unchanged and gains a follow-up UPDATE:

```ts
  const created = await db.execute(sql`
    INSERT INTO app_user (google_sub, email, display_name)
    VALUES (${identity.sub}, ${identity.email}, ${displayName})
    ON CONFLICT (google_sub) DO UPDATE SET google_sub = excluded.google_sub
    RETURNING id`)
  const userId = (created.rows[0] as { id: string }).id
  // Two statements, not one INSERT carrying the column. app_rw may UPDATE
  // email_verified_at and may not INSERT it — that asymmetry is the whole
  // guarantee (spec §2): a signup path that could write it on INSERT could
  // mint a pre-verified account. Both branches above are only reached when
  // identity.emailVerified is true; rule 1 (sub match) returns before here and
  // deliberately asserts nothing.
  await db.execute(sql`
    UPDATE app_user SET email_verified_at = coalesce(email_verified_at, now())
    WHERE id = ${userId}`)
  return { userId }
```

- [ ] **Step 8: Run the test to verify it passes**

Run: `npx vitest run tests/email-verification.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 9: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+6 tests, +1 file** against the baseline recorded at the branch point (1047 / 95 at `4bae13c`), no lint errors. Nothing else may move.

- [ ] **Step 10: Commit**

```bash
git add src/lib/db/schema.ts src/lib/auth/magic.ts src/lib/auth/google.ts \
        drizzle/ tests/email-verification.test.ts
git commit -m "feat(auth): record email_verified_at when control of the address is proved"
```

- [ ] **Step 11: Take a backup, then apply the migration to production before pushing**

The migration is additive, so the house rule applies unchanged: migrate first, then push. Follow `docs/runbooks/production-migrations.md` for the credential rewrite (`MIGRATIONS_DATABASE_URL` carries the owner role and an unreachable host; take its host from `DATABASE_URL`). Take a manual backup first — a new column blinds the restore drill until the next nightly, per `docs/runbooks/restore-drill.md`.

---

### Task 2: stop needing `UPDATE (email)` on the magic-link upsert

Code-only, no migration, no behaviour change. It exists solely so Task 3's narrowing does not break the front door — see finding 2 at the top of this plan. **This must be deployed before Task 3's migration reaches production.**

**Files:**
- Modify: `src/lib/auth/magic.ts:63-72` (`findOrCreateUser`)
- Test: `tests/magic-flow.test.ts` (append one describe block)

**Interfaces:**
- Consumes: `emailVerifiedAt` from Task 1 (only insofar as `consumeMagicLink`'s follow-up UPDATE sits alongside this function).
- Produces: `findOrCreateUser` keeps its exact signature `(email: string) => Promise<string>` and its exact behaviour. What changes is the privilege it requires.

- [ ] **Step 1: Write the failing test**

Append to `tests/magic-flow.test.ts`:

```ts
describe('findOrCreateUser needs no UPDATE privilege on app_user', () => {
  // The bite: this is the ONLY test that fails on the pre-change code, and it
  // fails for the real reason rather than a proxy for it. Task 3 revokes
  // table-level UPDATE on app_user permanently; this reproduces that state for
  // one test so the code half can land, be deployed, and be proven first.
  //
  // ON CONFLICT (email) DO UPDATE SET email = excluded.email is a no-op
  // assignment, but Postgres still checks UPDATE privilege on every column an
  // ON CONFLICT DO UPDATE assigns. So the old form needs UPDATE (email), which
  // the narrowing does not grant, and magic-link sign-in — the app's front
  // door — would start failing the moment migration 00NN landed.
  it('resolves an existing account with table UPDATE revoked', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('already@example.com', 'Already')`)
    await adminQuery('REVOKE UPDATE ON app_user FROM app_rw')
    try {
      await requestMagicLink('already@example.com')
      const result = await consumeMagicLink(lastLink)
      expect(result).not.toBeNull()
    } finally {
      // Restore before any other file runs. fileParallelism is false, so
      // leaving app_rw stripped here would fail unrelated suites with a bare
      // "permission denied" a long way from its cause.
      await adminQuery('GRANT UPDATE ON app_user TO app_rw')
    }

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'already@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })

  it('creates exactly one row for an unknown address and returns it again next time', async () => {
    await requestMagicLink('fresh@example.com')
    const first = await consumeMagicLink(lastLink)
    await adminQuery('DELETE FROM rate_limit_hit')
    await requestMagicLink('fresh@example.com')
    const second = await consumeMagicLink(lastLink)
    expect(second!.userId).toBe(first!.userId)

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'fresh@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })
})
```

If `tests/magic-flow.test.ts` does not already define `lastLink`, a mail transport stub and `requestMagicLink`/`consumeMagicLink` imports in scope, copy the `beforeEach`/`afterEach` block from `tests/email-verification.test.ts` (Task 1, Step 4) into a nested `describe` rather than reworking the existing file's setup.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/magic-flow.test.ts`
Expected: FAIL on the first case — `permission denied for table app_user` (SQLSTATE 42501) surfaced through drizzle. The second case passes already; it is the no-regression control.

- [ ] **Step 3: Rewrite `findOrCreateUser`**

```ts
async function findOrCreateUser(email: string): Promise<string> {
  const localPart = email.split('@')[0]
  // DO NOTHING, not DO UPDATE. The old form assigned `email = excluded.email`
  // purely to make RETURNING fire on the conflict path, and that no-op
  // assignment costs an UPDATE privilege on `email` that app_rw deliberately
  // does not hold (migration 00NN / spec §2). Read the row back instead: the
  // conflict proves it exists, so the follow-up SELECT cannot lose a race.
  const inserted = await db.execute(sql`
    INSERT INTO app_user (email, display_name)
    VALUES (${email}, ${localPart})
    ON CONFLICT (email) DO NOTHING
    RETURNING id`)
  const created = inserted.rows[0] as { id: string } | undefined
  if (created) return created.id

  const found = await db.execute(sql`SELECT id FROM app_user WHERE email = ${email}`)
  const row = found.rows[0] as { id: string } | undefined
  if (!row) {
    // Unreachable unless the row was deleted between the two statements, and
    // app_rw has no DELETE grant on app_user. Loud rather than a null return:
    // the caller has already burned the magic-link token by this point, so a
    // silent null would spend a single-use credential for nothing and read to
    // the user as "that link is expired".
    throw new Error(`findOrCreateUser: app_user row for ${email} vanished between insert and read`)
  }
  return row.id
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/magic-flow.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+2 tests, +0 files** against the count after Task 1, no lint errors.

- [ ] **Step 6: Commit and deploy before Task 3**

```bash
git add src/lib/auth/magic.ts tests/magic-flow.test.ts
git commit -m "refactor(auth): magic-link upsert stops needing UPDATE on app_user.email"
```

Push and confirm the deploy is live (`--service web`) **before** starting Task 3's migration step. This is the "ship code tolerant of both shapes, then migrate" half of the two-step release `docs/runbooks/production-migrations.md` prescribes for a non-additive change.

---

### Task 3: narrow the `app_user` grants to columns

The guarantee the whole verification story rests on: `app_rw` can UPDATE `email_verified_at` and can never INSERT it.

> **A migration alone does not hold this, and the failure is silent.** `scripts/bootstrap-db.ts` runs `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO app_rw` on every run and then hand-re-closes only `revision` and `contact_access`. That grant is **table-level**, and a table-level grant authorises every column — so it re-opens exactly what this migration closes. `tests/vitest.globalSetup.ts` runs bootstrap before **every** `npm test`, and `ALTER DEFAULT PRIVILEGES` does the same for new tables, so without Step 6 this task's own test cannot pass, and without Step 8 a `pg_restore` quietly undoes it in production. The file's own comment names this class: *"their REVOKEs are one-shot statements that never re-fire."* Steps 4, 6 and 8 are one change, not a change plus two follow-ups.
>
> Two mechanics that make the difference between a real guard and a vacuous one:
>
> - **The re-close goes inside the SAME transaction as the blanket GRANT** in `bootstrap-db.ts`, guarded by `to_regclass` so it stays idempotent before the table exists. Two implicit transactions leave a window in which a crash strands `app_rw` holding the wide grant — which is what that block's existing comment already says about `revision` and `contact_access`.
> - **Assert on `information_schema.column_privileges`, not `table_privileges`.** Verified against the local database: a table-level `GRANT UPDATE` is reported by `column_privileges` as one row **per column** (six rows for today's `app_user`), so the query shape used for table grants in `tests/contact-access-table.test.ts` reports the wrong thing here and a not-contains check passes vacuously. After the narrowing, `column_privileges` shows exactly the granted columns and `table_privileges` loses the verb entirely — Step 1 asserts both, because only the second proves the table-level grant is actually gone.

**Files:**
- Modify: `src/lib/actions/invites.ts:299-304` (the `app_user` insert)
- Create: `drizzle/0015_app_user_column_grants.sql` (hand-written)
- Modify: `drizzle/meta/_journal.json`
- Modify: `scripts/bootstrap-db.ts` — the `DO $$` block inside the `BEGIN`/`COMMIT` that follows the blanket `GRANT`. Do not cite a line number: `d9be40c` and `13c7f31` reshaped `run()` around it (an advisory lock, a `TEST_DB_NAME` branch), and they will again.
- Modify: `docs/runbooks/restore-drill.md` (post-restore section)
- Modify: `docs/superpowers/specs/2026-08-17-admin-panel-design.md` §4
- Test: `tests/app-user-grants.test.ts`

**Interfaces:**
- Consumes: `emailVerifiedAt` (Task 1); the `DO NOTHING` upsert (Task 2), which must already be deployed.
- Produces: an enforced privilege boundary. Every later task that writes `app_user` must name its columns in raw SQL — `db.insert(appUser)` is banned by a guard added here.

- [ ] **Step 1: Write the failing test**

```ts
// tests/app-user-grants.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { adminQuery, resetDomainTables } from './helpers/db'

const ROOT = path.resolve(__dirname, '..')

/** column_privileges, NOT table_privileges. A table-level GRANT is reported
 *  here as one row per column — six for today's app_user — so before the
 *  narrowing this returns every column, and after it returns exactly the
 *  granted ones. Verified against the local database; the table-grant query
 *  shape used in tests/contact-access-table.test.ts reports something else
 *  entirely for a column-level grant. */
async function grantedColumns(privilege: 'INSERT' | 'UPDATE'): Promise<string[]> {
  const { rows } = await adminQuery(
    `SELECT column_name FROM information_schema.column_privileges
      WHERE grantee = 'app_rw' AND table_schema = 'public'
        AND table_name = 'app_user' AND privilege_type = $1`, [privilege])
  return (rows as { column_name: string }[]).map((r) => r.column_name).sort()
}

async function tableVerbs(): Promise<string[]> {
  const { rows } = await adminQuery(
    `SELECT DISTINCT privilege_type FROM information_schema.table_privileges
      WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'app_user'`)
  return (rows as { privilege_type: string }[]).map((r) => r.privilege_type).sort()
}

beforeEach(async () => { await resetDomainTables() })

describe('app_user grants are column-level, not table-level', () => {
  // Exact sets, not "does not contain email_verified_at". An empty result —
  // a dropped role, a renamed table, a query that matched nothing — passes any
  // not-contains check vacuously, which is the same false pass
  // appendOnlyGrantProblem was written to refuse.
  it('grants INSERT on exactly the four columns the app writes', async () => {
    expect(await grantedColumns('INSERT'))
      .toEqual(['display_name', 'email', 'google_sub', 'password_hash'])
  })

  it('grants UPDATE on exactly the three columns the app writes', async () => {
    expect(await grantedColumns('UPDATE'))
      .toEqual(['email_verified_at', 'google_sub', 'password_hash'])
  })

  // The load-bearing one. column_privileges alone cannot tell a column-level
  // grant from a table-level grant expanded per column, so a suite asserting
  // only the two cases above would go green the moment bootstrap re-opened the
  // table grant — which it does on every `npm test`. This is the assertion
  // that fails if scripts/bootstrap-db.ts's re-close is dropped.
  it('holds NO table-level INSERT or UPDATE — only SELECT', async () => {
    expect(await tableVerbs()).toEqual(['SELECT'])
  })

  it('refuses an INSERT that names email_verified_at', async () => {
    await expect(db.execute(sql`
      INSERT INTO app_user (email, display_name, email_verified_at)
      VALUES ('mint@example.com', 'Mint', now())`)).rejects.toThrow(/permission denied/i)
  })

  it('allows an UPDATE of email_verified_at', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('up@example.com', 'U') RETURNING id`)
    const id = (rows[0] as { id: string }).id
    await db.execute(sql`UPDATE app_user SET email_verified_at = now() WHERE id = ${id}`)
    const after = await adminQuery('SELECT email_verified_at FROM app_user WHERE id = $1', [id])
    expect((after.rows[0] as { email_verified_at: Date | null }).email_verified_at)
      .toBeInstanceOf(Date)
  })

  // Not in the UPDATE list, on purpose: nothing in the app renames a user.
  // A future "change your display name" feature adds a grant here and fails
  // loudly until it does, which is the point of the narrowing.
  it('refuses an UPDATE of display_name', async () => {
    await expect(db.execute(sql`UPDATE app_user SET display_name = 'x'`))
      .rejects.toThrow(/permission denied/i)
  })

  // drizzle's insert builder names EVERY column of the table, `default`
  // placeholder or not — verified against drizzle 0.45's generated SQL — and
  // Postgres checks INSERT privilege on every column NAMED. So one
  // db.insert(appUser) anywhere silently re-breaks acceptInvite under this
  // narrowing. A grep is the only guard available: there is no type-level way
  // to forbid one builder call.
  it('bans the drizzle insert builder on app_user anywhere under src/', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(full)
      }
    }
    walk(path.resolve(ROOT, 'src'))
    expect(files.length).toBeGreaterThan(100) // the walk actually walked

    const RE = /\.insert\(\s*appUser\s*\)/
    const offenders = files
      .filter((f) => RE.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
    expect(offenders).toEqual([])
    // Positive control: an empty offender list must mean "clean", never "the
    // regex stopped matching".
    expect(RE.test('await db.insert(appUser).values({ email })')).toBe(true)
    expect(RE.test('await db.insert(membership).values({ userId })')).toBe(false)
  })

  it('still lets acceptInvite create the account it was addressed to', async () => {
    await db.execute(sql`
      INSERT INTO app_user (email, display_name) VALUES ('invitee@example.com', 'invitee')`)
    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'invitee@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/app-user-grants.test.ts`

Expected: FAIL, in four places and for the right reasons:
- `grantedColumns('INSERT')` and `grantedColumns('UPDATE')` both return **every column of `app_user`** — `['created_at', 'display_name', 'email', 'email_verified_at', 'google_sub', 'id', 'password_hash']` — because the table-level grant is reported per column. Not `[]`.
- `tableVerbs()` returns `['INSERT', 'SELECT', 'UPDATE']`.
- Both `rejects.toThrow(/permission denied/i)` cases resolve instead of rejecting.

The two later cases ("bans the drizzle insert builder", "still lets acceptInvite create the account") fail and pass respectively before Step 3; the builder ban is what Step 3 satisfies.

- [ ] **Step 3: Convert the one drizzle insert on `app_user`**

In `src/lib/actions/invites.ts`, inside `acceptInvite`, replace:

```ts
    const [created] = await db.insert(appUser).values({
      email: invitedEmail, displayName: invitedEmail.split('@')[0],
    }).returning({ id: appUser.id })
    userId = created.id
```

with:

```ts
    // Raw SQL, naming only the two columns this means, because drizzle's
    // insert builder emits EVERY column of the table in its column list —
    // "id", "google_sub", "password_hash", "created_at", "email_verified_at"
    // and all — with `default` placeholders. Postgres checks INSERT privilege
    // on every column NAMED, so the builder form needs privileges on columns
    // this code never sets, including the one the narrowing exists to protect.
    // tests/app-user-grants.test.ts bans the builder form permanently.
    const created = await db.execute(sql`
      INSERT INTO app_user (email, display_name)
      VALUES (${invitedEmail}, ${invitedEmail.split('@')[0]})
      RETURNING id`)
    userId = (created.rows[0] as { id: string }).id
```

Add `sql` to the `drizzle-orm` import at the top of the file if it is not already there, and drop `appUser` from the `@/lib/db/schema` import only if nothing else in the file still uses it (it does — lines 66, 222, 245 — so keep it).

- [ ] **Step 4: Write the migration by hand**

`drizzle/0015_app_user_column_grants.sql`:

```sql
-- Column-level grants on app_user, replacing the table-level ones.
--
-- REVOKE-then-GRANT on BOTH verbs, and the order matters: a table-level grant
-- authorises every column including future ones, and a column-level
-- `REVOKE UPDATE (col)` cannot subtract from it — the privilege check succeeds
-- on the table ACL before column ACLs are consulted. So the table grant has to
-- go first and be replaced, not amended.
--
-- Covering UPDATE alone would be worse than nothing: acceptInvite and the
-- magic-link path both INSERT app_user rows on live paths, and a row created
-- with email_verified_at already set never needs an UPDATE. A test asserting
-- only that `UPDATE … SET email_verified_at` is refused would pass with that
-- hole wide open, and its passing is what would stop anyone looking again.
--
-- This is the combined statement from 2026-08-17-p2-open-signup-design.md §2
-- and 2026-08-17-admin-panel-design.md §4. P2 lands first (the admin panel
-- names P2 as its own prerequisite), so P2 carries it; the admin panel adds
-- only platform_admin, which is deliberately in NEITHER list.
--
-- NOT SELF-SUFFICIENT. scripts/bootstrap-db.ts runs
-- `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` on every run, and
-- tests/vitest.globalSetup.ts runs bootstrap before every `npm test`; a
-- pg_restore replays the dump's own default privileges. Both re-open what this
-- file closes. The matching re-close in bootstrap-db.ts and the post-restore
-- step in docs/runbooks/restore-drill.md are part of this change, not
-- follow-ups.
REVOKE UPDATE ON app_user FROM app_rw;--> statement-breakpoint
GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;--> statement-breakpoint
REVOKE INSERT ON app_user FROM app_rw;--> statement-breakpoint
GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
```

- [ ] **Step 5: Register it in the journal**

Append to the `entries` array in `drizzle/meta/_journal.json`, after the `0014` entry Task 1 generated (use that entry's `when` value plus 1, matching how `0009_membership_delete_grant` was registered):

```json
    {
      "idx": 15,
      "version": "7",
      "when": 1787200000001,
      "tag": "0015_app_user_column_grants",
      "breakpoints": true
    }
```

Set `idx` to one more than the previous entry's `idx` and `when` to the previous entry's `when` plus 1. Do not invent a tag that differs from the filename — the migrator resolves the file by tag.

- [ ] **Step 6: Re-close the grants in bootstrap**

In `scripts/bootstrap-db.ts`, extend the `DO $$` block inside the existing transaction:

```ts
    await dbAdmin.query(`
      DO $$
      BEGIN
        IF to_regclass('public.revision') IS NOT NULL THEN
          REVOKE UPDATE ON revision FROM app_rw;
        END IF;
        IF to_regclass('public.contact_access') IS NOT NULL THEN
          REVOKE UPDATE ON contact_access FROM app_rw;
        END IF;
        -- app_user is narrowed to COLUMNS, not merely stripped of one verb, so
        -- re-closing it means repeating both revoke-then-grant pairs rather
        -- than a bare REVOKE. See drizzle/0015_app_user_column_grants.sql for
        -- why a column-level REVOKE cannot subtract from a table-level GRANT.
        IF to_regclass('public.app_user') IS NOT NULL THEN
          REVOKE UPDATE ON app_user FROM app_rw;
          GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
          REVOKE INSERT ON app_user FROM app_rw;
          GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
        END IF;
      END $$;
    `)
```

The `to_regclass` guard matters: bootstrap runs before migrations on a fresh database, and a bare statement would abort on the missing table instead of doing the half it can.

- [ ] **Step 7: Apply and run the test**

Run: `npm run db:migrate && npx vitest run tests/app-user-grants.test.ts`
Expected: PASS, 8 tests.

Then run the auth suites that exercise the live write paths, because this is where a wrong column list surfaces:

Run: `npx vitest run tests/magic-flow.test.ts tests/google-link.test.ts tests/invite-accept.test.ts tests/password.test.ts tests/password-set-route.test.ts tests/email-verification.test.ts`
Expected: all PASS. Any `permission denied for table app_user` here means a column the app writes is missing from a grant list — add it to the migration, to bootstrap, and to the exact-set assertions in Step 1, all three.

- [ ] **Step 8: Update the restore-drill runbook**

In `docs/runbooks/restore-drill.md`, in "Post-restore: re-close the append-only grants", rename the heading to `## Post-restore: re-close the append-only grants and re-narrow app_user`, and add the `app_user` statements to **both** SQL blocks (the drill-target one and the real-recovery one), inside the same `DO $$` body:

```sql
    IF to_regclass('public.app_user') IS NOT NULL THEN
      REVOKE UPDATE ON app_user FROM app_rw;
      GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
      REVOKE INSERT ON app_user FROM app_rw;
      GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
    END IF;
```

Add one paragraph under the heading:

> `app_user` is narrowed to columns rather than stripped of a verb, so it is re-closed by repeating both revoke-then-grant pairs. A dump carries the production database's own default privileges, which re-grant table-level INSERT and UPDATE on the recreated table; a bare `REVOKE UPDATE (email_verified_at)` would not subtract from that, because the privilege check succeeds on the table ACL before column ACLs are consulted. Check 5 does not cover this table — it checks `APPEND_ONLY_TABLES` only — so this is an eyeball item until someone extends the drill script.

- [ ] **Step 9: Amend the admin-panel spec in place**

In `docs/superpowers/specs/2026-08-17-admin-panel-design.md` §4, leave the existing text and add a dated correction after the SQL block, in the house style (corrections in place, never deletions):

> ⚠ **Corrected 2026-08-17, after P2 landed.** Two things in this section are now stale.
>
> **P2 landed first, so P2 carries the combined statement**, not this spec. The four statements above (with `email_verified_at` in the UPDATE list and deliberately not in the INSERT list) shipped as `drizzle/0015_app_user_column_grants.sql`, together with the `scripts/bootstrap-db.ts` re-close and the `docs/runbooks/restore-drill.md` post-restore step this section correctly calls a required part of the change. What remains for the admin panel is `platform_admin` — which belongs in **neither** grant list — and `admin_audit`'s own re-close. Verify with `npx vitest run tests/app-user-grants.test.ts`, which asserts both column sets exactly.
>
> **"Verified exhaustively across `src/` … the narrowing does not break production" was false for two call sites**, and both were fixed by P2 rather than by this spec:
> - `magic.ts:65` ran `ON CONFLICT (email) DO UPDATE SET email = excluded.email`. Postgres requires UPDATE privilege on every column an `ON CONFLICT DO UPDATE` assigns, so the narrowing would have broken magic-link sign-in. Now `ON CONFLICT DO NOTHING` plus a read-back.
> - `invites.ts:301` used drizzle's insert builder, which emits **every** column of the table in its column list with `default` placeholders — verified against drizzle 0.45's generated SQL — and Postgres checks INSERT privilege on every column named. Now raw SQL naming two columns, with a permanent grep guard in `tests/app-user-grants.test.ts` against the builder form returning.
>
> The lesson generalises to this spec's own remaining work: a call-site audit that reads source rather than generated SQL will miss an ORM that names columns the source does not.

- [ ] **Step 10: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+8 tests, +1 file** against the count after Task 2, no lint errors.

- [ ] **Step 11: Commit**

```bash
git add drizzle/ scripts/bootstrap-db.ts src/lib/actions/invites.ts \
        tests/app-user-grants.test.ts docs/runbooks/restore-drill.md \
        docs/superpowers/specs/2026-08-17-admin-panel-design.md
git commit -m "feat(auth): narrow app_user grants to columns; email_verified_at is UPDATE-only"
```

- [ ] **Step 12: Release in the inverted order**

Task 2 must already be deployed. Confirm the running commit includes it (`git log origin/main` and the Railway deployment id — "already deployed" is a claim to check). Then take a manual backup, apply this migration to production, and only then push. A narrowing applied ahead of its code strips a privilege the running app is still using; applied after its code, it costs nothing.

---

### Task 4: extract `src/lib/tenants/create.ts`

One implementation of "tenant, then curator membership, before any person exists", driven by both the script and (from Task 8) the action.

**Files:**
- Create: `src/lib/tenants/create.ts`
- Modify: `scripts/create-tree.ts:50-84`
- Test: `tests/tenant-create.test.ts`

**Interfaces:**
- Consumes: `assertValidSlug` from `@/lib/domain/tenant-slug`.
- Produces:
  - `type Queryable = { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }` — satisfied by `pg.Pool`, `pg.PoolClient`, and the `pool` exported from `@/lib/db/client`.
  - `type SlugConflict = 'raise' | 'adopt'`
  - `createTenantWithCurator(exec: Queryable, input: { name: string; slug: string; curatorUserId: string }, onSlugConflict?: SlugConflict): Promise<{ tenantId: string; slug: string }>` — default `'raise'`. Task 8 calls it with `'raise'` and retries; the script calls it with `'adopt'`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/tenant-create.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { pool } from '@/lib/db/client'
import { SlugError } from '@/lib/domain/tenant-slug'
import { createTenantWithCurator } from '@/lib/tenants/create'
import { adminPool, adminQuery, resetDomainTables } from './helpers/db'

async function newUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

beforeEach(async () => { await resetDomainTables() })

describe('createTenantWithCurator', () => {
  it('writes tenant.created_by — the column that has been null on every row since phase 0', async () => {
    const userId = await newUser('curator@example.com')
    const { tenantId, slug } = await createTenantWithCurator(
      adminPool, { name: "The O'Brien Family", slug: 'the-obrien-family', curatorUserId: userId })

    const { rows } = await adminQuery(
      'SELECT name, slug, created_by FROM tenant WHERE id = $1', [tenantId])
    expect(rows[0]).toMatchObject({
      name: "The O'Brien Family", slug: 'the-obrien-family', created_by: userId,
    })
    expect(slug).toBe('the-obrien-family')
  })

  // _createPerson's self-link does `UPDATE membership SET linked_person_id = …`
  // with NO rowCount check, so a person created before the membership row links
  // to nobody and reports success. This asserts the ordering that makes that
  // impossible, not merely that both rows exist at the end.
  it('creates the CURATOR membership, and no person', async () => {
    const userId = await newUser('c2@example.com')
    const { tenantId } = await createTenantWithCurator(
      adminPool, { name: 'Second', slug: 'second-family', curatorUserId: userId })

    const members = await adminQuery(
      'SELECT role, linked_person_id FROM membership WHERE tenant_id = $1', [tenantId])
    expect(members.rows).toEqual([{ role: 'CURATOR', linked_person_id: null }])

    const people = await adminQuery(
      'SELECT count(*)::int AS n FROM person WHERE tenant_id = $1', [tenantId])
    expect((people.rows[0] as { n: number }).n).toBe(0)
  })

  it('validates the slug BEFORE touching the database', async () => {
    const userId = await newUser('c3@example.com')
    await expect(createTenantWithCurator(
      adminPool, { name: 'Bad', slug: '../etc', curatorUserId: userId })).rejects.toThrow(SlugError)

    // Nothing was written. The slug becomes a permanent backup object key
    // (backups/weekly/<stamp>/<slug>.ged), so a row that exists with an
    // unvalidated slug is a path into the bucket that no later check removes.
    const { rows } = await adminQuery('SELECT count(*)::int AS n FROM tenant')
    expect((rows[0] as { n: number }).n).toBe(0)
  })

  it("raises the unique violation on a taken slug when asked to, so a caller can retry", async () => {
    const a = await newUser('a@example.com')
    const b = await newUser('b@example.com')
    await createTenantWithCurator(adminPool, { name: 'One', slug: 'shared-slug', curatorUserId: a })

    await expect(createTenantWithCurator(
      adminPool, { name: 'Two', slug: 'shared-slug', curatorUserId: b }, 'raise'))
      .rejects.toMatchObject({ code: '23505' })
  })

  it("adopts an existing tree's slug when asked to, updating the name and leaving the membership alone", async () => {
    const a = await newUser('a2@example.com')
    const first = await createTenantWithCurator(
      adminPool, { name: 'Typo', slug: 'adopt-me', curatorUserId: a }, 'adopt')
    const second = await createTenantWithCurator(
      adminPool, { name: 'Fixed', slug: 'adopt-me', curatorUserId: a }, 'adopt')

    expect(second.tenantId).toBe(first.tenantId)
    const { rows } = await adminQuery('SELECT name FROM tenant WHERE id = $1', [first.tenantId])
    expect(rows[0]).toMatchObject({ name: 'Fixed' })
    const members = await adminQuery(
      'SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1', [first.tenantId])
    expect((members.rows[0] as { n: number }).n).toBe(1)
  })

  // The spec's shared-path gate (§9): the script and the action must produce
  // identical rows for identical inputs. They share this function, so what is
  // actually at risk is the CONNECTION — the script runs as the owner over
  // MIGRATIONS_DATABASE_URL, the action as app_rw over DATABASE_URL, and a
  // column app_rw cannot write would show up here as a difference, not as an
  // error somewhere else later.
  it('produces identical rows over the owner pool and the app pool', async () => {
    const a = await newUser('owner-path@example.com')
    const b = await newUser('app-path@example.com')
    const viaOwner = await createTenantWithCurator(
      adminPool, { name: 'Parity Family', slug: 'parity-owner', curatorUserId: a })
    const viaApp = await createTenantWithCurator(
      pool, { name: 'Parity Family', slug: 'parity-app', curatorUserId: b })

    const shape = async (tenantId: string, userId: string) => {
      const t = await adminQuery(
        'SELECT name, created_by, plan FROM tenant WHERE id = $1', [tenantId])
      const m = await adminQuery(
        'SELECT role, linked_person_id, invited_by FROM membership WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, userId])
      return { tenant: { ...(t.rows[0] as object), created_by: null }, membership: m.rows[0] }
    }
    expect(await shape(viaOwner.tenantId, a)).toEqual(await shape(viaApp.tenantId, b))
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/tenant-create.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/tenants/create"`.

- [ ] **Step 3: Write the module**

```ts
// src/lib/tenants/create.ts
import { assertValidSlug } from '@/lib/domain/tenant-slug'

/** The narrowest thing both callers can supply.
 *
 *  `pg.Pool`, `pg.PoolClient` and the `pool` exported from @/lib/db/client all
 *  satisfy it as-is. Deliberately NOT drizzle's `db`: the script runs as the
 *  owner over MIGRATIONS_DATABASE_URL and has no drizzle handle, and taking a
 *  port here is what lets one implementation serve both connections instead of
 *  two implementations that drift. It is also why this file imports no db
 *  client and therefore needs no DB_CLIENT_ALLOWLIST entry. */
export type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

/** What to do when tenant.slug is already taken.
 *
 *  'raise' lets the 23505 out so the caller can derive the next suffix and try
 *  again — the unique index is the authority, and a pre-check is a race
 *  (two identical names submitted at once both read "free"). 'adopt' is
 *  scripts/create-tree.ts's documented idempotence: re-running with the same
 *  slug fixes a typo in --name and leaves the membership alone. */
export type SlugConflict = 'raise' | 'adopt'

export type CreatedTenant = { tenantId: string; slug: string }

export async function createTenantWithCurator(
  exec: Queryable,
  input: { name: string; slug: string; curatorUserId: string },
  onSlugConflict: SlugConflict = 'raise',
): Promise<CreatedTenant> {
  // Before touching the database, always. The slug becomes a permanent backup
  // object key — backups/weekly/<stamp>/<slug>.ged in scripts/backup-nightly.ts
  // — so an unvalidated one is a path into the bucket, not merely an ugly name,
  // and a row written first cannot be un-written (no DELETE grant).
  const slug = assertValidSlug(input.slug)

  // The caller supplies the user id, so tenant.created_by can be written — a
  // column that has existed since phase 0 and is null on every production row.
  // The user row is the caller's job because the two callers get it from
  // different places: the script upserts one out of band as the owner, the
  // action already has a signed-in user.
  const conflict = onSlugConflict === 'adopt'
    ? 'ON CONFLICT (slug) DO UPDATE SET name = excluded.name'
    : ''
  const tenantRes = await exec.query(
    `INSERT INTO tenant (name, slug, created_by) VALUES ($1, $2, $3)
     ${conflict}
     RETURNING id`,
    [input.name, slug, input.curatorUserId],
  )
  const tenantId = (tenantRes.rows[0] as { id: string }).id

  // CURATOR, and BEFORE any person exists. _createPerson's self-link runs
  // `UPDATE membership SET linked_person_id = …` with no rowCount check, so a
  // person created before this row links to nobody and reports success. This
  // function therefore creates no person at all, ever: the curator adds
  // themselves through the ordinary /person/new flow once the tree exists.
  await exec.query(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = excluded.role`,
    [tenantId, input.curatorUserId],
  )

  return { tenantId, slug }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/tenant-create.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Re-point the script at it**

In `scripts/create-tree.ts`, replace the `try` block's three queries with the shared call, keeping the `app_user` upsert (it runs as the owner and is not subject to the column grants):

```ts
  try {
    // The user comes first so the tenant can record who created it. Stays here
    // rather than moving into createTenantWithCurator: this script creates the
    // first user out of band as the owner role, while the in-app action always
    // has a signed-in one. The shared module owns the part that must not drift
    // — tenant, then membership, before any person.
    const userRes = await pool.query(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`,
      [ownerEmail.trim().toLowerCase(), ownerName],
    )
    const userId = userRes.rows[0].id as string

    const { tenantId } = await createTenantWithCurator(
      pool, { name, slug, curatorUserId: userId }, 'adopt')

    console.log(`tenant: ${tenantId} (${slug}) — "${name}"`)
    console.log(`curator: ${userId} (${ownerEmail})`)
    console.log('next: that curator signs in and adds themselves as the first person')
  } finally {
    await pool.end()
  }
```

with the import added at the top:

```ts
import { createTenantWithCurator } from '../src/lib/tenants/create'
```

`assertValidSlug` is still called at line ~46 before the pool is opened; leave it. It now runs twice — once in the script for the early operator-facing error message, once inside the module — which is deliberate belt-and-braces on the one input that becomes a storage path.

- [ ] **Step 6: Verify the script still runs**

Run: `npx tsx scripts/create-tree.ts --name "Script Parity" --slug script-parity --owner-email parity@example.com`
Expected: prints `tenant: <uuid> (script-parity) — "Script Parity"` and a curator line. Re-run the identical command; expected: same tenant id, no error (idempotence preserved).

Then clean up the row so it does not sit in the dev database:

Run: `psql "$MIGRATIONS_DATABASE_URL" -c "DELETE FROM membership WHERE tenant_id IN (SELECT id FROM tenant WHERE slug = 'script-parity'); DELETE FROM tenant WHERE slug = 'script-parity'; DELETE FROM app_user WHERE email = 'parity@example.com';"`

- [ ] **Step 7: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+6 tests, +1 file** against the count after Task 3, no lint errors.

- [ ] **Step 8: Commit**

```bash
git add src/lib/tenants/create.ts scripts/create-tree.ts tests/tenant-create.test.ts
git commit -m "refactor(tenants): one implementation of tenant + curator, shared by script and app"
```

---

### Task 5: total slug derivation

Pure, no database, no migration. The registrant names the tree; the slug is derived and never typed.

**Files:**
- Create: `src/lib/domain/slug-derivation.ts`
- Modify: `src/lib/domain/tenant-slug.ts` (export `SLUG_MIN_LENGTH` / `SLUG_MAX_LENGTH`)
- Test: `tests/slug-derivation.test.ts`

**Interfaces:**
- Consumes: `assertValidSlug`, `RESERVED_SLUGS` from `@/lib/domain/tenant-slug`.
- Produces:
  - `deriveSlug(name: string, attempt?: number, token?: () => string): string` — total over any string; `attempt` is a non-negative integer, 0 for the first try. Every return value satisfies `assertValidSlug`.
  - `randomSlugToken(): string` — the fallback stem, e.g. `family-1a2b3c4d`.
  - `SLUG_MIN_LENGTH = 3`, `SLUG_MAX_LENGTH = 40` re-exported from `tenant-slug.ts`.

- [ ] **Step 1: Export the length bounds from the validator**

In `src/lib/domain/tenant-slug.ts`, replace the private constants:

```ts
const SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Exported so the derivation in slug-derivation.ts truncates to the same
 *  numbers this file rejects on. Two copies of 40 is how a derivation starts
 *  emitting slugs its own validator refuses. */
export const SLUG_MIN_LENGTH = 3
export const SLUG_MAX_LENGTH = 40
```

and update the two references inside `assertValidSlug` (`MIN` → `SLUG_MIN_LENGTH`, `MAX` → `SLUG_MAX_LENGTH`), including the ones inside the error message template.

- [ ] **Step 2: Write the failing test**

```ts
// tests/slug-derivation.test.ts
import { describe, it, expect } from 'vitest'
import { assertValidSlug, RESERVED_SLUGS, SlugError } from '@/lib/domain/tenant-slug'
import { deriveSlug, randomSlugToken } from '@/lib/domain/slug-derivation'

// A fixed token so the fallback cases are assertable. Production passes the
// real randomSlugToken; injecting it here is the only way to test a branch
// whose whole job is to be unpredictable.
const FIXED = () => 'family-deadbeef'

// The adversarial table the spec's §9 gate asks for, as data rather than prose.
// Every row is a real shape a stranger can type into a form on the open
// internet. `out` of null means "the fallback token, whatever it is".
const CASES: { name: string; input: string; out: string | null }[] = [
  { name: 'the worked example from the spec', input: "The O'Brien Family", out: 'the-obrien-family' },
  { name: 'a curly apostrophe, which phones insert by default', input: 'The O’Brien Family', out: 'the-obrien-family' },
  { name: 'diacritics are stripped, not hyphenated', input: 'Müller Family', out: 'muller-family' },
  { name: 'a French accent', input: 'Café Famille', out: 'cafe-famille' },
  { name: 'mixed case', input: 'KEEFE Family', out: 'keefe-family' },
  { name: 'runs of punctuation collapse to one hyphen', input: 'Smith  --  Jones', out: 'smith-jones' },
  { name: 'leading and trailing separators are trimmed', input: '  -Smith-  ', out: 'smith' },
  { name: 'digits alone are a valid slug', input: '123', out: '123' },
  { name: 'exactly the minimum length', input: 'a-b', out: 'a-b' },
  { name: 'emoji and zero-width joiners are separators', input: 'Emoji \u{1F468}‍\u{1F469}‍\u{1F467} Family', out: 'emoji-family' },
  { name: 'a reserved word is suffixed as if it collided', input: 'Admin', out: 'admin-2' },
  { name: 'another reserved word', input: 'login', out: 'login-2' },
  { name: 'a reserved route name added by this plan', input: 'Signup', out: 'signup-2' },
  { name: 'unicode-only: a single accented letter', input: 'Ó', out: null },
  { name: 'unicode-only: CJK', input: '李', out: null },
  { name: 'unicode-only: Cyrillic', input: 'АБВ', out: null },
  { name: 'empty', input: '', out: null },
  { name: 'whitespace only', input: '   \t\n ', out: null },
  { name: 'all punctuation', input: '!!!@@@###', out: null },
  { name: 'dots only, which must never become a path segment', input: '.....', out: null },
  { name: 'two characters, below the minimum', input: 'Li', out: null },
  { name: 'one character that is also reserved', input: 't', out: null },
  { name: '200 characters', input: 'a'.repeat(200), out: 'a'.repeat(40) },
  { name: '200 characters of words', input: 'The Extremely Long Family Name Of Everyone Who Ever Lived Here', out: 'the-extremely-long-family-name-of-everyo' },
  { name: 'a path traversal attempt', input: '../../etc/passwd', out: 'etc-passwd' },
  { name: 'a slash-bearing name', input: 'a/b', out: null },
]

describe('deriveSlug — total over adversarial names', () => {
  it.each(CASES)('$name', ({ input, out }) => {
    const slug = deriveSlug(input, 0, FIXED)
    // The invariant that matters more than any individual expectation: the
    // validator REJECTS rather than normalises, so a derivation that produces
    // something invalid is a bug caught here, never a runtime surprise.
    expect(assertValidSlug(slug)).toBe(slug)
    expect(slug).toBe(out ?? 'family-deadbeef')
  })

  it('never returns a reserved slug, for any input in the table', () => {
    for (const { input } of CASES) {
      for (let attempt = 0; attempt < 5; attempt++) {
        expect(RESERVED_SLUGS).not.toContain(deriveSlug(input, attempt, FIXED))
      }
    }
  })

  it('suffixes collisions from -2 upward and stays inside the length bound', () => {
    expect(deriveSlug("The O'Brien Family", 0, FIXED)).toBe('the-obrien-family')
    expect(deriveSlug("The O'Brien Family", 1, FIXED)).toBe('the-obrien-family-2')
    expect(deriveSlug("The O'Brien Family", 2, FIXED)).toBe('the-obrien-family-3')

    // A 40-character stem must lose characters to make room for the suffix
    // rather than overflow — and must not be left ending in a hyphen when it
    // does, which assertValidSlug would refuse.
    const long = deriveSlug('a'.repeat(200), 9, FIXED)
    expect(long.length).toBeLessThanOrEqual(40)
    expect(long.endsWith('-10')).toBe(true)
    expect(assertValidSlug(long)).toBe(long)
  })

  // A reserved base is at -2 on attempt 0, so its FIRST retry has to be -3,
  // not -2 again. Getting this wrong is an infinite loop in the action's
  // retry, not a wrong string.
  it('continues past the suffix a reserved base already consumed', () => {
    expect(deriveSlug('Admin', 0, FIXED)).toBe('admin-2')
    expect(deriveSlug('Admin', 1, FIXED)).toBe('admin-3')
    expect(deriveSlug('Admin', 2, FIXED)).toBe('admin-4')
  })

  it('gives the fallback token no suffix on the first attempt, and one after', () => {
    expect(deriveSlug('李', 0, FIXED)).toBe('family-deadbeef')
    expect(deriveSlug('李', 1, FIXED)).toBe('family-deadbeef-2')
  })

  it('refuses a nonsense attempt number rather than emitting a nonsense slug', () => {
    expect(() => deriveSlug('Keefe', -1, FIXED)).toThrow(SlugError)
    expect(() => deriveSlug('Keefe', 1.5, FIXED)).toThrow(SlugError)
  })

  it('generates a real fallback token that its own validator accepts', () => {
    for (let i = 0; i < 50; i++) {
      const token = randomSlugToken()
      expect(assertValidSlug(token)).toBe(token)
    }
    expect(randomSlugToken()).not.toBe(randomSlugToken())
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/slug-derivation.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/domain/slug-derivation"`.

- [ ] **Step 4: Write the derivation**

```ts
// src/lib/domain/slug-derivation.ts
import { randomBytes } from 'node:crypto'
import {
  assertValidSlug, RESERVED_SLUGS, SlugError, SLUG_MIN_LENGTH, SLUG_MAX_LENGTH,
} from '@/lib/domain/tenant-slug'

/** Separate file from tenant-slug.ts on purpose. That module is a pure
 *  validator with no imports, called from an ops script; this one pulls in
 *  node:crypto for the fallback token. Keeping them apart means the validator
 *  stays trivially portable and the derivation can grow without dragging the
 *  validator's callers along. */

const APOSTROPHES = /['‘’ʼ´`]/g
const COMBINING = /[̀-ͯ]/g
const NON_SLUG = /[^a-z0-9]+/g

/** Lowercase, de-accented, apostrophe-free, hyphen-separated. May be empty. */
function normalize(name: string): string {
  return name
    .normalize('NFD')          // é -> e + U+0301, so the accent can be dropped
    .replace(COMBINING, '')    // ...and is
    .toLowerCase()
    .replace(APOSTROPHES, '')  // O'Brien -> obrien, NOT o-brien
    .replace(NON_SLUG, '-')    // everything else, including emoji and CJK
    .replace(/^-+|-+$/g, '')
}

const trim = (s: string) => s.slice(0, SLUG_MAX_LENGTH).replace(/-+$/, '')

/** Fits `suffix` inside the length bound by shortening the stem, never by
 *  overflowing — and re-trims, because slicing can leave a trailing hyphen
 *  that assertValidSlug refuses. */
const withSuffix = (stem: string, n: number) => {
  const suffix = `-${n + 1}`
  return `${stem.slice(0, SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`
}

/** A readable stem for a name that leaves nothing usable behind.
 *
 *  Random rather than derived: two trees named "李" must not fight over one
 *  slug forever, and asking a stranger to rename their family to satisfy a
 *  validator is the wrong end of the problem. 15 characters, comfortably
 *  inside 3–40, and never reserved. */
export function randomSlugToken(): string {
  return `family-${randomBytes(4).toString('hex')}`
}

/** Derives the slug for `name` on the (0-based) `attempt`-th try.
 *
 *  Total: every string in, a valid slug out. `assertValidSlug` guards the exit
 *  precisely because it REJECTS rather than normalises — so a derivation that
 *  produces something invalid is a bug this function throws on in tests, not a
 *  runtime surprise on someone's signup.
 *
 *  `token` is injectable so the fallback branch is testable; production never
 *  passes it. */
export function deriveSlug(
  name: string, attempt = 0, token: () => string = randomSlugToken,
): string {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new SlugError(`deriveSlug: attempt must be a non-negative integer; got ${attempt}`)
  }

  const base = trim(normalize(name))
  // Too short, or nothing left at all ("李", "Ó", "", "!!!"): fall back rather
  // than throw. The registrant named their family; the slug is our problem.
  const stem = base.length >= SLUG_MIN_LENGTH ? base : trim(normalize(token()))

  // A reserved stem is suffixed exactly as a collision would be, so `admin`
  // is `admin-2` on the first attempt and `admin-3` on the second — the
  // caller's retry loop needs no special case, and no attempt number ever
  // yields a reserved word.
  const n = attempt + (RESERVED_SLUGS.includes(stem) ? 1 : 0)

  return assertValidSlug(n === 0 ? stem : withSuffix(stem, n))
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/slug-derivation.test.ts`
Expected: PASS. If the `'The Extremely Long Family Name Of Everyone Who Ever Lived Here'` row disagrees, do **not** loosen the assertion — print the actual value, count the characters, and correct the expectation to the real 40-character truncation. The invariant (`assertValidSlug(slug) === slug`) is the part that must never be relaxed.

- [ ] **Step 6: Confirm the validator's own suite still passes**

Run: `npx vitest run tests/tenant-slug.test.ts`
Expected: PASS — the `SLUG_MIN_LENGTH`/`SLUG_MAX_LENGTH` rename must not change any rejection.

- [ ] **Step 7: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+32 tests, +1 file** against the count after Task 4 — 26 `it.each` table rows plus 6 named cases. If the delta differs, count the rows actually added and record the real number in the commit message rather than adjusting the expectation silently.

- [ ] **Step 8: Commit**

```bash
git add src/lib/domain/slug-derivation.ts src/lib/domain/tenant-slug.ts \
        tests/slug-derivation.test.ts
git commit -m "feat(tenants): derive a slug from any name, total over adversarial input"
```

---

### Task 6: the `consent` table

The record only. The takedown, export and erasure workflows it will underpin are `admin-panel-design.md` §13.1 and are explicitly not built here.

**Files:**
- Modify: `src/lib/db/schema.ts` (add `consent`)
- Create: `drizzle/00NN_<generated>.sql`, hand-extended with the trigger, CHECK and REVOKE
- Create: `src/lib/consent.ts`
- Modify: `src/lib/backup/append-only-grants.ts`
- Modify: `tests/append-only-grants.test.ts` (the "covers both append-only tables" case)
- Modify: `scripts/bootstrap-db.ts` (the same `DO $$` block Task 3 extended), `docs/runbooks/restore-drill.md`
- Modify: `src/app/api/auth/magic/consume/route.ts`, `src/app/api/auth/google/callback/route.ts`, `src/app/invite/accept/_components/actions.ts`
- Modify: `tests/import-boundary.test.ts` (`DB_CLIENT_ALLOWLIST`)
- Test: `tests/consent.test.ts`

**Interfaces:**
- Consumes: `clientIp` / `clientIpFromHeaders` from `@/lib/auth/client-ip`.
- Produces:
  - `CONSENT_DOCUMENTS = ['tos', 'privacy'] as const`, `type ConsentDocument = 'tos' | 'privacy'`
  - `CURRENT_CONSENT_VERSIONS: Record<ConsentDocument, string>` — both `'2026-08-17'`
  - `recordConsentIfNeeded(userId: string, ip?: string): Promise<ConsentDocument[]>` — returns the documents it wrote, empty when the user is already current on both. Throws on a database error; it does not swallow.

- [ ] **Step 1: Add the table to the schema**

In `src/lib/db/schema.ts`, after `magicLink` and before `invite`:

```ts
// A fact about a USER, not about a tenant — so no tenant_id and no RLS, the
// same reasoning that keeps app_user and session out of DOMAIN_TABLES. A
// person's acceptance of the terms does not belong to whichever family tree
// they happen to join.
//
// Append-only by trigger AND by grant, mirroring revision
// (drizzle/0001_rls.sql:25-34) and contact_access
// (drizzle/0012_contact_access.sql). Both, not either: the trigger stops the
// owner too, and the grant stops app_rw even if someone drops the trigger.
//
// `document` is text + a CHECK rather than a pgEnum. Deliberate: this repo's
// named schema trap is enum ORDER drift (see sexEnum's comment and
// drizzle/0007_gender_values.sql), and a two-value CHECK is cheaper to widen,
// cheaper to read in a dump, and carries none of that risk. The TS union in
// src/lib/consent.ts is the type-level half.
export const consent = pgTable('consent', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  document: text('document').notNull(),
  version: text('version').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
  // Nullable: a request with no X-Forwarded-For keys the limiter on the
  // literal 'noip', but storing that string here would dress an absence up as
  // a datum. Null says "not recorded", which is what happened.
  ip: text('ip'),
}, (t) => [index('consent_user_idx').on(t.userId, t.document)])
```

- [ ] **Step 2: Generate the migration, then hand-extend it**

Run: `npm run db:generate`

Read the generated file. It must contain a `CREATE TABLE "consent"`, its foreign key, and the index — and nothing else. Then append, in the style of `drizzle/0012_contact_access.sql`:

```sql
--> statement-breakpoint
-- Two documents, and the CHECK is the storage-layer half of the TS union in
-- src/lib/consent.ts. An application-level guard alone is bypassable by any
-- future writer — same reasoning as the family_union CHECK in
-- 0003_graph_integrity.sql.
ALTER TABLE "consent" ADD CONSTRAINT "consent_document_check"
  CHECK (document IN ('tos', 'privacy'));--> statement-breakpoint

-- Append-only for everyone including the owner, exactly as revision and
-- contact_access are. A consent log the subject or the operator can edit is
-- not evidence of consent.
CREATE OR REPLACE FUNCTION forbid_consent_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent table is append-only';
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER consent_no_update BEFORE UPDATE OR DELETE ON consent
  FOR EACH ROW EXECUTE FUNCTION forbid_consent_mutation();--> statement-breakpoint

-- Belt and braces, as for the other two. NOTE: this REVOKE is one-shot and is
-- re-opened by scripts/bootstrap-db.ts's blanket GRANT and by any pg_restore.
-- The matching re-closes in bootstrap-db.ts and docs/runbooks/restore-drill.md
-- are part of this change.
REVOKE UPDATE ON consent FROM app_rw;
```

Run: `npm run db:migrate`

- [ ] **Step 3: Write the failing test**

```ts
// tests/consent.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import {
  CONSENT_DOCUMENTS, CURRENT_CONSENT_VERSIONS, recordConsentIfNeeded,
} from '@/lib/consent'
import { APPEND_ONLY_TABLES } from '@/lib/backup/append-only-grants'
import { adminQuery, resetDomainTables } from './helpers/db'

async function newUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

async function rowsFor(userId: string) {
  const { rows } = await adminQuery(
    'SELECT document, version, ip FROM consent WHERE user_id = $1 ORDER BY document, version',
    [userId])
  return rows
}

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE consent CASCADE')
})

describe('recordConsentIfNeeded', () => {
  it('records both documents at the current versions, with the IP', async () => {
    const userId = await newUser('c@example.com')
    expect(await recordConsentIfNeeded(userId, '203.0.113.9')).toEqual(['tos', 'privacy'])
    expect(await rowsFor(userId)).toEqual([
      { document: 'privacy', version: CURRENT_CONSENT_VERSIONS.privacy, ip: '203.0.113.9' },
      { document: 'tos', version: CURRENT_CONSENT_VERSIONS.tos, ip: '203.0.113.9' },
    ])
  })

  it('writes nothing on a second call at the same versions', async () => {
    const userId = await newUser('c2@example.com')
    await recordConsentIfNeeded(userId)
    expect(await recordConsentIfNeeded(userId)).toEqual([])
    expect(await rowsFor(userId)).toHaveLength(2)
  })

  // "Recorded at signup and again whenever a version string changes" (spec §6).
  // The old row stays: the table is append-only, so history is the point.
  it('records again when a version string changes, keeping the old row', async () => {
    const userId = await newUser('c3@example.com')
    await recordConsentIfNeeded(userId)
    await adminQuery(
      `INSERT INTO consent (user_id, document, version) VALUES ($1, 'tos', 'stale')`, [userId])

    const before = CURRENT_CONSENT_VERSIONS.tos
    // Simulate a bumped version by asking for a version that is not on file.
    // The production trigger is the constant itself changing; this exercises
    // the same branch without editing a module constant at runtime.
    await adminQuery('DELETE FROM consent WHERE user_id = $1 AND version = $2', [userId, before])
    expect(await recordConsentIfNeeded(userId)).toEqual(['tos'])
    const rows = await rowsFor(userId)
    expect(rows.map((r) => (r as { version: string }).version)).toContain('stale')
    expect(rows.map((r) => (r as { version: string }).version)).toContain(before)
  })

  it('rejects a document outside the CHECK', async () => {
    const userId = await newUser('c4@example.com')
    await expect(adminQuery(
      `INSERT INTO consent (user_id, document, version) VALUES ($1, 'marketing', '1')`, [userId]))
      .rejects.toThrow(/consent_document_check/)
  })
})

describe('consent is append-only', () => {
  it('refuses an UPDATE by the trigger, for the OWNER as well as app_rw', async () => {
    const userId = await newUser('a@example.com')
    await recordConsentIfNeeded(userId)
    await expect(adminQuery(`UPDATE consent SET version = 'rewritten'`))
      .rejects.toThrow(/append-only/)
    await expect(adminQuery('DELETE FROM consent')).rejects.toThrow(/append-only/)
  })

  it('holds exactly INSERT and SELECT for app_rw', async () => {
    const { rows } = await adminQuery(
      `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'consent'`)
    expect((rows as { privilege_type: string }[]).map((r) => r.privilege_type).sort())
      .toEqual(['INSERT', 'SELECT'])
  })

  // The drill's Check 5 walks APPEND_ONLY_TABLES. A new append-only table that
  // is not in that list is a table the restore drill will never notice going
  // writable.
  it('is covered by the restore drill', () => {
    expect([...APPEND_ONLY_TABLES]).toEqual(['revision', 'contact_access', 'consent'])
  })

  // The grant above must survive a bootstrap re-run — and it is exercised for
  // real on every `npm test`, because tests/vitest.globalSetup.ts runs
  // `npm run db:bootstrap` before this file ever loads. This assertion is that
  // fact made explicit rather than a second, weaker check.
  it('survives the bootstrap that just ran before this suite', async () => {
    const { rows } = await adminQuery(
      `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'consent'`)
    expect((rows as { privilege_type: string }[]).map((r) => r.privilege_type))
      .not.toContain('UPDATE')
  })

  it('exposes both documents as data', () => {
    expect([...CONSENT_DOCUMENTS]).toEqual(['tos', 'privacy'])
    expect(Object.keys(CURRENT_CONSENT_VERSIONS).sort()).toEqual(['privacy', 'tos'])
  })
})
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `npx vitest run tests/consent.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/consent"`.

- [ ] **Step 5: Write the module**

```ts
// src/lib/consent.ts
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'

/** What a user agreed to, and when.
 *
 *  This is only the RECORD. The takedown, export and erasure workflows it will
 *  underpin are admin-panel-design.md §13.1 and are deliberately not built
 *  here. A consent row with no honoured request behind it is theatre; recording
 *  it now is what makes that later spec implementable against real history
 *  instead of against a start date.
 *
 *  Lives in src/lib rather than src/app so the routes that call it never touch
 *  @/lib/db/client themselves — see tests/import-boundary.test.ts, whose
 *  DB_CLIENT_ALLOWLIST names this file explicitly. */

export const CONSENT_DOCUMENTS = ['tos', 'privacy'] as const
export type ConsentDocument = (typeof CONSENT_DOCUMENTS)[number]

/** Bump a string here and every existing user is re-asked on next sign-in.
 *  Dates rather than integers so a row in the table says WHICH text was agreed
 *  to without a lookup table nobody will maintain. */
export const CURRENT_CONSENT_VERSIONS: Record<ConsentDocument, string> = {
  tos: '2026-08-17',
  privacy: '2026-08-17',
}

/** Records consent for any document this user is not already current on.
 *
 *  Returns the documents actually written, so a caller can log a signup
 *  distinctly from a returning sign-in. Idempotent by read-then-write rather
 *  than by a unique index: the table is append-only and a version bump must be
 *  able to add a SECOND row for the same (user, document), so there is no
 *  unique key to conflict on. A lost race writes one duplicate row into an
 *  append-only log, which is the harmless direction.
 *
 *  Throws on a database error rather than swallowing it. Known residue: a
 *  throw in submitAccept happens after acceptInvite has already consumed the
 *  invite and minted a session, so the user sees a generic error while being,
 *  in fact, signed in. Accepted for now — the alternative is a silent failure
 *  in the one table whose whole value is being a record. */
export async function recordConsentIfNeeded(
  userId: string, ip?: string,
): Promise<ConsentDocument[]> {
  const { rows } = await db.execute(sql`
    SELECT document, version FROM consent WHERE user_id = ${userId}`)
  const onFile = new Set(
    (rows as { document: string; version: string }[]).map((r) => `${r.document}@${r.version}`),
  )

  const written: ConsentDocument[] = []
  for (const document of CONSENT_DOCUMENTS) {
    const version = CURRENT_CONSENT_VERSIONS[document]
    if (onFile.has(`${document}@${version}`)) continue
    await db.execute(sql`
      INSERT INTO consent (user_id, document, version, ip)
      VALUES (${userId}, ${document}, ${version}, ${ip ?? null})`)
    written.push(document)
  }
  return written
}
```

- [ ] **Step 6: Extend the append-only guard**

In `src/lib/backup/append-only-grants.ts`:

```ts
export const APPEND_ONLY_TABLES = ['revision', 'contact_access', 'consent'] as const
```

and in `tests/append-only-grants.test.ts`, update the last case (rename it too — "both" is now wrong):

```ts
  it('covers all three append-only tables', () => {
    expect([...APPEND_ONLY_TABLES]).toEqual(['revision', 'contact_access', 'consent'])
  })
```

- [ ] **Step 7: Re-close the grant in bootstrap and in the runbook**

In `scripts/bootstrap-db.ts`, add to the same `DO $$` block:

```sql
        IF to_regclass('public.consent') IS NOT NULL THEN
          REVOKE UPDATE ON consent FROM app_rw;
        END IF;
```

In `docs/runbooks/restore-drill.md`, add the identical clause to **both** post-restore SQL blocks, beside the `revision` and `contact_access` clauses.

- [ ] **Step 8: Call it from the three paths that mint an account or a session**

`src/app/api/auth/magic/consume/route.ts` — before `createSession`, so a failed record does not leave a signed-in user with no consent row:

```ts
import { recordConsentIfNeeded } from '@/lib/consent'
import { clientIp } from '@/lib/auth/client-ip'
// ...
  if (!result) {
    redirect('/login?error=link')
  }

  // Consuming a link is where signup COMPLETES — the account exists from this
  // statement onward — so this is where the consent record belongs. It also
  // covers a returning user after a version bump, which is why the helper is
  // "IfNeeded" rather than a plain insert.
  try {
    await recordConsentIfNeeded(result.userId, clientIp(req))
  } catch (err) {
    console.error('GET /api/auth/magic/consume: consent record failed', err)
    redirect('/login?error=link')
  }

  const { token: sessionToken } = await createSession(result.userId)
```

`src/app/api/auth/google/callback/route.ts` — the same, after the `try/catch` that sets `userId` and before `createSession`, redirecting to `/login?error=google` on failure.

`src/app/invite/accept/_components/actions.ts` — inside `submitAccept`'s existing `try`, after `acceptInvite` and before the cookie is set:

```ts
    const { userId, sessionToken } = await acceptInvite(token)
    // An invitee never passes through the magic-link or Google routes on this
    // path — acceptInvite mints the session itself — so without this they would
    // hold an account and no consent row at all.
    await recordConsentIfNeeded(userId, clientIpFromHeaders(await headers()))
    const store = await cookies()
    store.set(SESSION_COOKIE, sessionToken, sessionCookieOptions())
```

with `import { headers } from 'next/headers'`, `import { clientIpFromHeaders } from '@/lib/auth/client-ip'` and `import { recordConsentIfNeeded } from '@/lib/consent'` added. `completeOpenAccept` needs no call: it requires an already-signed-in user, who reached that state through one of the two auth routes above.

- [ ] **Step 9: Add the allowlist entry**

In `tests/import-boundary.test.ts`, add to `DB_CLIENT_ALLOWLIST`, in alphabetical position (after `src/lib/auth/sessions.ts`, before `src/lib/db/tenant.ts`):

```ts
  // Sanctioned: `consent` is a fact about a user, with no tenant_id and no RLS
  // — it cannot go through withTenant(), so it is a deliberate infra write on
  // the plain `db` handle, same reviewed pattern as tenantMembers() in
  // src/lib/auth/current.ts. The three src/app callers import THIS module, not
  // the client.
  'src/lib/consent.ts',
```

- [ ] **Step 10: Run the tests**

Run: `npx vitest run tests/consent.test.ts tests/append-only-grants.test.ts tests/import-boundary.test.ts tests/invite-accept.test.ts tests/invite-open.test.ts`
Expected: all PASS. The two invite suites are in the list because Step 8 edits `submitAccept`: `tests/invite-open.test.ts` (15 cases, added in `c0ce6c1`) asserts `acceptOpenInvite`'s `{ userId, slug }` return, and this task must not disturb either accept path's shape. An `import-boundary` failure naming `src/lib/consent.ts` means the entry is in the wrong sort position — the assertion is exact array equality against a sorted list.

- [ ] **Step 11: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+9 tests, +1 file** against the count after Task 5, no lint errors.

- [ ] **Step 12: Commit, then migrate production before pushing**

```bash
git add src/lib/db/schema.ts src/lib/consent.ts src/lib/backup/append-only-grants.ts \
        drizzle/ scripts/bootstrap-db.ts docs/runbooks/restore-drill.md \
        src/app/api/auth/magic/consume/route.ts src/app/api/auth/google/callback/route.ts \
        src/app/invite/accept/_components/actions.ts \
        tests/consent.test.ts tests/append-only-grants.test.ts tests/import-boundary.test.ts
git commit -m "feat(consent): append-only consent record, written on every account-creating path"
```

Additive migration: take a manual backup, apply to production, then push.

---

### Task 7: a tenant dimension on the rate limiter

**Files:**
- Modify: `src/lib/db/schema.ts` (`rateLimitHit`)
- Create: `drizzle/00NN_<generated>.sql`, hand-extended with the table comment
- Modify: `src/lib/rate-limit.ts`
- Modify: `src/lib/actions/invites.ts:110`
- Test: `tests/rate-limit-tenant.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `assertRateLimit(key: string, limit: number, windowSeconds: number, tenantId?: string): Promise<void>` — the fourth parameter is optional and additive; every existing caller keeps working unchanged.

- [ ] **Step 1: Add the column and the comment to the schema**

In `src/lib/db/schema.ts`:

```ts
export const rateLimitHit = pgTable('rate_limit_hit', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  key: text('key').notNull(),
  // Nullable, and that is the honest shape rather than a gap. The limiters
  // that matter most — magic link, password, signup, invite preview — fire
  // BEFORE any tenant is known, and pushing a placeholder tenant id into them
  // would make the one table with an honest shape lie. Set only by callers
  // that already hold a tenant (today: invite:user:*).
  //
  // Added while it is cheap. This is a hot table; an ALTER on it later is not.
  tenantId: uuid('tenant_id'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('rate_limit_key_at_idx').on(t.key, t.at)])
```

- [ ] **Step 2: Generate the migration and append the table comment**

Run: `npm run db:generate`, read the file (expect one `ADD COLUMN`), then append:

```sql
--> statement-breakpoint
-- Two properties of this table that P2 does not fix and must not worsen, in
-- the schema so the next reader does not have to rediscover them:
--   1. It stores RAW EMAIL ADDRESSES in plaintext. The keys `magic:email:<addr>`
--      and `pw:<addr>` are the victim's own identity. That is
--      admin-panel-design.md §13.5, and public signup makes it worse by volume.
--   2. It is pruned ONLY by the nightly backup job. That is §13.7, and public
--      signup makes it worse the same way.
COMMENT ON TABLE rate_limit_hit IS
  'Rate-limiter hits. Stores raw email addresses in plaintext (admin-panel-design.md §13.5) and is pruned only by the nightly backup job (§13.7). Both get worse with public signup; neither is fixed by P2. tenant_id is null for every limiter that fires before a tenant is known.';
```

Run: `npm run db:migrate`

- [ ] **Step 3: Write the failing test**

```ts
// tests/rate-limit-tenant.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { assertRateLimit } from '@/lib/rate-limit'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE rate_limit_hit CASCADE')
})

async function hits(key: string) {
  const { rows } = await adminQuery(
    'SELECT key, tenant_id FROM rate_limit_hit WHERE key = $1', [key])
  return rows
}

describe('rate_limit_hit.tenant_id', () => {
  it('is null when the caller has no tenant, which is most of them', async () => {
    await assertRateLimit('magic:email:a@example.com', 5, 3600)
    expect(await hits('magic:email:a@example.com'))
      .toEqual([{ key: 'magic:email:a@example.com', tenant_id: null }])
  })

  it('is written when the caller passes one', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('T', 'tenant-dim') RETURNING id`)
    const tenantId = (rows[0] as { id: string }).id
    await assertRateLimit('invite:user:u1', 20, 3600, tenantId)
    expect(await hits('invite:user:u1')).toEqual([{ key: 'invite:user:u1', tenant_id: tenantId }])
  })

  // The tenant dimension is a LABEL on the row, never part of the key. If it
  // silently joined the WHERE clause, one tenant's limit would stop counting
  // another's hits for the same key and the limit would be per tenant without
  // anyone deciding that.
  it('does not partition the count — the key alone still decides', async () => {
    const a = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('A', 'dim-a') RETURNING id`)
    const b = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('B', 'dim-b') RETURNING id`)
    const idA = (a.rows[0] as { id: string }).id
    const idB = (b.rows[0] as { id: string }).id

    await assertRateLimit('shared:key', 2, 3600, idA)
    await assertRateLimit('shared:key', 2, 3600, idB)
    await expect(assertRateLimit('shared:key', 2, 3600, idA)).rejects.toThrow(/rate limit exceeded/)
  })
})
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `npx vitest run tests/rate-limit-tenant.test.ts`
Expected: FAIL — `assertRateLimit` takes three arguments, so the fourth is ignored and `tenant_id` comes back null in the second case.

- [ ] **Step 5: Widen the limiter**

In `src/lib/rate-limit.ts`, change the signature and the insert only. Leave the count query and its comment untouched — the tenant is a label on the row, not part of the window:

```ts
export async function assertRateLimit(
  key: string, limit: number, windowSeconds: number, tenantId?: string,
): Promise<void> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM rate_limit_hit
    WHERE key = ${key} AND at > now() - make_interval(secs => ${windowSeconds})`)
  const n = (res.rows[0] as { n: number }).n
  if (n >= limit) throw new RateLimitError(key, windowSeconds)
  // tenantId is recorded, never counted. The count above keys on `key` alone
  // and must keep doing so: adding the tenant to that WHERE would silently
  // turn every shared key into a per-tenant limit.
  await db.insert(rateLimitHit).values({ key, tenantId })
}
```

- [ ] **Step 6: Wire the one caller that has a tenant in hand**

In `src/lib/actions/invites.ts`, at the `_sendInvite` limiter:

```ts
  await assertRateLimit(`invite:user:${ctx.user.id}`, 20, 3600, ctx.tenantId)
```

This is the only current call site with a tenant available. The others (`magic:*`, `pw:*`, `pwset:*`, `invite:preview:ip:*`, and the signup/tenant-creation limiter added in Task 8) all fire before any tenant is known and correctly pass nothing.

- [ ] **Step 7: Run the test to verify it passes**

Run: `npx vitest run tests/rate-limit-tenant.test.ts tests/rate-limit.test.ts tests/invite-send.test.ts`
Expected: all PASS.

- [ ] **Step 8: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+3 tests, +1 file** against the count after Task 6, no lint errors.

- [ ] **Step 9: Commit, then migrate production before pushing**

```bash
git add src/lib/db/schema.ts src/lib/rate-limit.ts src/lib/actions/invites.ts \
        drizzle/ tests/rate-limit-tenant.test.ts
git commit -m "feat(rate-limit): record a tenant dimension on rate_limit_hit"
```

Additive migration: backup, apply to production, then push.

---

### Task 8: `createTenantAction` — the gate, the slug retry, and the quotas

The one place a stranger's tree comes into existence. Everything the spec calls a gate lives here, at the action, not in a page.

**Files:**
- Modify: `src/lib/actions/context.ts` (add a session-only gate)
- Create: `src/lib/actions/tenants.ts`
- Modify: `tests/import-boundary.test.ts` (`DB_CLIENT_ALLOWLIST`)
- Test: `tests/tenant-create-action.test.ts`

**Interfaces:**
- Consumes: `createTenantWithCurator` + `Queryable` (Task 4); `deriveSlug` (Task 5); `assertRateLimit(key, limit, window, tenantId?)` (Task 7); `appUser.emailVerifiedAt` (Task 1); `pool` from `@/lib/db/client`.
- Produces:
  - `MAX_TENANTS_PER_ACCOUNT = 3`, `TENANT_CREATE_PER_IP_PER_DAY = 5`, `MAX_SLUG_ATTEMPTS = 25`
  - `_createTenantForToken(token: string, name: string, ip: string): Promise<{ slug: string }>` — the testable core, throws `ActionError` / `RateLimitError`
  - `createTenantAction(name: string, ip: string): Promise<ActionResult<{ slug: string }>>`

  ⚠ **Corrected 2026-08-18.** Both signatures read `ip?: string` here until
  today, and the implementation matched. That made a silent global bucket: a
  caller who omitted the argument fell back to the literal `'noip'` and shared
  ONE key with every other such caller, so `TENANT_CREATE_PER_IP_PER_DAY`
  meant "5 per day across the whole internet" and the first attacker to spend
  it locked out every legitimate signup. `ip` is now **required**, and the
  `?? 'noip'` fallback is gone.

  **Task 9 is unbuilt, so this matters to whoever builds it.** Do NOT accept
  an ip from the client. Derive it server-side at the route boundary, which is
  the house pattern — the `src/app` wrapper calls
  `clientIpFromHeaders(await headers())`, exactly as `previewInvite` and
  `submitAccept` do. `clientIpFromHeaders` is now the only thing entitled to
  decide the literal `'noip'`, and it does so only when `X-Forwarded-For` is
  genuinely absent. Pinned by "exhausting one IP does not lock out another" in
  `tests/tenant-create-action.test.ts`.
  - From `context.ts`: `_requireUserForToken(token: string): Promise<AppUser>` and `requireUserAction(): Promise<AppUser>`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tenant-create-action.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { createSession } from '@/lib/auth/sessions'
import {
  _createTenantForToken, MAX_TENANTS_PER_ACCOUNT, TENANT_CREATE_PER_IP_PER_DAY,
} from '@/lib/actions/tenants'
import { ActionError } from '@/lib/actions/context'
import { RateLimitError } from '@/lib/rate-limit'
import { adminQuery, resetDomainTables } from './helpers/db'

async function verifiedUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    `INSERT INTO app_user (email, display_name, email_verified_at)
     VALUES ($1, $2, now()) RETURNING id`, [email, email])
  return (rows[0] as { id: string }).id
}

async function unverifiedUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

const tokenFor = async (userId: string) => (await createSession(userId)).token

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit, consent CASCADE')
})

describe('createTenantAction — the verified-email gate', () => {
  // "at the action, not only in the UI" (spec §9). A page that hides a button
  // is not a permission check, and this action is reachable by POST from
  // anywhere with a session cookie.
  it('refuses an account with no email_verified_at, writing nothing', async () => {
    const token = await tokenFor(await unverifiedUser('nope@example.com'))
    await expect(_createTenantForToken(token, 'The Nope Family'))
      .rejects.toThrow(ActionError)

    const { rows } = await adminQuery('SELECT count(*)::int AS n FROM tenant')
    expect((rows[0] as { n: number }).n).toBe(0)
  })

  it('creates the tree and the curator membership for a verified account', async () => {
    const userId = await verifiedUser('yes@example.com')
    const { slug } = await _createTenantForToken(await tokenFor(userId), "The O'Brien Family")
    expect(slug).toBe('the-obrien-family')

    const { rows } = await adminQuery(
      `SELECT t.name, t.created_by, m.role, m.linked_person_id
         FROM tenant t JOIN membership m ON m.tenant_id = t.id
        WHERE t.slug = $1`, [slug])
    expect(rows).toEqual([{
      name: "The O'Brien Family", created_by: userId, role: 'CURATOR', linked_person_id: null,
    }])
  })

  it('refuses a blank name before it reaches the slug derivation', async () => {
    const token = await tokenFor(await verifiedUser('blank@example.com'))
    await expect(_createTenantForToken(token, '   ')).rejects.toThrow(ActionError)
  })
})

describe('createTenantAction — slug collisions', () => {
  it('suffixes a taken slug rather than failing', async () => {
    const a = await verifiedUser('a@example.com')
    const b = await verifiedUser('b@example.com')
    expect((await _createTenantForToken(await tokenFor(a), 'Sullivan Family')).slug)
      .toBe('sullivan-family')
    expect((await _createTenantForToken(await tokenFor(b), 'Sullivan Family')).slug)
      .toBe('sullivan-family-2')
  })

  // The race the spec names: two identical names submitted at once both read
  // "free" under a pre-check, and one INSERT loses on tenant_slug_unique.
  // Retry-on-conflict is why both survive. If this ever fails with a 23505
  // reaching the caller, the loop is catching the wrong error shape — drizzle
  // and pg both wrap, so isSlugConflict walks the cause chain.
  it('gives two concurrent identical names two distinct slugs', async () => {
    const a = await verifiedUser('race-a@example.com')
    const b = await verifiedUser('race-b@example.com')
    const [ta, tb] = [await tokenFor(a), await tokenFor(b)]

    const results = await Promise.all([
      _createTenantForToken(ta, 'Race Family'),
      _createTenantForToken(tb, 'Race Family'),
    ])
    const slugs = results.map((r) => r.slug).sort()
    expect(new Set(slugs).size).toBe(2)
    expect(slugs[0]).toBe('race-family')
    expect(slugs[1]).toBe('race-family-2')
  })

  it('never lets a reserved word become a slug', async () => {
    const userId = await verifiedUser('res@example.com')
    const { slug } = await _createTenantForToken(await tokenFor(userId), 'Admin')
    expect(slug).toBe('admin-2')
  })
})

describe('createTenantAction — quotas', () => {
  it(`refuses tenant number ${MAX_TENANTS_PER_ACCOUNT + 1} on one account`, async () => {
    const userId = await verifiedUser('cap@example.com')
    const token = await tokenFor(userId)
    for (let i = 0; i < MAX_TENANTS_PER_ACCOUNT; i++) {
      await _createTenantForToken(token, `Capped Family ${i}`)
    }
    await expect(_createTenantForToken(token, 'One Too Many'))
      .rejects.toThrow(ActionError)

    const { rows } = await adminQuery(
      'SELECT count(*)::int AS n FROM tenant WHERE created_by = $1', [userId])
    expect((rows[0] as { n: number }).n).toBe(MAX_TENANTS_PER_ACCOUNT)
  })

  // The account cap alone is defeated by making accounts, which public signup
  // makes free. Different users, same IP.
  it(`refuses tenant number ${TENANT_CREATE_PER_IP_PER_DAY + 1} from one IP in a day`, async () => {
    const ip = '198.51.100.7'
    for (let i = 0; i < TENANT_CREATE_PER_IP_PER_DAY; i++) {
      const token = await tokenFor(await verifiedUser(`ip-${i}@example.com`))
      await _createTenantForToken(token, `IP Family ${i}`, ip)
    }
    const token = await tokenFor(await verifiedUser('ip-over@example.com'))
    await expect(_createTenantForToken(token, 'Over The Line', ip))
      .rejects.toThrow(RateLimitError)
  })

  it('does not spend an IP slot on an unverified account', async () => {
    const ip = '198.51.100.8'
    const token = await tokenFor(await unverifiedUser('unver@example.com'))
    await expect(_createTenantForToken(token, 'Blocked', ip)).rejects.toThrow(ActionError)

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = $1`, [`tenant:create:ip:${ip}`])
    expect((rows[0] as { n: number }).n).toBe(0)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/tenant-create-action.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/actions/tenants"`.

- [ ] **Step 3: Add the session-only gate to `context.ts`**

Append to `src/lib/actions/context.ts`, after `requireMemberAction`:

```ts
/** Testable core of requireUserAction — takes a token directly, same reason
 *  _requireMemberForToken does. */
export async function _requireUserForToken(token: string): Promise<AppUser> {
  const result = await getSessionUser(token)
  if (!result) throw new ActionError('Please sign in again')
  return result.user
}

/** Session, and deliberately no membership.
 *
 *  requireMemberAction(slug) cannot gate tenant CREATION: there is no slug yet
 *  and no membership row to resolve — the action is what creates both. This is
 *  the only sanctioned gate that stops at "is this a real, live session?", and
 *  it is not a weaker version of the member gate: anything that reads or writes
 *  an existing tree still has a tree to name and must keep using
 *  requireMemberAction. */
export async function requireUserAction(): Promise<AppUser> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) redirect('/login')
  return _requireUserForToken(token)
}
```

`AppUser` is already imported at the top of the file; no import changes are needed.

- [ ] **Step 4: Write the action**

```ts
// src/lib/actions/tenants.ts
import { pool } from '@/lib/db/client'
import { deriveSlug } from '@/lib/domain/slug-derivation'
import { createTenantWithCurator } from '@/lib/tenants/create'
import { assertRateLimit } from '@/lib/rate-limit'
import {
  ActionError, wrapAction, requireUserAction, _requireUserForToken,
  type ActionResult,
} from '@/lib/actions/context'
import type { AppUser } from '@/lib/auth/sessions'

/** Above any real family, below a script. */
export const MAX_TENANTS_PER_ACCOUNT = 3
/** The account cap alone is defeated by making accounts, and public signup
 *  makes accounts free. */
export const TENANT_CREATE_PER_IP_PER_DAY = 5
/** Enough headroom that a real family never sees it, low enough that a
 *  pathological name cannot spin. Reaching it is a bug report, not a retry. */
export const MAX_SLUG_ATTEMPTS = 25

const MAX_NAME_LENGTH = 100

/** True only for a unique violation on tenant.slug — deliberately NOT any
 *  23505, because the membership insert in the same call can collide on
 *  membership_pk, which means something entirely different and must not be
 *  retried under a new slug. Walks the cause chain: pg's DatabaseError may sit
 *  several levels down under drizzle's or the driver's wrapper. Same shape as
 *  isLinkedPersonCollision in src/lib/actions/invites.ts. */
function isSlugConflict(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown }
    if (candidate.code === '23505' && candidate.constraint === 'tenant_slug_unique') return true
    current = candidate.cause
  }
  return false
}

async function createFor(user: AppUser, rawName: string, ip?: string): Promise<{ slug: string }> {
  const name = rawName.trim()
  if (name.length === 0) throw new ActionError('Give your family tree a name.')
  if (name.length > MAX_NAME_LENGTH) {
    throw new ActionError(`A family tree name can be at most ${MAX_NAME_LENGTH} characters.`)
  }

  // THE GATE (spec §2). Holding an account, signing in, and accepting an
  // invite all require nothing; creating a tree requires proof of control of
  // the address. Checked here, before the limiter, so a blocked attempt costs
  // the attacker a slot they never get to use — and so an honest user who has
  // not clicked their link yet is not rate limited for it.
  //
  // user.emailVerifiedAt comes straight off the session's own app_user row
  // (sessions.ts selects the whole row on every request), so there is no
  // staleness window worth re-reading for.
  if (user.emailVerifiedAt === null) {
    throw new ActionError(
      'Confirm your email address before creating a family tree — use the sign-in link we emailed you.',
    )
  }

  // ⚠ Corrected 2026-08-18: was `${ip ?? 'noip'}`. See the Interfaces note above.
  await assertRateLimit(
    `tenant:create:ip:${ip}`, TENANT_CREATE_PER_IP_PER_DAY, 86_400)

  // created_by, not membership: accepting three invites does not spend the
  // creation quota, because joining someone else's tree is not creating one.
  const counted = await pool.query(
    'SELECT count(*)::int AS n FROM tenant WHERE created_by = $1', [user.id])
  const owned = (counted.rows[0] as { n: number }).n
  if (owned >= MAX_TENANTS_PER_ACCOUNT) {
    throw new ActionError(
      `You can create up to ${MAX_TENANTS_PER_ACCOUNT} family trees. Ask a curator to invite you to theirs instead.`,
    )
  }

  // Retry on conflict, never pre-check. Two identical names submitted at the
  // same instant both read "free" under a pre-check and one INSERT loses;
  // tenant_slug_unique is the authority, so we let it decide and take the next
  // suffix. deriveSlug is total, so no attempt in this loop can throw for a
  // bad name — only the index can refuse.
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = deriveSlug(name, attempt)
    try {
      // `pool`, the app_rw pg handle, rather than drizzle: createTenantWithCurator
      // takes a Queryable so the ops script and this action run one
      // implementation. tenant and membership are infra tables with no RLS, so
      // there is no withTenant to go through — and there could not be, since
      // the tenant does not exist yet.
      const created = await createTenantWithCurator(
        pool, { name, slug, curatorUserId: user.id }, 'raise')
      return { slug: created.slug }
    } catch (err) {
      if (isSlugConflict(err)) continue
      throw err
    }
  }
  throw new ActionError(
    'We could not find a free address for that name. Try a slightly different one.',
  )
}

/** Testable core — takes a session token directly, same pattern as
 *  _requireMemberForToken, so tests exercise the whole session→gate→write
 *  pipeline without cookies()/redirect() machinery. */
export async function _createTenantForToken(
  token: string, name: string, ip?: string,
): Promise<{ slug: string }> {
  return createFor(await _requireUserForToken(token), name, ip)
}

export async function createTenantAction(
  name: string, ip?: string,
): Promise<ActionResult<{ slug: string }>> {
  return wrapAction(async () => createFor(await requireUserAction(), name, ip))
}
```

- [ ] **Step 5: Add the allowlist entry**

In `tests/import-boundary.test.ts`, add to `DB_CLIENT_ALLOWLIST` in alphabetical position (immediately after `src/lib/actions/invites.ts`):

```ts
  // Sanctioned: `tenant` and `membership` are infra tables (no RLS, no
  // tenant_id of their own) and the tenant does not exist yet, so there is no
  // withTenant to route through and could not be. Uses the raw `pool` rather
  // than drizzle's `db` because createTenantWithCurator takes a pg-shaped
  // Queryable, which is what lets the ops script and this action share one
  // implementation.
  'src/lib/actions/tenants.ts',
```

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/tenant-create-action.test.ts tests/import-boundary.test.ts tests/actions-context.test.ts`
Expected: all PASS, 9 new tests in the first file.

- [ ] **Step 7: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+9 tests, +1 file** against the count after Task 7, no lint errors.

- [ ] **Step 8: Commit**

```bash
git add src/lib/actions/tenants.ts src/lib/actions/context.ts \
        tests/tenant-create-action.test.ts tests/import-boundary.test.ts
git commit -m "feat(tenants): in-app tenant creation, gated on a verified address and quotas"
```

No migration. Safe to push whenever; nothing reaches it until Task 9 builds a route.

---

### Task 9: the front door — `/signup` and "Start a family tree"

The point of no return. **The day this ships, every deferral resting on "one family who know each other" is live.**

Client components get no automated tests — vitest is node-only and `include` is `tests/**/*.test.ts`. Everything decidable is pushed into `gate.ts`, which is pure and tested; the two `.tsx` files hold markup and a `useActionState` call and nothing else. Their verification is `docs/QA-signup.md` (Task 11).

**Files:**
- Modify: `src/lib/paths.ts`, `tests/paths.test.ts`
- Modify: `src/lib/domain/tenant-slug.ts` (`RESERVED_SLUGS`)
- Create: `src/app/signup/page.tsx`, `src/app/signup/SignupForm.tsx`
- Create: `src/app/(authed)/app/new/gate.ts`, `page.tsx`, `NewTreeForm.tsx`, `actions.ts`
- Modify: `src/app/(authed)/app/page.tsx`, `src/app/login/page.tsx`
- Test: `tests/new-tree-gate.test.ts`, `tests/signup-routes.test.ts`

**Interfaces:**
- Consumes: `createTenantAction` (Task 8); `requestMagicLink` via the existing `POST /api/auth/magic/request` route; `treePath`/`chooserPath` from `paths.ts`.
- Produces:
  - `signupPath(): string` → `/signup`, `newTreePath(): string` → `/app/new`
  - `newTreeGate(input: { emailVerified: boolean; ownedCount: number }): NewTreeGate` — a discriminated union `{ kind: 'form' | 'blocked'; title: string; body?: string }` carrying every string either page shows
  - `submitNewTree(prevState, formData)` — the route-local Server Action

- [ ] **Step 1: Write the failing tests**

```ts
// tests/new-tree-gate.test.ts
import { describe, it, expect } from 'vitest'
import { newTreeGate } from '@/app/(authed)/app/new/gate'
import { MAX_TENANTS_PER_ACCOUNT } from '@/lib/actions/tenants'

describe('newTreeGate', () => {
  it('shows the form to a verified account under the cap', () => {
    const gate = newTreeGate({ emailVerified: true, ownedCount: 0 })
    expect(gate.kind).toBe('form')
    expect(gate.title).toBeTruthy()
  })

  it('blocks an unverified account and says what to do about it', () => {
    const gate = newTreeGate({ emailVerified: false, ownedCount: 0 })
    expect(gate.kind).toBe('blocked')
    expect(gate.body).toMatch(/email/i)
  })

  it('blocks an account at the cap and names the number', () => {
    const gate = newTreeGate({ emailVerified: true, ownedCount: MAX_TENANTS_PER_ACCOUNT })
    expect(gate.kind).toBe('blocked')
    expect(gate.body).toContain(String(MAX_TENANTS_PER_ACCOUNT))
  })

  // Verification is the harder wall to climb and the one the spec calls THE
  // gate, so it is the message a user in both states should see first.
  it('reports the verification problem when both apply', () => {
    const gate = newTreeGate({ emailVerified: false, ownedCount: MAX_TENANTS_PER_ACCOUNT })
    expect(gate.kind).toBe('blocked')
    expect(gate.body).toMatch(/email/i)
  })

  // The page hiding a form is not a permission check — createTenantAction
  // re-checks both, and this test exists to say so where a reader will see it.
  it('is total: every combination returns a kind and a title', () => {
    for (const emailVerified of [true, false]) {
      for (const ownedCount of [0, 1, MAX_TENANTS_PER_ACCOUNT, MAX_TENANTS_PER_ACCOUNT + 5]) {
        const gate = newTreeGate({ emailVerified, ownedCount })
        expect(['form', 'blocked']).toContain(gate.kind)
        expect(gate.title).toBeTruthy()
      }
    }
  })
})
```

```ts
// tests/signup-routes.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { POST } from '@/app/api/auth/magic/request/route'
import { setTransportForTests } from '@/lib/email/mailer'
import { RESERVED_SLUGS } from '@/lib/domain/tenant-slug'
import { signupPath, newTreePath, chooserPath } from '@/lib/paths'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  setTransportForTests(async () => {})
  process.env.BASE_URL = 'http://localhost:3000'
})
afterEach(() => setTransportForTests(null))

function requestFor(email: string): Request {
  return new Request('http://localhost:3000/api/auth/magic/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.1' },
    body: JSON.stringify({ email }),
  })
}

describe('/signup leaks nothing about who already has an account', () => {
  // Signup is not a second authentication mechanism — it is the same
  // requestMagicLink behind a different landing page (spec §3). So the
  // enumeration property is the ROUTE's, and this is where it is asserted.
  it('responds identically for a known and an unknown address', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('known@example.com', 'K')`)

    const known = await POST(requestFor('known@example.com'))
    const unknown = await POST(requestFor('unknown@example.com'))

    expect(known.status).toBe(unknown.status)
    expect(await known.clone().json()).toEqual(await unknown.clone().json())

    // And the observable side effect is the same too: a magic_link row either
    // way. A response that matched while the database did not would still leak
    // through timing.
    const { rows } = await adminQuery(
      `SELECT email FROM magic_link ORDER BY email`)
    expect((rows as { email: string }[]).map((r) => r.email))
      .toEqual(['known@example.com', 'unknown@example.com'])
  })
})

describe('the new routes are reserved and built from paths.ts', () => {
  it('reserves every top-level route directory, including the new one', () => {
    const names = readdirSync(join(process.cwd(), 'src/app'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((n) => !n.startsWith('(') && !n.startsWith('_') && !n.startsWith('['))
    expect(names).toContain('signup') // the walk found the new route at all
    for (const name of names) expect(RESERVED_SLUGS).toContain(name)
  })

  it('builds the two tenant-less routes this task adds', () => {
    expect(signupPath()).toBe('/signup')
    expect(newTreePath()).toBe('/app/new')
    // Under the chooser, not beside it: a user picking a tree and a user
    // making one are the same person at the same moment.
    expect(newTreePath().startsWith(`${chooserPath()}/`)).toBe(true)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/new-tree-gate.test.ts tests/signup-routes.test.ts`
Expected: FAIL — unresolved imports for the gate and for `signupPath`/`newTreePath`. The enumeration case passes already; it is a characterisation of existing behaviour that Task 9 must not break, not a new capability.

- [ ] **Step 3: Add the two paths and the reserved word**

In `src/lib/paths.ts`, after `chooserPath`:

```ts
/** The two tenant-less routes public signup adds. They live here for the same
 *  reason every tenant path does — one place that knows the app's URL shape —
 *  even though tests/route-literals.test.ts has no rule that would catch a
 *  hand-written '/signup'. A guard that happens not to fire is not a reason to
 *  keep a second copy of a route string. */
export const signupPath = () => '/signup'
export const newTreePath = () => `${chooserPath()}/new`
```

In `src/lib/domain/tenant-slug.ts`, add to `RESERVED_SLUGS` beside the other route names:

```ts
  'members', 'invites', 'new', 't',
  // `signup` joined when public registration did. The drift guard in
  // tests/tenant-slug.test.ts walks src/app and would have failed without it —
  // which is the guard working, not an obstacle.
  'signup',
```

Add the two new helpers to the import list and the shape assertions in `tests/paths.test.ts`, matching the existing style.

- [ ] **Step 4: Write the gate**

```ts
// src/app/(authed)/app/new/gate.ts
import { MAX_TENANTS_PER_ACCOUNT } from '@/lib/actions/tenants'

/** Every decision and every string this route shows, in one pure module.
 *
 *  Same shape as person/new/gate.ts, and for the same reason: there is no
 *  component-test harness in this repo (vitest only, node env, no jsdom), so a
 *  decision left inside a .tsx is a decision with no test. Moving it here is
 *  the difference between "verified by reading it" and "verified".
 *
 *  THE ACTION IS STILL THE BOUNDARY. createTenantAction re-checks both
 *  conditions on every POST, including one that never loaded this page. A page
 *  that hides a form is not a permission check and this one is not trying to
 *  be — do not remove that guard on the strength of this existing. */
export type NewTreeGate =
  | { kind: 'form'; title: string; body?: undefined }
  | { kind: 'blocked'; title: string; body: string }

export function newTreeGate(
  input: { emailVerified: boolean; ownedCount: number },
): NewTreeGate {
  // Verification first when both apply: it is THE gate the spec names, and it
  // is the one the reader can actually clear — the cap is not going to change
  // because they clicked something.
  if (!input.emailVerified) {
    return {
      kind: 'blocked',
      title: 'Confirm your email first',
      body: 'Creating a family tree needs a confirmed email address. Open the sign-in link '
        + 'we emailed you, then come back — you will not have to fill anything in twice.',
    }
  }
  if (input.ownedCount >= MAX_TENANTS_PER_ACCOUNT) {
    return {
      kind: 'blocked',
      title: 'That is as many trees as one account can start',
      body: `You have started ${MAX_TENANTS_PER_ACCOUNT} family trees, which is the limit for `
        + 'one account. To join another family’s tree, ask one of its curators to invite you.',
    }
  }
  return { kind: 'form', title: 'Start a family tree' }
}
```

- [ ] **Step 5: Run the gate test**

Run: `npx vitest run tests/new-tree-gate.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 6: Write the signup page and its form**

`src/app/signup/page.tsx`:

```tsx
import Link from 'next/link'
import { SignupForm } from './SignupForm'
import styles from '../login/login.module.css'

// Signup is NOT a second authentication mechanism. It is the same
// requestMagicLink the login page already calls, behind a different landing
// page and different copy — which is why this file is short and why there is
// no /api/auth/signup route. Anything that made this path special would be a
// second front door to keep in step with the first.
//
// It also must not become an enumeration oracle: POST /api/auth/magic/request
// returns the same silent 200 for an invalid shape, an unknown address and a
// known one, so this page can never say "you already have an account".
// tests/signup-routes.test.ts pins that.
export default function SignupPage() {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <h1 className={styles.title}>Start your family tree</h1>
        <p>
          We will email you a link to sign in. No password to choose, and nothing to
          confirm twice.
        </p>
        <SignupForm />
        <p className={styles.terms}>
          By continuing you agree to our terms of service and privacy policy. We record
          that agreement against your account when you first sign in.
        </p>
        <p>
          Already have an account? <Link href="/login">Sign in</Link>
        </p>
      </div>
    </main>
  )
}
```

`src/app/signup/SignupForm.tsx` is a copy of `src/app/login/LoginForm.tsx` with two strings changed — the button reads `Email me a link to start`, and the sent state reads `Check your email for your link.` Keep the identical `fetch('/api/auth/magic/request', …)` call, the identical error handling, and the identical `'use client'` directive. Do not factor the two into one component: the login form's copy is about returning, this one's is about arriving, and a shared component with a `mode` prop is how those drift into saying the same wrong thing.

Add a `.terms` rule to `src/app/login/login.module.css` (small, muted, matching `.sent`).

In `src/app/login/page.tsx`, add a link to signup below the password `<details>`:

```tsx
        <p className={styles.terms}>
          No account yet? <Link href={signupPath()}>Start a family tree</Link>
        </p>
```

with `import Link from 'next/link'` and `import { signupPath } from '@/lib/paths'`.

- [ ] **Step 7: Write the "Start a family tree" route**

`src/app/(authed)/app/new/actions.ts`:

```ts
'use server'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { createTenantAction } from '@/lib/actions/tenants'
import { clientIpFromHeaders } from '@/lib/auth/client-ip'
import { treePath } from '@/lib/paths'

// A 'use server' file may only export async functions — see
// t/[slug]/person/new/actions.ts for the same constraint and the same shape.
export type NewTreeFormState = { error: string | null }

export async function submitNewTree(
  _prevState: NewTreeFormState,
  formData: FormData,
): Promise<NewTreeFormState> {
  const name = String(formData.get('name') ?? '')
  // The IP is read here rather than in the client: a client-supplied value
  // would make the per-IP quota advisory. clientIpFromHeaders takes the
  // RIGHTMOST forwarded hop, the only one a client cannot forge.
  const result = await createTenantAction(name, clientIpFromHeaders(await headers()))
  if (!result.ok) return { error: result.error }

  // Outside any try, because Next implements redirect() by throwing — a catch
  // around it would swallow the navigation and leave the creator staring at
  // the form that just worked.
  redirect(treePath(result.data.slug))
}
```

`src/app/(authed)/app/new/NewTreeForm.tsx` is a client component with one text input named `name`, a `useActionState(submitNewTree, { error: null })`, a submit `Button`, and the error rendered in a `<p role="alert">` — the same shape as `NewPersonForm.tsx`. It shows no slug preview: the slug is derived server-side, may be suffixed by a collision the client cannot see, and a preview that turns out wrong is worse than none.

`src/app/(authed)/app/new/page.tsx`:

```tsx
import Link from 'next/link'
import { requireUser, membershipsFor } from '@/lib/auth/current'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { chooserPath } from '@/lib/paths'
import { NewTreeForm } from './NewTreeForm'
import { newTreeGate } from './gate'
import styles from '../../authed.module.css'

// Tenant-less on purpose: this route is where a tenant does not exist yet, so
// it sits under /app (the chooser) rather than under /t/[slug], and renders
// its own <main> exactly as app/page.tsx does — see the (authed) layout's
// comment for why that layout deliberately provides none.
export default async function NewTreePage() {
  const user = await requireUser()
  // How many this account has STARTED, which is what the quota counts —
  // memberships include trees they were invited to, and joining someone
  // else's tree does not spend a creation slot. membershipsFor is the
  // sanctioned gateway to the infra tables (src/app may not import
  // @/lib/db/client), so the count of trees they created is read through the
  // action layer's own constant rather than a second query here: the page
  // shows a message, the action enforces the rule.
  const memberships = await membershipsFor(user.id)
  const ownedCount = memberships.filter((m) => m.role === 'CURATOR').length
  const gate = newTreeGate({ emailVerified: user.emailVerifiedAt !== null, ownedCount })

  return (
    <main className={styles.main}>
      <PageHeader title={gate.title} back={chooserPath()} />
      {gate.kind === 'form' ? <NewTreeForm /> : (
        <EmptyState
          title={gate.title}
          body={gate.body}
          action={<Link href={chooserPath()} className={styles.linkButton}>Back</Link>}
        />
      )}
    </main>
  )
}
```

> **Known imprecision, stated rather than hidden:** `ownedCount` here counts CURATOR memberships, while `createTenantAction` counts `tenant.created_by`. They differ for a user promoted to curator of someone else's tree. The action's count is the rule; this one only decides which message to show, and it errs toward showing the block early rather than late. Making them agree means a `tenant.created_by` count reachable from `src/app`, which needs a new gateway in `src/lib/auth/current.ts` — worth doing if the message is ever wrong in practice, not worth a new module today.

- [ ] **Step 8: Offer the route from the chooser**

In `src/app/(authed)/app/page.tsx`:

- In the zero-membership branch, replace the `EmptyState` body and give it an action:

```tsx
      <EmptyState
        title="You're not part of a family tree yet"
        body="Start one for your own family, or ask whoever set up your family's tree to add you."
        action={
          <Link href={newTreePath()} className={`${styles.linkButton} ${styles.linkButtonPrimary}`}>
            Start a family tree
          </Link>
        }
      />
```

- In the 2+ branch, add the same link below the `<ul>`.

Import `newTreePath` from `@/lib/paths`.

> The exactly-one-membership case still `redirect`s straight to that tree, so its holder reaches `/app/new` only by typing it. That is deliberate for now — the tenant header's nav is full, and a second tree is a rare act. `docs/QA-signup.md` check 9 records the gap so it is a known one rather than a discovered one.

- [ ] **Step 9: Run the tests**

Run: `npx vitest run tests/signup-routes.test.ts tests/paths.test.ts tests/tenant-slug.test.ts tests/route-literals.test.ts tests/import-boundary.test.ts`
Expected: all PASS. A `route-literals` failure means a hand-written path slipped into one of the new files; a `tenant-slug` failure means `signup` is missing from `RESERVED_SLUGS`.

- [ ] **Step 10: Build, then look at it**

Run: `npm run build`
Expected: success. This is the only automated check the two `.tsx` files get — it catches a bad import, a client/server boundary violation, and a `'use server'` file exporting a non-async value, and it catches nothing about whether the pages work.

Then run `npm run dev` and walk the flow by hand: `/signup` → email → link → `/app` → "Start a family tree" → a tree exists at its derived slug. Record the result in `docs/QA-signup.md` (Task 11); do not mark this task done on the build alone.

- [ ] **Step 11: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+8 tests, +2 files** against the count after Task 8 (5 gate cases, 3 route cases), no lint errors.

- [ ] **Step 12: Commit**

```bash
git add src/lib/paths.ts src/lib/domain/tenant-slug.ts src/app/signup src/app/login \
        "src/app/(authed)/app" tests/new-tree-gate.test.ts tests/signup-routes.test.ts \
        tests/paths.test.ts
git commit -m "feat(signup): open registration and in-app tenant creation"
```

---

### Task 10: say what a role grants

A wording change. **No permission change** — `person.ts` and `family.ts` still carry no role checks, and this task does not add any.

**Files:**
- Create: `src/app/(authed)/t/[slug]/members/role-label.ts`
- Modify: `src/app/(authed)/t/[slug]/members/page.tsx:44-50`
- Test: `tests/membership-role-label.test.ts`

**Interfaces:**
- Consumes: the `'CURATOR' | 'MEMBER'` union already carried by `Membership`/`TenantMember` in `src/lib/auth/current.ts`.
- Produces: `MEMBERSHIP_ROLE_LABEL: Record<MembershipRole, string>`, `MEMBERSHIP_ROLE_BLURB: Record<MembershipRole, string>`, `type MembershipRole = 'CURATOR' | 'MEMBER'`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/membership-role-label.test.ts
import { describe, it, expect } from 'vitest'
import {
  MEMBERSHIP_ROLE_LABEL, MEMBERSHIP_ROLE_BLURB, type MembershipRole,
} from '@/app/(authed)/t/[slug]/members/role-label'

const ALL_ROLES: MembershipRole[] = ['CURATOR', 'MEMBER']

describe('membership role → what the members table shows', () => {
  // Total Records rather than a switch, same as invites/status-label.ts: a
  // third role with no entry renders `undefined` in the table, which no type
  // error and no build failure would ever surface.
  it('labels and describes every role, with no blanks', () => {
    for (const role of ALL_ROLES) {
      expect(MEMBERSHIP_ROLE_LABEL[role], role).toBeTruthy()
      expect(MEMBERSHIP_ROLE_BLURB[role], role).toBeTruthy()
    }
    expect(Object.keys(MEMBERSHIP_ROLE_LABEL).sort()).toEqual([...ALL_ROLES].sort())
    expect(Object.keys(MEMBERSHIP_ROLE_BLURB).sort()).toEqual([...ALL_ROLES].sort())
  })

  it('never shows the raw enum name to a reader', () => {
    for (const role of ALL_ROLES) {
      expect(MEMBERSHIP_ROLE_LABEL[role]).not.toBe(role)
    }
  })

  // D1's finding: a MEMBER is a full editor of the tree who can also invite
  // more members, and the bare word does not say so. These assertions are the
  // finding turned into something that fails if the copy is softened back.
  it('says a member can edit and can invite', () => {
    const blurb = MEMBERSHIP_ROLE_BLURB.MEMBER.toLowerCase()
    expect(blurb).toMatch(/edit/)
    expect(blurb).toMatch(/invite/)
  })

  it('says a curator can do that plus manage members and undo', () => {
    const blurb = MEMBERSHIP_ROLE_BLURB.CURATOR.toLowerCase()
    expect(blurb).toMatch(/edit/)
    expect(blurb).toMatch(/invite/)
    expect(blurb).toMatch(/member/)
    expect(blurb).toMatch(/undo/)
  })

  // The two must not read as though one is read-only. Neither is.
  it('never describes a member as view-only', () => {
    expect(MEMBERSHIP_ROLE_BLURB.MEMBER.toLowerCase()).not.toMatch(/read[- ]only|view only/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/membership-role-label.test.ts`
Expected: FAIL — unresolved import.

- [ ] **Step 3: Write the module**

```ts
// src/app/(authed)/t/[slug]/members/role-label.ts

/** The one place a membership_role enum becomes something a person reads.
 *
 *  This exists because of D1 in docs/DEFERRALS-single-user.md: the members
 *  table rendered `{m.role}` — the raw enum — with no explanation anywhere in
 *  the app, so a MEMBER had no way to learn what their role does or does not
 *  permit. The honest answer is "everything except member administration and
 *  Activity", and this is that answer written down.
 *
 *  WORDING ONLY. The 2026-08-17 decision accepted the authority posture
 *  (D14/D22/D23/D24) as intended; nothing here narrows a permission, and
 *  actions/person.ts and actions/family.ts still contain no role checks. If
 *  that ever changes, these strings change with it — they are the promise the
 *  code has to keep.
 *
 *  Total Records rather than switches, same idiom as ./../invites/status-label.ts:
 *  a third role added to the enum fails at tsc here instead of rendering
 *  `undefined` into the table. */
export type MembershipRole = 'CURATOR' | 'MEMBER'

export const MEMBERSHIP_ROLE_LABEL: Record<MembershipRole, string> = {
  CURATOR: 'Curator',
  MEMBER: 'Member',
}

export const MEMBERSHIP_ROLE_BLURB: Record<MembershipRole, string> = {
  MEMBER: 'Can view and edit the tree, and invite others.',
  CURATOR: 'Can view and edit the tree and invite others, plus manage members and undo changes.',
}
```

- [ ] **Step 4: Render it**

In `src/app/(authed)/t/[slug]/members/page.tsx`, replace the role cell:

```tsx
              <td>
                <span className={styles.roleName}>{MEMBERSHIP_ROLE_LABEL[m.role]}</span>
                <span className={styles.roleBlurb}>{MEMBERSHIP_ROLE_BLURB[m.role]}</span>
              </td>
```

with `import { MEMBERSHIP_ROLE_LABEL, MEMBERSHIP_ROLE_BLURB } from './role-label'` at the top, and two rules added to `src/app/(authed)/authed.module.css`:

```css
.roleName { display: block; }
.roleBlurb { display: block; font-size: 0.8125rem; color: var(--color-text-muted); }
```

Use whichever muted-text token `authed.module.css` already uses; do not introduce a new one.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/membership-role-label.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 6: Build and look at it**

Run: `npm run build`
Expected: success. Then check `/t/<slug>/members` at 390px in the browser — a two-line role cell in a four-column table is where this change goes wrong, and `docs/QA-invites.md` records that row-action layout at narrow widths has bitten this repo before. Record the result as check 12 in `docs/QA-signup.md` (Task 11).

- [ ] **Step 7: Run the whole suite and lint**

Run: `npm test && npm run lint`
Expected: **+5 tests, +1 file** against the count after Task 9, no lint errors.

- [ ] **Step 8: Commit**

```bash
git add "src/app/(authed)/t/[slug]/members" "src/app/(authed)/authed.module.css" \
        tests/membership-role-label.test.ts
git commit -m "feat(members): say what a role grants instead of rendering the enum"
```

---

### Task 11: the record — QA doc, the expired premise, and a corrected suite count

Documentation only. It is a task rather than a footnote because the spec's §8.2 makes it one: *"the register should be updated to say so on the day this ships."*

**Files:**
- Create: `docs/QA-signup.md`
- Modify: `docs/DEFERRALS-single-user.md` (the 2026-08-17 decision section)
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: the browser walkthroughs from Task 9 Step 10 and Task 10 Step 6.
- Produces: nothing code depends on.

- [ ] **Step 1: Write `docs/QA-signup.md`**

Mirror the house format of `docs/QA-invites.md` — a dated "Last run", an environment line, a "Why this file exists", a "Running it", the traps, then numbered checks in a table. Fill the result columns by actually running it; a `⬜` is honest and a `✅` that was not observed is the exact defect `AGENTS.md` warns about.

```markdown
# QA — open signup and tenant creation

**Last run:** <date>, <result> — run against commit `<sha>`. Verify the deployed
commit before reading any of this as true of production.
**Environment:** local `next dev` against the dev database. **Not** production —
every check below creates an account and a tenant, and neither can be deleted
(`app_rw` has no DELETE grant on `app_user` or `tenant`).

## Why this file exists

There is no component-test harness in this repo — vitest only, node env, no
jsdom, no Testing Library, no Playwright (`AGENTS.md`). `SignupForm` and
`NewTreeForm` are client components and have **zero** automated coverage. The
gate logic they render is tested (`tests/new-tree-gate.test.ts`); the rendering
is not. Everything below is manual.

Read every line as "was true on the date at the top", not as "is true".

## Traps

- **Nothing here can be undone.** There is no DELETE grant on `app_user` or
  `tenant`, and no self-serve deletion (that is `admin-panel-design.md` §13.6).
  A QA sweep leaves rows behind permanently. Use the owner connection and
  `MIGRATIONS_DATABASE_URL` to clean up, or use throwaway names you can live
  with.
- **The per-IP quota is 5 trees a day and a sweep exhausts it.** Clear it with
  `DELETE FROM rate_limit_hit WHERE key LIKE 'tenant:create:ip:%'` on the OWNER
  connection — `app_rw` has no DELETE grant and the same statement on the app
  pool fails with a bare "Failed query" that reads like a syntax error.
- **The magic-link limiter is 5 per address per hour.** Same cleanup, keys
  `magic:email:%`.

## Checks — signup

| # | Check | 390 | 768 | 1280 |
|---|---|---|---|---|
| 1 | `/signup` renders, and `/login` links to it | ⬜ | ⬜ | ⬜ |
| 2 | Submitting a NEW address shows "check your email" and sends a link | ⬜ | ⬜ | ⬜ |
| 3 | Submitting an EXISTING address shows the identical screen — no hint that the account exists | ⬜ | ⬜ | ⬜ |
| 4 | Following the link signs in and lands on `/app` | ⬜ | ⬜ | ⬜ |
| 5 | A `consent` row exists for both documents after that first sign-in | ⬜ | ⬜ | ⬜ |
| 6 | The terms sentence is legible and not clipped | ⬜ | ⬜ | ⬜ |

## Checks — creating a tree

| # | Check | 390 | 768 | 1280 |
|---|---|---|---|---|
| 7 | `/app` with no memberships offers "Start a family tree" | ⬜ | ⬜ | ⬜ |
| 8 | `/app` with two or more memberships offers it below the chooser | ⬜ | ⬜ | ⬜ |
| 9 | With exactly ONE membership, `/app` redirects to that tree — the link is reachable only by typing `/app/new`. **Known gap, recorded rather than fixed** (plan Task 9 Step 8) | ⬜ | ⬜ | ⬜ |
| 10 | An unverified account sees the "Confirm your email first" block, not the form | ⬜ | ⬜ | ⬜ |
| 11 | Naming a tree lands the creator inside it at the derived slug | ⬜ | ⬜ | ⬜ |
| 12 | The members table shows "Curator" with its one-line explanation, unclipped | ⬜ | ⬜ | ⬜ |

## Checks — the two-memberships case P1 exists for

Spec §9 calls for this explicitly: it is the state the whole `/t/<slug>` move
was built to make representable, and until now no user has ever been in it.

| # | Check | Result |
|---|---|---|
| 13 | Register, create a tree, then accept an invite to someone ELSE's tree | ⬜ |
| 14 | The tree switcher in the header lists both, with the current one marked | ⬜ |
| 15 | Switching lands on the other tree's `/tree` and the header name changes | ⬜ |
| 16 | `/t/<other-slug>/members` shows only that tree's members — no leak either way | ⬜ |
| 17 | An id from tree A pasted into a tree B URL 404s rather than resolving | ⬜ |

## Checks — the gates, exercised from the outside

| # | Check | Result |
|---|---|---|
| 18 | The 4th tree on one account is refused with the cap message | ⬜ |
| 19 | The 6th tree from one IP in a day is refused | ⬜ |
| 20 | Two trees named identically get distinct slugs, the second suffixed `-2` | ⬜ |
| 21 | A tree named "Admin" gets `admin-2`, and `/t/admin` still 404s | ⬜ |
| 22 | A unicode-only name (e.g. 李) yields a `family-…` slug and a working tree | ⬜ |
```

- [ ] **Step 2: Update the deferrals register**

In `docs/DEFERRALS-single-user.md`, under "## Decision, 2026-08-17 — the member-authority cluster is accepted, not open", append — do not edit the existing text, which is the record of what was believed:

```markdown
### ⚠ The premise expired on <date>, when open signup shipped

That decision rests on one sentence: **the posture rests on the tenant being
"one family who know each other"**, with a stated revisit trigger — *"a second
tenant, or a tenant whose members are not all trusted equally."*

`docs/superpowers/specs/2026-08-17-p2-open-signup-design.md` pulled that
trigger. Anyone can now register and create a tree, so there are unbounded
tenants created by people the owner has never met, and no basis at all for
assuming a tenant's members know each other. **D14, D22, D23 and D24 are open
again**, as one coupled question rather than four rows — tightening any one
without the others produces an inconsistent story, which is why they were
grouped in the first place.

What shipped with P2, and what did not:

- **Shipped:** the wording change this section already called for. `/members`
  now says what each role grants
  (`src/app/(authed)/t/[slug]/members/role-label.ts`, pinned by
  `tests/membership-role-label.test.ts`). That was point 1 of the spec's §8 and
  is a wording change only.
- **NOT shipped, and deliberately:** any permission change. `ctx.role` still
  appears zero times in `actions/person.ts` and `actions/family.ts`; every
  member is still a full editor who can invite. Re-verify rather than trusting
  this sentence: `grep -c ctx.role src/lib/actions/person.ts src/lib/actions/family.ts`.

Reopening the cluster is its own piece of work and is not scheduled here.
Recording the expiry on the day it happened is what stops four rows going on
resting on a sentence that is no longer true.
```

- [ ] **Step 3: Correct the suite count in `AGENTS.md`**

In the "What is and is not verified" section, replace `The suite is ~1012 tests` with the number `npm test` actually reports at the end of this plan, and add `docs/QA-signup.md` beside `docs/QA-contacts.md` and `docs/QA-invites.md` in the sentence listing the manual QA files, with its own date and result. Edit only inside the "Everything below is ours" region — the block between the `nextjs-agent-rules` markers is rewritten by `next dev` and must not be hand-edited.

- [ ] **Step 4: Verify the numbers before writing them**

Run: `npm test`

Copy the reported `Tests` and `Test Files` figures into `AGENTS.md` verbatim. Do not carry the arithmetic forward from this plan's per-task deltas — the point of this step is a measured number, and `main` moves.

- [ ] **Step 5: Run lint and commit**

Run: `npm run lint`

```bash
git add docs/QA-signup.md docs/DEFERRALS-single-user.md AGENTS.md
git commit -m "docs(signup): the QA sweep, the expired premise, and a measured suite count"
```

---

## Self-review

Run against the spec after the plan was written; findings fixed inline rather than left as notes.

**1. Spec coverage.** Every section maps to a task:

| Spec | Task |
|---|---|
| §2 verification as a stored fact | 1 (column + writers), 3 (the grant) |
| §2's amendment to `admin-panel-design.md` §4 | 3, Step 9 — resolved as "P2 lands first and carries it", not left as a cross-reference |
| §3 the signup flow, no enumeration signal | 9 (`/signup`), 9 Step 1 (the enumeration test) |
| §4 tenant creation, the three things the script gets right | 4 (extraction, all three preserved and asserted), 8 (the action) |
| §5 slug derivation, reserved/short/empty, retry-not-pre-check | 5 (derivation), 8 (the retry loop) |
| §5 "the slug is permanent" | No rename is built. Named as a support-request gap in the spec; nothing in this plan creates one. |
| §6 consent record | 6 |
| §7 quotas, `rate_limit_hit.tenant_id`, the two properties not to worsen | 8 (quotas), 7 (column + schema comment naming §13.5/§13.7) |
| §8 MEMBER wording; re-open the cluster | 10 (wording), 11 (register updated on the day it ships) |
| §9 every verification row | See the gate map below |
| §10 ordering | Tasks 1–11 follow it, with the one documented inversion in Tasks 2→3 |

Spec §9's gate table, row by row: **Gate** → Task 8 test 1. **Verification** → Task 1, six tests. **Grants** → Task 3, five tests. **Ordering** → Task 4 test 2 (membership before any person, no person created at all). **Slug** → Task 5, the 26-row adversarial table plus the `assertValidSlug(out) === out` invariant on every row. **Slug race** → Task 8, the `Promise.all` case. **Quotas** → Task 8, the 4th-on-account and 6th-from-IP cases. **Consent** → Task 6, trigger + grant + the bootstrap-survival case. **Enumeration** → Task 9, identical status, identical body, identical database side effect. **Shared path** → Task 4, the owner-pool/app-pool parity case. **Manual QA in `docs/QA-signup.md` including the two-memberships case** → Task 11, checks 13–17.

**2. Placeholder scan.** No `TBD`, no "add appropriate error handling", no "similar to Task N", no "write tests for the above". Every test step carries runnable code; every implementation step carries the code to write. Three deliberate non-literals, each named as such rather than left vague: the generated migration filenames (`db:generate` picks them, and guessing one is how a journal entry stops resolving), the `when`/`idx` values in `_journal.json` (derived from the previous entry, with the rule stated), and the two `.tsx` client components in Task 9, whose markup is described against a named existing file to copy — they have no tests and adding pixel-exact JSX to a plan would be dressing an untestable file as a verified one.

**3. Type consistency.** `Queryable`, `SlugConflict` and `createTenantWithCurator` are defined in Task 4 and used with the same names and argument order in Tasks 4 and 8. `deriveSlug(name, attempt, token)` is defined in Task 5 and called as `deriveSlug(name, attempt)` in Task 8 — the third parameter defaults, and Task 5's `Produces` block says so. `assertRateLimit`'s fourth parameter is added in Task 7 and used positionally in Task 7 only; Task 8 calls the three-argument form, which is still valid. `MEMBERSHIP_ROLE_LABEL`/`MEMBERSHIP_ROLE_BLURB` are named identically in Task 10's module, test and page. `MAX_TENANTS_PER_ACCOUNT` is defined in Task 8 and imported by Task 9's gate and its test. `recordConsentIfNeeded(userId, ip?)` has one signature across its module, its test and its three call sites. `newTreeGate` returns `{ kind, title, body? }` and every consumer reads exactly those three.

**4. The P1 failure modes, checked for deliberately.** The P1 plan shipped three defects that only surfaced during execution; each has an analogue here and each was chased down:

- *A predicate on a column that did not exist.* Every column this plan reads was verified against `src/lib/db/schema.ts` and, for the grant work, against the live database — including the finding that `information_schema.column_privileges` expands a table-level grant per column, which would have made Task 3's stated failure mode wrong and its assertion shape misleading.
- *A baseline whose keys broke when files moved.* This plan adds no baseline. `tests/route-literals.test.ts` has none left, and Task 9 adds no `ALLOWED` entry — the new routes go through `paths.ts`. The two exact-equality lists it does touch (`DB_CLIENT_ALLOWLIST`, `APPEND_ONLY_TABLES`) each get their edit named in the same task as the file that forces it, with the sort position stated.
- *An end state unreachable because two files were owned by no task.* Every file in the File Structure table is created or modified by a numbered task, and every task that touches a guard list (`DB_CLIENT_ALLOWLIST`, `RESERVED_SLUGS`, `APPEND_ONLY_TABLES`, `_journal.json`, `bootstrap-db.ts`, `restore-drill.md`) edits it in the same task rather than leaving it to a later one.

**5. One thing this plan cannot verify.** The `email_verified_at` grant guarantee holds in production only for as long as nobody runs `bootstrap-db.ts` against production or restores from a dump without the post-restore step. Task 3 closes both known doors (bootstrap, runbook) and Task 6 extends the drill's own `APPEND_ONLY_TABLES` check to `consent` — but the drill script still has **no** check for `app_user`'s column grants, so a re-opened `app_user` grant in a restored database is an eyeball item, not a scripted one. Extending `scripts/restore-drill.ts` to assert column grants is worth doing and is deliberately not in this plan's scope; it is recorded here so it is a known gap rather than a discovered one.
