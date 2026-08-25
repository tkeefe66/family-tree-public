# Handoff — phase 1b gate (written 2026-08-06)

> **SUPERSEDED 2026-08-06.** The gate ran and passed — see `docs/GATE-phase-1b.md`.
> Migration 0003 is applied to prod, phase-1b is deployed (`e4605ec`), and CI is green.
> The invariants, the jsonb trap, the test-harness facts, and the parked follow-ups
> below all still hold; the "your task" and "do this before anything else" sections
> are done.

Cold-start brief for the next session. Read this first, then
`docs/superpowers/reviews/2026-08-06-phase-1b-hardening/progress.md` if you need
per-task history.

---

## Where the project is

Family-tree app. Next.js App Router (a **modified** Next — see `AGENTS.md`, read
`node_modules/next/dist/docs/` before writing code), Drizzle 0.45.2, Postgres with
RLS, vitest, TypeScript.

| Phase | Status |
|---|---|
| 0 — foundation | complete 2026-08-05 |
| 1a — identity & shell | complete 2026-08-06, live on Railway |
| 1b — tree UI (`docs/superpowers/plans/2026-08-06-phase-1b-tree.md`) | complete **except Task 11** |
| 1b — hardening (`docs/superpowers/plans/2026-08-06-phase-1b-hardening.md`) | **complete 2026-08-06** |
| 1c — invites & contacts | not planned; blocked on a Resend custom domain |
| 2 — media | not planned; schema exists, no UI |

Current state of `main`: suite **34 files / 333 tests / 0 failing**, `tsc --noEmit`
clean, `npm run lint` 0 errors (1 pre-existing warning in `tests/rls-isolation.test.ts`,
untouched). Hardening plan = 15 commits `d385a57..c8c4135`, all committed directly to
`main` — there is no feature branch.

---

## Your task: phase-1b-tree Task 11 — live deploy verification + phase gate

Full text at `docs/superpowers/plans/2026-08-06-phase-1b-tree.md:199-203`. Summary:

1. Verify live at `web-production-ec45b.up.railway.app`: sign in; cold-start empty
   state (prod has zero persons, Keefe tenant only); "Add yourself" creates a person
   with `linked_person_id`; add a parent + spouse + child; focus view at phone width;
   undo one change from history.
2. Re-run suite + `npm run build` locally.
3. Phase gate — stop and report: shipped scope, test counts, live verification
   transcript, deferred items for 1c.

### Do this before anything else

**Apply migration `0003_graph_integrity.sql` to the Railway prod DB.** It has never
run there. `recordRevisions` now *always* emits `group_id`, so until the column
exists **every revision-recording write fails with `42703`** — i.e. every edit in the
live verification. The file is idempotent (`DROP CONSTRAINT IF EXISTS` /
`ADD COLUMN IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`), so it is safe to re-run.
Commands: `npm run db:generate` (drizzle-kit), `npm run db:migrate` (tsx `scripts/migrate.ts`).

### Why live verification is load-bearing here, not a formality

**Value exports crossing the `'use client'` boundary fail SILENTLY in this stack** —
`undefined` at runtime, invisible to `tsc`, `npm run build`, and all 333 tests. Only
live rendering catches it. The final fix round changed `activity/page.tsx` and
`HistoryList.tsx`, so this risk is live right now.

> **Amendment, 2026-08-11.** `HistoryList.tsx` was deleted in `03dc3ad`
> (`person-details-tabs`), which replaced the person-details page with three tabs and
> dropped its History section entirely. The instruction above is left as it was
> written — the risk it describes is real and still applies to `activity/page.tsx` —
> but there is no second component to check.

- The browser MCP **cannot** reach the sandboxed dev server. Use headless
  `puppeteer-core` — see the `headless-viewport-qa` skill.
- Exercise a **bare-year date** (e.g. `1991`) end to end and undo it. That is the
  exact shape of the Critical fixed in `3a85c43`; the gate is its first contact with
  a real browser and a real DB.

---

## Invariants — violating any of these is a Critical

- **Zero `any`** anywhere. Type assertions are the sanctioned escape.
- **Soft delete only.** `app_rw` has no DELETE grant; never add one.
- **`revision` is append-only.** It rejects UPDATE even for the admin role
  (`drizzle/0001_rls.sql:24-34`). A bad row written here cannot be repaired.
- **Standing security rule:** every action verifies all client-supplied ids through a
  tenant-scoped read BEFORE any insert/update. FK checks bypass RLS, so the guard read
  is the boundary, not the FK.
- **No direct db access from `src/app/**`** — every mutation goes through a server
  action inside `withTenant`. Enforced by `tests/import-boundary.test.ts`, which is
  allowlist-aware: traversal stops at sanctioned gateways, and `DB_CLIENT_ALLOWLIST`
  is a sorted array compared with `toEqual`, so additions must be deliberate.
- **Never `Promise.all` two queries sharing one `tx`** (pg one-connection rule).
  Sequential awaits only.
- **Postgres `now()` is frozen per transaction.** Revisions written inside one
  `withTenant` share a `changed_at`, so anything ordering them needs separately
  committed transactions. This cost the hardening plan a whole task.
- **Never use drizzle's raw `jsonb` column type.** Use `jsonbValue`
  (`src/lib/db/schema.ts:37-41`). See below.
- **`withTenant` must stay at READ COMMITTED.** `lockTenantGraph`'s correctness
  depends on it. `tests/graph-concurrency.test.ts:38-52` asserts this, so a change
  fails loudly — do not delete that assertion.
- **`personRepo.get` must stay unfiltered** (returns soft-deleted rows). `undo.ts`
  depends on it to restore a removed person.
- **No file under `src/lib/db/**` may import from `src/lib/actions/**`.**

## The jsonb trap (cost a Critical — do not reintroduce)

node-pg already parses `jsonb` into a JS value, and drizzle's
`PgJsonb.mapFromDriverValue` (`node_modules/drizzle-orm/pg-core/columns/jsonb.js:24-33`)
then `JSON.parse`s it **again**. A stored `"1991"` reads back as the **number** `1991`;
`"abt 1850"` fails to parse and survives as a string. That broke undo permanently for
bare-year dates with the false message "This has changed since that edit."

Fixed in `3a85c43` by a `customType` whose `fromDriver` is identity, applied to all
four jsonb columns. Drizzle's raw `jsonb` is no longer imported anywhere.

**Why 333 tests missed it:** every fixture value in the suite (`'11 May 1923'`,
`'abt 1850'`, `'changed'`) happens to be non-JSON-parseable. The suite was thorough
about *sequences* and blind about *value shapes*. Worth remembering when adding tests.

`media.exif` and `media_tag.bounding_box` got the same fix but are **unexercised** —
no code reads or writes them yet. Phase 2 is where that becomes real.

---

## Test harness facts (verified — don't rediscover)

- Fixture: `seedSullivanFixture()` from `@/lib/fixtures/sullivan`, returns
  `{ tenantId, people: Record<PersonKey, string>, unions: Record<UnionKey, string> }`.
  Ids are `f.people.joseph` — there is **no** `f.josephId` form.
- There is **no** `memberCtx()` helper, and the fixture creates no `app_user` or
  membership. Build ctx in `beforeEach` the way `tests/actions-family.test.ts:19-31`
  does.
- Helpers `adminQuery` / `resetDomainTables` come from `tests/helpers/db`.
- Two revisions that must be distinguishable in history need **separately committed**
  `withTenant` calls (frozen `now()` — see above). Pattern at `tests/undo.test.ts:40`.

---

## Parked follow-ups (none blocking)

- **`collapseRevisionGroups` is opt-in presentation-layer.** Both current renderers
  (`activity/page.tsx`, `HistoryList.tsx`) are fixed, but a third renderer would
  silently reintroduce the N-Undo-buttons defect.
  *(Amendment, 2026-08-11: `HistoryList.tsx` was deleted in `03dc3ad`. One renderer
  now, not two — which makes the "a third renderer" hazard a second-renderer hazard,
  and leaves the structural fix below still worth doing.)* Undo stays atomic and correct — the
  defect is confusing UX, not data loss. Structural fix when next touching that area:
  have `listRecentRevisions` / `listPersonHistory` return collapsed by default and give
  the removal banner a named uncollapsed accessor.
- ~40 lines duplicated between undo's single-field and group paths.
- `findSingleParentUnion` has no `ORDER BY` (unreachable via the current action set).
- Missing tests: ancestor-direction guard termination; `_addParent`'s open-slot
  multi-child branch.
- Duplicate `child_link` rows are possible (no unique index) — audit-dag F8, Minor.
- `unionRepo.updateChild` has no production caller and its comment is stale
  (`repos/unions.ts:51-53`).

## Deferred to the gate itself

- **Live RLS verification against a running DB.** The tenancy audit was static-code
  only.
- **Pre-existing corrupt data.** A code audit cannot find already-committed cycles.
  Prod has zero person records today, so there is nothing to clean — re-check if that
  changes.

## Human-only actions (agent cannot do these)

- Add `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` to the local `.env`.
- Check the Railway backup-service logs: the 07:00 UTC cron was proven end-to-end
  on-platform 2026-08-06, but its first *unattended* fire has not been observed.
- **Start the Resend custom domain now** if phase 1c is anywhere on the horizon — it
  gates inviting relatives and has DNS/vendor lead time that cannot be compressed later.

## Railway notes

- Backup service: autodeploy is **OFF** (GitHub autodeploy churn blocked every cron
  fire). After backup-code changes run `railway up --service backup` manually.
- The backup service builds from `backup.Dockerfile` (PGDG `pg_dump` 18; Railpack's
  postgresql-client was v15 against a v18 server).
- `railway redeploy` does not execute cron start commands. That is normal.

---

## Open proposal (not created — needs explicit approval)

A **global** skill `drizzle-jsonb-double-parse`: node-pg parses jsonb, drizzle parses
again, so any JSON-parseable string silently changes type on read; fix with a
`customType` whose `fromDriver` is identity. It is a library-level gotcha, so it passes
the scope litmus test as global; the project-side residue (`jsonbValue`, which columns)
stays here. Worth writing before phase 2, which adds two more jsonb columns currently
protected only by construction.
