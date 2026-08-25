# Takedown, Branch 1 — the cascade, the read paths, and reversal

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A curator can honour "take me off this tree" as one transaction that suppresses the person AND their contacts AND their membership, that no read path leaks around, that no undo can silently half-reverse, and that only `retractTakedown` can undo.

**Architecture:** One new tenant-scoped table (`takedown`) whose row is the *authority* on takedown state — every guard keys on it, not on a column somewhere else that the cascade itself deletes. One transaction in `src/lib/actions/takedown.ts` mints a `group_id`, threads it through the person and contact writes so retraction knows exactly what this cascade touched, and branches on membership rather than throwing. Four deliberately-unfiltered read paths get a *takedown-aware* exception rather than a blanket liveness filter. The undo refusal lives in `_undoRevision`, the one function every undo surface routes through.

**Tech Stack:** Next.js 16 App Router + Server Actions, drizzle-orm, Postgres (18 prod / 16 local), vitest. No component-test harness — vitest only, no jsdom, no Testing Library, no Playwright.

**Spec:** `docs/superpowers/specs/2026-08-18-takedown-design.md` — read §0 (the corrections table) before §3 or §5. Branch 1 implements §3.1–§3.6, §4.2, §4.4 and the §6.1 tests. It does **not** implement `/privacy`, the consent surface, the `takedown_request` intake row (§3.8), the weekly prune (§5.2), or the purge runbook (§5.3) — those are branches 2 and 3.

---

## Findings that correct the spec — read these first

Four claims in the spec did not survive being read against the code on 2026-08-18, while writing this plan. Each changes a task below. **Amend the spec in Task 13**, in place with dated notes, per house convention. Do not implement from the spec's wording where it conflicts with this section.

**P1. The cascade's revisions do NOT share a `group_id` today, and cannot without a signature change.** §3.1 says `group_id` "is the same `group_id` the cascade's revisions already share." False, in both halves:

- `personRepo.softDelete` (`src/lib/db/repos/person.ts:58`) mints its own with `groupId: crypto.randomUUID()` **inside** the method and returns `void`. The caller cannot learn it or supply it.
- `contactRepo.suppress` (`src/lib/db/repos/contacts.ts:248-252`) passes **no `groupId` at all** — every suppression revision has `group_id = NULL`.

So there is no shared group to key on. Task 2 threads an optional `groupId` through both methods. This is a signature change on two of the fourteen actor-required repo methods, and the compiler is the worklist for it (`tsc` finds every call site).

**P2. `retractTakedown` needs no "was already soft-deleted" column.** §3.1 says the cascade "must also record whether the person was already soft-deleted when it ran." It does not need to: `personRepo.softDelete` already writes `before: { deletedAt, deletedBy }` into the revision (`person.ts:52-57`). Restoring the person means writing that `before` pair back — which is *exactly* correct in both cases, and strictly better than a boolean. A boolean says "they were already removed"; the revision says **when, and by whom**, so retracting a takedown of an already-removed duplicate restores their original removal timestamp instead of inventing a new one or leaving `deleted_by` pointing at the takedown curator. Task 8 uses the revision. No extra column.

**P3. `linkedMemberFor` runs on `db`, not `tx`.** §3.2 step 5 says to resolve `personId → userId` via `linkedMemberFor` (`src/lib/invites/repo.ts:154-160`). That function uses the bare `db` client. It will not see uncommitted state from the cascade's transaction, it is outside the transaction's rollback, and reaching the `db` client from action code cuts against the boundary `_removeMember` documents at `members.ts:43-47`. Task 5 reads `membership` through `tx` directly, the way `_removeMember` does. `membership` carries no RLS policy of its own — it is what *decides* tenancy — so the tenant is pinned in the `where` clause explicitly.

**P4. The contacts read path is already closed.** §3.6's table does not list `contactRepo.listForPerson`, and that is correct — it already gates on `personIsLive` (`contacts.ts:214`), shipped earlier on 2026-08-18. Do not add a takedown check there; it would be dead code. Relatedly, `_listForPersonUnfiltered` (`contacts.ts:231-235`) already filters `isNull(suppressedAt)`, which is what makes the `group_id` set precisely "the contacts this cascade suppressed" and not "every contact they ever had". That property is load-bearing for Task 8 — do not change that filter.

---

## Review corrections, 2026-08-18 — READ BEFORE ANY TASK

Two reviews with deliberately different lenses ran against v1 of this plan: one verified every citation, one attacked the design. **The four findings P1–P4 above all survived.** Much of the rest did not. The plan below is corrected in place; this table records what it said and why it was wrong, per house convention.

**The pattern, stated plainly, because it is the same one the spec was corrected for twice:** everything v1 *read* was right, and much of what it *recalled* was wrong. Function names never opened, signatures assumed, a field name guessed. Treat every bare identifier below as a claim until the compiler agrees.

| # | v1 said | Reality |
|---|---|---|
| R1 | One `group_id` spans the whole cascade — person + contacts + membership. | **Collides with a documented invariant.** `_undoRevisionGroup` (`undo.ts:494-499`) throws for any group spanning more than one `(tableName, recordId)`, written so *"a future write path touching group_id incorrectly must not silently mix fields from different records"*. It also makes the Activity row's representative — and therefore whether its Undo button is offered at all — **non-deterministic per render**, since members share `changed_at` exactly. **Design changed: see "The group scope, revised" below.** |
| R2 | Task 9: "the cascade hard-deletes the membership row, so the invite path reopens." | **False, and it makes spec C3 wrong too — a 13th spec error.** `_sendInvite` (`invites.ts:56-58`) and `loadUsableInvite` (`:210-213`, shared by both accept paths *and* the public `previewInvite`) already refuse any soft-deleted person. Tests 1–3 pass today against unmodified code; test 4 asserts behaviour line 57 refuses, and an implementer satisfying it would **reopen invites for every removed person**. Task 9 rewritten. |
| R3 | Task 8 closes the read paths. | **Three more leak, two on pages a MEMBER visits daily.** `loadPeopleWithDeath` (`profile.ts:315-333`, unfiltered by the partner's `deleted_at` *by explicit comment*) renders the surviving spouse as **"Widowed"** — a fact about the removed person's death. `loadUnionEvents` (`:281-313`) draws her **wedding date and place** on the tree chart via `buildTreeUnions`. And `invites/page.tsx:158` renders her **email address** in the "Sent to" column, to every member, permanently — while the cascade suppresses that identical value out of `contact_method`. New Task 8b. |
| R4 | Live invites: not mentioned. | Spec §3.3 says *"Live invites must be revoked in the same transaction."* v1 implemented it nowhere and did not list it as deferred. Revoking is also **not sufficient** — a revoked invite still renders its row and its email (R3). Now Task 8b. |
| R5 | Task 7 restores `deleted_by` from the cascade's revision. | **Nulls it in exactly the case Task 7 exists for.** `recordRevisions` skips any field whose before equals after (`revisions.ts:39-41`). Same curator removes a duplicate Monday, takes them down Friday → `deleted_by` is unchanged → **no `deleted_by` revision row** → `?? null` restores NULL, recreating the unattributed state `actor.ts` exists to prevent. Falls back to the current column value now, and the test asserts `deleted_by`. |
| R6 | Post-commit session revocation lives inside the `wrapAction` callback. | A transient failure there returns *"Something went wrong — nothing was saved"* (`context.ts:126-128`) **after everything was saved**. The natural retry then hits the unique index and returns the same message, because a raw `23505` is not an `ActionError`. Now caught separately, and `23505` is mapped. |
| R7 | The three membership outcomes. | **`skipped-last-curator` is unreachable.** The actor must be a CURATOR, and the branch requires the target to be a different CURATOR — so two curator rows always exist and `curators <= 1` never fires. Same argument `members.ts:53-56` already makes about its own guard. Branch dropped; the outcome is gone, not merely untested. |
| R8 | Task 10 wires the client to `takedownPersonAction`. | **The actions are not reachable from a client.** `src/lib/actions/*.ts` are not `'use server'`; every client-invocable action goes through a route-local wrapper that **must** call `revalidatePath` or `redirect`, or the mutation succeeds and the page shows stale data (`details/_components/actions.ts:27-35`). v1 listed no wrapper. Now Task 10 Step 0. |
| R9 | 15 test helpers, "if it does not exist use whatever that file exports". | **12 of 15 exist nowhere, and `tests/helpers/fixtures` does not exist at all.** The house convention is a *local* `seed()` per test file (`tests/contact-reveal.test.ts:12-30`). That is unestimated work hidden in a parenthetical. Now Task 0. |
| R10 | `getPersonBundleForDetails` has "exactly one call site". | **Five, across four files** — including `tests/info-rows.test.ts:36` and `tests/profile-queries.test.ts:267,279,286`, which break outright. |
| R11 | Task 1's grant test uses `.rejects.toThrow(/permission denied/)`. | The repo documents that exact matcher as broken: drizzle wraps the pg error, the text lives on `.cause`, and `tests/app-user-grants.test.ts:24-38` defines `messageChain`/`expectRejectsWith` — **local to that file, not exported**, so "copy its helper import" was impossible. |
| R12 | Contact suppression covers "every contact row". | **No lock on the contact write path.** `lockTenantGraph` appears only in `family.ts`, `person.ts`, `undo.ts`. Under READ COMMITTED an `addContactAction` committing mid-cascade leaves a live unsuppressed row on a taken-down person, outside any cascade record, so retraction never touches it either. Unreadable through the app, live plaintext in every dump. |
| R13 | Branch 1 closes the read paths; the unauthenticated oracle is handled by wording. | `invites.ts:212` tells an **unauthenticated stranger** *"That person was removed from the tree"* — confirming both that they exist and that they left, which is exactly what Q4 forbids. v1's Task 9 put its guard *after* that check, so the instruction never fired. One-line fix, and it belongs in branch 1. |
| R14 | Task 8 filters stories by person liveness. | The **write** path is left open: `actions/story.ts:55-56` and `:75-78` gate on `story.deletedAt` but never call `requireLivePerson` (unlike `_addStory` at `:33`), so a memory on a taken-down person stays editable and deletable by its author. |
| R15 | Task 6 covers the undo surface. | Correct — and the reviewer confirmed `_undoRevision` is genuinely the only route. But **spec §6.1 requires an `isUndoOffered` test and v1 dropped it**, and the real guarantee against un-hiding a taken-down person by undoing an *older* revision turns out to be `_undoRevision`'s **staleness check** (`undo.ts:713-718`, `:518-527`) — a backstop v1 was unaware of and tested nowhere. |

### The group scope, revised (supersedes v1's §3.1 reading)

R1 forces a decision. Two options were on the table: extend `isUndoOffered` and `collapseRevisionGroups` to understand multi-record groups, or stop making one. **Take the second** — fighting an invariant that exists to catch precisely this mistake is the wrong side of the argument, and the narrower design is also simpler:

| Rows | Grouping | How retraction finds them |
|---|---|---|
| `person.deleted_at` + `deleted_by` | **One group, as today.** This is the group stored on `takedown.group_id`. | Directly, by that group. |
| `contact_method.suppressed_at` × N | **Ungrouped, exactly as `suppress` writes them today.** | A new `takedown_contact` join table, written by the cascade. |
| `membership` | **Ungrouped, exactly as `_removeMember` writes it today.** | Not restored — retraction never touches membership. |

Consequences, all of them simplifications:

- **`contactRepo.suppress` needs no `groupId` parameter at all.** Task 2 shrinks to `personRepo.softDelete` only, and P1's finding still stands — `softDelete` mints its own and returns void, so the cascade cannot learn it without the parameter.
- **No group ever spans two records**, so `undo.ts:494-499` stays true and `collapseRevisionGroups` renders the removal exactly as an ordinary one does.
- **Retraction becomes explicit rather than inferred.** `takedown_contact` says which contacts this cascade suppressed; it does not have to be reconstructed from a revision log that deliberately redacts its values.
- Task 6's undo guard is unchanged: it already keys on a `person` revision's `groupId`.

## Global Constraints

Copied verbatim from the spec and AGENTS.md. Every task's requirements implicitly include this section.

- **Never run `drizzle-kit push` or `drizzle-kit introspect`** against any database. Only `npm run db:generate` + `npm run db:migrate`, and read the generated SQL before applying it.
- **Removal is suppression or soft delete, never `DELETE`.** The app role has no `DELETE` grant on most tables. The one exception this plan touches is `membership`, which `_removeMember` already hard-deletes (D9).
- **Every write names its author.** All mutating repo methods take a required `actor: Actor`; `recordRevisions` takes a required `changedBy`; every `*Create` type requires `createdBy`. See `src/lib/db/repos/actor.ts`.
- **Permission rules are pure synchronous predicates** in `src/lib/db/queries/`, separate from the actions that throw. Keep that property. A predicate needing a database read is NOT a pure predicate and belongs in a repo or query function instead.
- **RLS is silence, not an error.** A read or write outside `withTenant` matches nothing and does not throw. If a query returns empty when data plainly exists, check the tenant first.
- **The published copy never says "erased" or "deleted forever"** on the default path. Branch 1 ships no public copy, but the confirm dialog and the banner are UI copy and this rule binds them.
- **The `takedown` row is the authority on takedown state.** No guard may key on `membership.linkedPersonId` — the cascade deletes that row (C3).
- **Test the mutation, not the presence.** Every test below names the mutation it must catch. Per `mutation-first-tests`: break the implementation, watch the *named* test go red, restore from a `cp` backup — never `git checkout`.
- **`tsc` catches vacuous tests vitest cannot.** `toThrow(X)` where `X` is an unresolved import matches ANY error. Run `npm run typecheck` before believing a `toThrow`.
- **Lint bar is zero errors.** One known pre-existing warning in `tests/rls-isolation.test.ts` is expected; anything else is yours.
- **The test DB is shared across checkouts.** A red suite may be environmental before it is real — see `docs/superpowers/` history and the memory on this. Confirm against a second run before debugging.

---

## File Structure

**Created:**

| File | Responsibility |
|---|---|
| `drizzle/00NN_takedown.sql` | The `takedown` table, its RLS policy, its column-level UPDATE grant, the partial unique index. Generated by `npm run db:generate`, then hand-extended — generate does not emit RLS. |
| `src/lib/db/repos/takedown.ts` | `takedownRepo`: insert, `liveFor(personId)`, `liveForMany(personIds)`, `retract`. The only place that reads or writes the table. |
| `src/lib/actions/takedown.ts` | `_takedownPerson`, `_retractTakedown`, and their two exported actions. The cascade and its reversal. |
| `tests/takedown-cascade.test.ts` | The cascade: transactional steps, the three membership branches, the SELF contact, the curator gate. |
| `tests/takedown-readpaths.test.ts` | §3.6's four read paths, from a MEMBER viewer. |
| `tests/takedown-undo.test.ts` | The `_undoRevision` refusal and `retractTakedown`. |
| `tests/takedown-invites.test.ts` | The three invite-path hard refusals. |
| `docs/QA-takedown.md` | The client surfaces, which no automated test can reach. Reads "written, not yet run" until someone runs it. |

**Modified:**

| File | Change |
|---|---|
| `src/lib/db/schema.ts` | The `takedown` table definition; add `'takedown'` to `DOMAIN_TABLES`. |
| `src/lib/db/repos/person.ts:38-60` | `softDelete` takes an optional `groupId`. |
| `src/lib/db/repos/contacts.ts:240-253` | `suppress` takes an optional `groupId`. |
| `src/lib/actions/undo.ts:611+` | The takedown refusal, after the `rev` read and before the group fan-out. |
| `src/lib/db/queries/profile.ts:499` | `getPersonBundleForDetails` learns takedown state. |
| `src/lib/db/queries/union.ts:26-38` | `cardFor` omits a taken-down person's name. |
| `src/lib/invites/repo.ts:170-190` | `listWhere` omits a taken-down person's name from the "As" column. |
| `src/lib/db/repos/stories.ts:23-31` | `listForPerson` filters by person liveness. |
| `src/lib/actions/invites.ts` | `_sendInvite`, `acceptInvite`, `acceptOpenInvite` refuse a person under live takedown. |
| `src/app/(authed)/t/[slug]/_components/DangerZone.tsx` | Role gate, the reason branch, the new modal. Its stale undo comment corrected in the same pass. |
| `src/app/(authed)/t/[slug]/person/[id]/details/page.tsx:88-110` | Curator-only under a live takedown; the banner names the takedown and offers retract. |
| `docs/DEFERRALS-single-user.md` | D16's row records the deliberate session-revocation inconsistency. |
| `AGENTS.md` | The trap list gains the `group_id` finding (P1). |

---

## Task 0: The test fixtures (R9)

**Nothing below compiles without this.** `tests/helpers/` holds only `actor.ts`, `db.ts`, `gedcom-parse.ts` — there is no `fixtures` module, and 12 of the 15 helpers v1's tests call exist nowhere. The house convention is a **local `seed()` per test file**: raw `adminQuery` INSERT for the tenant, then repos with `TEST_ACTOR` for the rows. `tests/contact-reveal.test.ts:12-30` is the clean example; `tests/undo.test.ts:22-34` is the one to copy when a real `app_user` and `MemberCtx` are needed.

**Decide first, and say which you chose in the commit message:** follow the per-file convention (four local `seed()` helpers, some duplication), or introduce `tests/helpers/fixtures.ts` and be the first file to do so. The second is defensible — this branch adds four test files that need the same tenant+curator+person+membership shape — but it establishes a convention across a 107-file suite, so it is a decision, not a detail. **Recommended: introduce the module**, because the alternative is the same twelve helpers written four times, and a fixture that drifts between files is how a test comes to assert against a world no other test shares.

Whichever you choose, it must provide: a tenant, a real `app_user` curator with a `MemberCtx` whose `linkedPersonId` is populated, a second MEMBER ctx, a person, a contact at a given visibility, a union, a story, an invite (both `deliver: 'email'` and OPEN), a linked membership, and a session token plus a liveness check. Build them from repos, not raw SQL, wherever a repo exists — a fixture that inserts around `personRepo.create` will not carry the revisions the later tasks assert on.

**Also required, and separate:** the tests in Tasks 5, 6 and 9 call public `*Action(slug, …)` entry points. Those route through `requireMemberAction` → `cookies()` (`context.ts:54-58`) and are unreachable without `vi.mock('next/headers')` **and** `vi.mock('next/cache')` plus a live session token. `tests/union-form-action.test.ts:15-30` is the only file that does this and documents why. Either set that up here or rewrite those tests to call the underscore-prefixed internals directly — **prefer the internals**, since the action wrapper is not what any of those tests is about.

- [ ] **Step 1: Write the fixtures, run one throwaway test that uses every one of them, delete the throwaway, commit.**

---

## Task 1: The `takedown` table

**Files:**
- Modify: `src/lib/db/schema.ts`
- Create: `drizzle/00NN_takedown.sql` (generated, then hand-extended)
- Test: `tests/takedown-cascade.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: the `takedown` drizzle table export, and `verificationMethodEnum`. Columns: `id`, `tenantId`, `personId`, `requestedAt`, `honouredAt`, `recordedBy`, `verificationMethod`, `verificationRef`, `groupId`, `retractedAt`, `retractedBy`.

- [ ] **Step 1: Add the table to `schema.ts`**

Place it after `contactAccess` and before `revision`, matching the file's existing grouping. Note `personId` takes **no `onDelete`** — the default is `NO ACTION`/`RESTRICT`, which §8.3 chose deliberately so the purge runbook must decide about this row rather than cascade it away.

```typescript
export const verificationMethodEnum = pgEnum('verification_method', [
  'KNOWN_TO_CURATOR', 'EMAIL_ON_FILE', 'PHONE_ON_FILE', 'IN_PERSON', 'OTHER',
])

// The authority on "is this person under takedown right now". Every guard in
// the feature keys on THIS row and not on membership.linkedPersonId, because
// the cascade hard-deletes the membership row — so a guard keyed there would
// be destroyed by the very operation it exists to guard (spec C3).
//
// Not append-only, unlike revision and contact_access: retracted_at is the
// house soft-delete idiom, and "under takedown NOW" has to be a plain lookup
// rather than the max() an append-only two-row design would force.
//
// verification_method is an enum and not free text on purpose. It replaced an
// `identity_note text not null` that invited the curator to write down how
// they proved it was really them — new, more sensitive identifying data,
// created by the act of forgetting, kept indefinitely, in the clear in every
// nightly dump. The enum is the proof; verification_ref is a pointer to a
// record held elsewhere under its own retention, never a narrative. The
// length check is what keeps that structural rather than advisory.
export const takedown = pgTable('takedown', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
  honouredAt: timestamp('honoured_at', { withTimezone: true }).notNull().defaultNow(),
  recordedBy: uuid('recorded_by').notNull(),
  verificationMethod: verificationMethodEnum('verification_method').notNull(),
  verificationRef: text('verification_ref'),
  // The cascade's revision group. Retraction reads it to find exactly which
  // contacts THIS cascade suppressed, and _undoRevision reads it to refuse an
  // undo of the removal. See repos/person.ts and repos/contacts.ts, whose
  // groupId parameters exist only to make this column meaningful.
  groupId: uuid('group_id').notNull(),
  retractedAt: timestamp('retracted_at', { withTimezone: true }),
  retractedBy: uuid('retracted_by'),
}, (t) => [
  index('takedown_tenant_person_idx').on(t.tenantId, t.personId),
])
```

⚠ **REVISED per R1.** The same migration also creates `takedown_contact`, the join table that replaced the cross-record `group_id`:

```typescript
// Which contact rows THIS cascade suppressed. Replaces v1's plan to infer them
// from a shared revision group_id — that design made one group span person,
// contact_method and membership, which _undoRevisionGroup (undo.ts:494-499)
// explicitly throws on and which made the Activity row's Undo button
// non-deterministic (R1).
//
// Explicit beats inferred here for a second reason: contact revisions are
// written with redact: true, so their values are NULL. Reconstructing "what did
// we suppress" from a log that deliberately forgets is the wrong direction.
export const takedownContact = pgTable('takedown_contact', {
  takedownId: uuid('takedown_id').notNull().references(() => takedown.id),
  contactId: uuid('contact_id').notNull().references(() => contactMethod.id),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
}, (t) => [primaryKey({ columns: [t.takedownId, t.contactId] })])
```

It needs the same RLS block and the same `DOMAIN_TABLES` entry as `takedown`. It needs **no** column-level grant narrowing: the app never updates it, only inserts and reads, and retraction leaves the rows in place as the record of what was reversed.

- [ ] **Step 2: Add `'takedown'` and `'takedown_contact'` to `DOMAIN_TABLES`**

Find the `DOMAIN_TABLES` export in `schema.ts` and add `'takedown'`. **This is not cosmetic.** `tests/helpers`'s `resetDomainTables()` truncates exactly that list between tests; a table missing from it leaks rows across test files, and the failure surfaces as an unrelated test failing on a duplicate.

- [ ] **Step 3: Generate the migration**

```bash
npm run db:generate
```

Read the emitted SQL before doing anything else. It must contain `CREATE TYPE "public"."verification_method"`, `CREATE TABLE "takedown"`, two FK constraints and one index — and **nothing else**. If it contains any `DROP TYPE` or any statement touching `sex_at_birth`, stop: that is the enum-order drift AGENTS.md warns about, and it means `drizzle-kit` was pointed at a database rather than the schema file.

- [ ] **Step 4: Hand-extend the migration with RLS, the grant and the partial unique index**

`db:generate` does not emit RLS, grants or partial indexes. Append to the generated file, following `drizzle/0012_contact_access.sql` for the RLS block and `drizzle/0015_app_user_column_grants.sql` for the column-grant idiom:

```sql
--> statement-breakpoint
-- RLS, matching the pattern every domain table got in 0001_rls.sql. NULLIF
-- guards a pooled connection whose transaction-local app.tenant_id was set and
-- released: current_setting(..., true) then returns '' and ''::uuid raises
-- instead of comparing false.
ALTER TABLE "takedown" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "takedown" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "takedown"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- One LIVE takedown per person. Partial, so a retracted takedown does not
-- block a later one: someone may ask to be removed, change their mind, and
-- ask again. drizzle-kit does not emit partial indexes, so this is hand-written.
CREATE UNIQUE INDEX takedown_one_live_per_person
  ON "takedown" (tenant_id, person_id) WHERE retracted_at IS NULL;--> statement-breakpoint

-- verification_ref points at a record held elsewhere — a ticket id, a message
-- id, a date. The length bound is what stops it becoming the free-text
-- identity_note the spec withdrew in §8.3: a curator CAN still type prose into
-- a 100-character box, but not the licence-photo narrative the field exists to
-- prevent, and the constraint makes the intent enforceable rather than a
-- comment nobody reads.
ALTER TABLE "takedown" ADD CONSTRAINT takedown_ref_is_a_reference
  CHECK (verification_ref IS NULL OR length(verification_ref) <= 100);--> statement-breakpoint

-- Column-level UPDATE, replacing the table-level grant, exactly as 0015 did for
-- app_user. Order matters and is not amendable: a table-level grant authorises
-- every column including future ones, and a column-level REVOKE cannot subtract
-- from it — the privilege check succeeds on the table ACL before column ACLs are
-- consulted. So the table grant goes first and is replaced, not narrowed.
--
-- The effect: retraction is the ONLY mutation the app can make to a takedown
-- row. It cannot rewrite requested_at, cannot change the verification method
-- after the fact, and cannot re-point group_id at a different cascade.
REVOKE UPDATE ON "takedown" FROM app_rw;--> statement-breakpoint
GRANT UPDATE (retracted_at, retracted_by) ON "takedown" TO app_rw;
```

- [ ] **Step 5: Re-close the grant in `bootstrap-db.ts`**

`scripts/bootstrap-db.ts` runs `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` on every run, and `tests/vitest.globalSetup.ts` runs bootstrap before every `npm test` — so it re-opens what Step 4 closes, and the grant test below would pass locally and mean nothing. Find where `0015`'s `app_user` re-close lives in that script and add the `takedown` pair beside it, in the same shape. `0015`'s own header calls this out as part of the change and not a follow-up; the same applies here.

- [ ] **Step 6: Write the failing test**

In `tests/takedown-cascade.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedTenantWithCurator } from './helpers/fixtures'

describe('takedown table', () => {
  beforeEach(resetDomainTables)

  it('permits only one live takedown per person, and allows a second after retraction', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const insert = () => adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'KNOWN_TO_CURATOR', gen_random_uuid())
       RETURNING id`,
      [tenantId, personId, curatorId],
    )

    const { rows: [first] } = await insert()
    await expect(insert()).rejects.toThrow(/takedown_one_live_per_person/)

    await adminQuery(`UPDATE takedown SET retracted_at = now() WHERE id = $1`, [first.id])
    await expect(insert()).resolves.toBeDefined()
  })

  it('refuses a verification_ref long enough to be a narrative', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    await expect(adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method,
          verification_ref, group_id)
       VALUES ($1, $2, now(), $3, 'OTHER', $4, gen_random_uuid())`,
      [tenantId, personId, curatorId, 'x'.repeat(101)],
    )).rejects.toThrow(/takedown_ref_is_a_reference/)
  })

  it('lets app_rw update only retracted_at and retracted_by', async () => {
    // app_rw, not admin: the grant is the subject, so the owner connection
    // would pass this test with the grant wide open.
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const { rows: [row] } = await adminQuery(
      `INSERT INTO takedown
         (tenant_id, person_id, requested_at, recorded_by, verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'KNOWN_TO_CURATOR', gen_random_uuid())
       RETURNING id`,
      [tenantId, personId, curatorId],
    )
    // NOT .rejects.toThrow(/permission denied/) — R11. Drizzle wraps the pg
    // error in a DrizzleQueryError whose own message is only "Failed query: …";
    // the Postgres text lives on .cause, so the bare matcher fails even when
    // the statement was refused for exactly the right reason.
    // tests/app-user-grants.test.ts:24-38 documents this and defines
    // messageChain/expectRejectsWith — but they are LOCAL to that file and not
    // exported, so copy them (or lift them into tests/helpers/db.ts as part of
    // Task 0, which is the better move now that a second file needs them).
    await expectRejectsWith(
      () => appRwQuery(`UPDATE takedown SET requested_at = now() WHERE id = $1`, [row.id]),
      /permission denied/,
    )
    await expect(appRwQuery(
      `UPDATE takedown SET retracted_at = now() WHERE id = $1`, [row.id],
    )).resolves.toBeDefined()
  })
})
```

Use the existing app-role query helper rather than inventing `appRwQuery` — `tests/app-user-grants.test.ts` already exercises exactly this shape for `0015`; copy its helper import and its `permission denied` matcher rather than writing a second one. If `seedTenantWithCurator` does not exist in `tests/helpers/fixtures`, use whatever that file already exports for the same purpose; do not add a second seeding helper.

- [ ] **Step 7: Run the test to verify it fails**

```bash
npm test -- tests/takedown-cascade.test.ts
```

Expected: FAIL with `relation "takedown" does not exist`. **That message means the migration has not been applied to the test database, which is the expected failure here.** Do not read it as the AGENTS.md `railway`-vs-`familytree` trap — that trap is about production. Confirm you are looking at the local test DB before concluding anything.

- [ ] **Step 8: Apply the migration**

```bash
npm run db:migrate
```

- [ ] **Step 9: Run the test to verify it passes**

```bash
npm test -- tests/takedown-cascade.test.ts
```

Expected: PASS, all three.

- [ ] **Step 10: Falsify each of the three**

One at a time, from a `cp` backup of the migration — never `git checkout`:

1. Drop `WHERE retracted_at IS NULL` from the unique index → the "allows a second after retraction" half must fail.
2. Raise the length bound to 100000 → the narrative test must fail.
3. Remove the `REVOKE`/`GRANT` pair → the grant test must fail. **Also re-run with the `bootstrap-db.ts` re-close removed** — if the test still passes, Step 5 was not effective and the grant is open in every fresh test database.

Restore from the backup after each. A green suite here without step 3's second half is the exact shape of failure `0015`'s header describes.

- [ ] **Step 11: Commit**

```bash
git add src/lib/db/schema.ts drizzle/ scripts/bootstrap-db.ts tests/takedown-cascade.test.ts
git commit -m "feat(takedown): the takedown table, its RLS, and a grant that permits only retraction"
```

---

## Task 2: Thread `groupId` through `softDelete` (only)

⚠ **REVISED per R1 — this task halved.** v1 threaded a group through `contactRepo.suppress` too, so one group would span `person`, `contact_method` and `membership`. `_undoRevisionGroup` (`undo.ts:494-499`) throws on exactly that. **Do not touch `contactRepo.suppress`.** Its revisions stay ungrouped, as today; `takedown_contact` records which ones the cascade suppressed. Delete the two `suppress`-related tests below and the `contacts.ts` step; keep everything about `personRepo.softDelete`, whose finding (P1) is unaffected — it still mints its own group internally and returns void, so the cascade cannot learn it without the parameter.

The finding P1 above: the cascade's revisions share no group today. Without this task, `takedown.group_id` points at nothing and both retraction and the undo refusal are unimplementable.

**Files:**
- Modify: `src/lib/db/repos/person.ts:38-60`
- Modify: `src/lib/db/repos/contacts.ts:240-253`
- Test: `tests/takedown-cascade.test.ts`

**Interfaces:**
- Consumes: `Actor` from `src/lib/db/repos/actor.ts`.
- Produces: `personRepo.softDelete(tx, id, actor, groupId?)` and `contactRepo.suppress(tx, id, actor, groupId?)`. Both keep `Promise<void>`. When `groupId` is omitted, behaviour is byte-identical to today — `softDelete` still mints its own, `suppress` still writes an ungrouped revision.

- [ ] **Step 1: Write the failing test**

Append to `tests/takedown-cascade.test.ts`:

```typescript
describe('groupId threading', () => {
  beforeEach(resetDomainTables)

  it('tags the person and contact revisions with the caller’s group when given one', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const contactId = await seedContact(tenantId, personId, curatorId)
    const group = crypto.randomUUID()

    await withTenant(tenantId, async (tx) => {
      await personRepo.softDelete(tx, personId, curatorId, group)
      await contactRepo.suppress(tx, contactId, curatorId, group)
    })

    const { rows } = await adminQuery(
      `SELECT table_name, field FROM revision WHERE group_id = $1 ORDER BY table_name, field`,
      [group],
    )
    // deleted_at + deleted_by from the person, suppressed_at from the contact.
    expect(rows).toEqual([
      { table_name: 'contact_method', field: 'suppressed_at' },
      { table_name: 'person', field: 'deleted_at' },
      { table_name: 'person', field: 'deleted_by' },
    ])
  })

  it('still groups the person pair by itself when no group is given', async () => {
    // The pre-existing invariant: deleted_at and deleted_by must move together
    // on undo, so softDelete mints its own group when the caller supplies none.
    // A refactor that made groupId required-and-forwarded would silently drop
    // this, and every ordinary "Remove this person" would stop being undoable
    // as a pair.
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, personId, curatorId))

    const { rows } = await adminQuery(
      `SELECT group_id, field FROM revision WHERE table_name = 'person' AND record_id = $1`,
      [personId],
    )
    expect(rows).toHaveLength(2)
    expect(rows[0].group_id).not.toBeNull()
    expect(rows[0].group_id).toBe(rows[1].group_id)
  })

  it('leaves an ungrouped suppression ungrouped when no group is given', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const contactId = await seedContact(tenantId, personId, curatorId)
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, contactId, curatorId))

    const { rows: [row] } = await adminQuery(
      `SELECT group_id FROM revision WHERE table_name = 'contact_method' AND record_id = $1`,
      [contactId],
    )
    expect(row.group_id).toBeNull()
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-cascade.test.ts -t "groupId threading"
```

Expected: the first test FAILS — `softDelete` accepts no fourth argument, so TypeScript rejects it. Run `npm run typecheck` too and confirm the error names the arity, not something else.

- [ ] **Step 3: Thread it through `personRepo.softDelete`**

In `src/lib/db/repos/person.ts`, change the signature and the one `groupId:` line. Keep the existing comment above `recordRevisions` — it explains why the pair is grouped at all — and add to it:

```typescript
  // `groupId` is optional and defaults to a fresh one. A caller supplies it
  // only when this removal is one step of a larger atomic operation whose
  // other steps must be recognisable as the same act: the takedown cascade
  // passes the group it also stores on takedown.group_id, which is what lets
  // retraction find exactly these revisions and what lets _undoRevision refuse
  // an undo of this removal. Ordinary removals pass nothing and are unchanged.
  async softDelete(tx: TenantTx, id: string, actor: Actor, groupId?: string): Promise<void> {
```

and at the `recordRevisions` call:

```typescript
      ...attribution(actor), groupId: groupId ?? crypto.randomUUID(),
```

- [ ] **Step 4: Thread it through `contactRepo.suppress`**

In `src/lib/db/repos/contacts.ts`:

```typescript
  // See personRepo.softDelete on the optional groupId. Here it matters for a
  // second reason: contact revisions are written with redact: true, so their
  // old_value is NULL and undo can never restore them. The group is therefore
  // the ONLY record of which contacts a given cascade suppressed — there is no
  // shared timestamp to reverse by, because this method stamps new Date() per
  // row and is idempotent, so an already-suppressed row writes nothing at all.
  async suppress(tx: TenantTx, id: string, actor: Actor, groupId?: string): Promise<void> {
```

and at its `recordRevisions` call, add `groupId,` alongside `redact: true`. Pass it through undefined-as-is — do **not** mint a fallback here. An ungrouped suppression is the current and correct behaviour for the ordinary contact-removal path, and the third test above is what holds that.

- [ ] **Step 5: Run the tests to verify they pass**

```bash
npm test -- tests/takedown-cascade.test.ts && npm run typecheck
```

Expected: PASS, and typecheck clean.

- [ ] **Step 6: Falsify**

From a `cp` backup: change `groupId ?? crypto.randomUUID()` to `crypto.randomUUID()` in `person.ts`. The first test must go red. Then change it to `groupId` alone (dropping the fallback) — the *second* test must go red. Both directions matter: the first is the feature, the second is the invariant the feature must not break. Restore.

- [ ] **Step 7: Run the full suite**

```bash
npm test
```

Expected: 1168 tests / 107 files plus the new ones, all passing. An optional parameter added to the end of a signature breaks no call site, so any failure here is real and not arity churn.

- [ ] **Step 8: Commit**

```bash
git add src/lib/db/repos/person.ts src/lib/db/repos/contacts.ts tests/takedown-cascade.test.ts
git commit -m "feat(takedown): softDelete and suppress accept a caller's revision group

The spec assumed the cascade's revisions already shared a group_id. They do
not: softDelete minted its own internally and returned void, and suppress
wrote group_id NULL. Without a shared group there is nothing for
takedown.group_id to point at, so neither retraction nor the undo refusal is
implementable. Both stay byte-identical when no group is passed."
```

---

## Task 3: `takedownRepo`

**Files:**
- Create: `src/lib/db/repos/takedown.ts`
- Test: `tests/takedown-cascade.test.ts`

**Interfaces:**
- Consumes: `takedown` from `schema.ts`; `TenantTx`; `Actor`.
- Produces:
  - `takedownRepo.record(tx, input): Promise<Takedown>` where `input` is `{ tenantId, personId, requestedAt, verificationMethod, verificationRef, groupId, recordedBy: Actor }`
  - `takedownRepo.liveFor(tx, personId): Promise<Takedown | undefined>`
  - `takedownRepo.liveForMany(tx, personIds): Promise<Set<string>>` — the person ids under live takedown
  - `takedownRepo.retract(tx, id, actor): Promise<void>`
  - `export type Takedown = typeof takedown.$inferSelect`

- [ ] **Step 1: Write the failing test**

```typescript
describe('takedownRepo', () => {
  beforeEach(resetDomainTables)

  it('liveFor finds a live row and stops finding it once retracted', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const row = await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date('2026-08-01'),
      verificationMethod: 'KNOWN_TO_CURATOR', verificationRef: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveFor(tx, personId)))
      .toMatchObject({ id: row.id })

    await withTenant(tenantId, (tx) => takedownRepo.retract(tx, row.id, curatorId))

    expect(await withTenant(tenantId, (tx) => takedownRepo.liveFor(tx, personId)))
      .toBeUndefined()
  })

  it('liveForMany returns only the ids under live takedown', async () => {
    const { tenantId, personId, curatorId } = await seedTenantWithCurator()
    const other = await seedPerson(tenantId, curatorId)
    await withTenant(tenantId, (tx) => takedownRepo.record(tx, {
      tenantId, personId, requestedAt: new Date(),
      verificationMethod: 'IN_PERSON', verificationRef: null,
      groupId: crypto.randomUUID(), recordedBy: curatorId,
    }))

    const live = await withTenant(tenantId, (tx) =>
      takedownRepo.liveForMany(tx, [personId, other]))
    expect(live).toEqual(new Set([personId]))
  })

  it('is invisible from another tenant', async () => {
    // RLS is silence, not an error: the wrong tenant sees zero rows and no
    // throw. A liveFor that leaked would make every guard in this feature
    // read another tree's takedowns, which is the one thing Q6 rules out.
    const a = await seedTenantWithCurator()
    const b = await seedTenantWithCurator()
    await withTenant(a.tenantId, (tx) => takedownRepo.record(tx, {
      tenantId: a.tenantId, personId: a.personId, requestedAt: new Date(),
      verificationMethod: 'OTHER', verificationRef: 'ticket-14',
      groupId: crypto.randomUUID(), recordedBy: a.curatorId,
    }))
    expect(await withTenant(b.tenantId, (tx) => takedownRepo.liveFor(tx, a.personId)))
      .toBeUndefined()
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-cascade.test.ts -t "takedownRepo"
```

Expected: FAIL, module not found.

- [ ] **Step 3: Write the repo**

```typescript
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { takedown } from '@/lib/db/schema'
import type { TenantTx } from '@/lib/db/tenant'
import { type Actor, actorId } from './actor'

export type Takedown = typeof takedown.$inferSelect

export type RecordTakedownInput = {
  tenantId: string
  personId: string
  requestedAt: Date
  verificationMethod: Takedown['verificationMethod']
  verificationRef: string | null
  groupId: string
  recordedBy: Actor
}

/** The takedown record. Every guard in the feature reads through here.
 *
 *  No revision is written for any method on this repo, matching
 *  personRepo.create and its siblings: recordRevisions diffs a before/after
 *  pair and an insert has no before. Retraction is the one mutation, and it is
 *  recorded on the takedown row itself (retracted_at, retracted_by) rather
 *  than in `revision` — putting it in `revision` would give it an Undo button
 *  in the Activity feed, and "undo a retraction" is exactly the half-reversal
 *  §3.5 exists to make impossible. */
export const takedownRepo = {
  async record(tx: TenantTx, input: RecordTakedownInput): Promise<Takedown> {
    const [row] = await tx.insert(takedown).values({
      tenantId: input.tenantId,
      personId: input.personId,
      requestedAt: input.requestedAt,
      verificationMethod: input.verificationMethod,
      verificationRef: input.verificationRef,
      groupId: input.groupId,
      recordedBy: actorId(input.recordedBy),
    }).returning()
    return row
  },

  /** The live takedown for this person, if any. RLS on `tx` is what scopes it
   *  to the tenant — there is no tenant term in the where clause and there
   *  must not be one, or a caller could pass a tenant it does not hold. */
  async liveFor(tx: TenantTx, personId: string): Promise<Takedown | undefined> {
    const [row] = await tx.select().from(takedown).where(and(
      eq(takedown.personId, personId),
      isNull(takedown.retractedAt),
    ))
    return row
  },

  /** The subset of `personIds` under live takedown.
   *
   *  A set rather than N calls to liveFor: the read paths in §3.6 filter
   *  lists, and a per-row lookup there is a query per person on a page that
   *  already renders a whole tree. Returns an empty set for an empty input
   *  without touching the database — inArray with an empty list is a SQL
   *  error in some drivers and an accidental full scan in others. */
  async liveForMany(tx: TenantTx, personIds: string[]): Promise<Set<string>> {
    if (personIds.length === 0) return new Set()
    const rows = await tx.select({ personId: takedown.personId }).from(takedown).where(and(
      inArray(takedown.personId, personIds),
      isNull(takedown.retractedAt),
    ))
    return new Set(rows.map((r) => r.personId))
  },

  /** The contact ids this cascade suppressed. Written once, never updated. */
  async recordContacts(
    tx: TenantTx, takedownId: string, tenantId: string, contactIds: string[],
  ): Promise<void> {
    if (contactIds.length === 0) return
    await tx.insert(takedownContact).values(
      contactIds.map((contactId) => ({ takedownId, contactId, tenantId })),
    )
  },

  async contactsFor(tx: TenantTx, takedownId: string): Promise<string[]> {
    const rows = await tx.select({ contactId: takedownContact.contactId })
      .from(takedownContact).where(eq(takedownContact.takedownId, takedownId))
    return rows.map((r) => r.contactId)
  },

  /** Sets retracted_at/retracted_by. These are the ONLY two columns app_rw may
   *  update on this table (see the migration's column grant), so an attempt to
   *  rewrite requested_at or verification_method here fails at the database
   *  rather than being caught by review. */
  async retract(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    await tx.update(takedown)
      .set({ retractedAt: new Date(), retractedBy: actorId(actor) })
      .where(eq(takedown.id, id))
  },
}
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/takedown-cascade.test.ts -t "takedownRepo" && npm run typecheck
```

- [ ] **Step 5: Falsify**

From a `cp` backup, drop `isNull(takedown.retractedAt)` from `liveFor` → the retraction half of the first test must go red. Then drop it from `liveForMany` → the second test still passes (nothing is retracted there), which tells you the second test does not cover that clause. **Add a retracted row to the `liveForMany` fixture so it does.** Restore.

- [ ] **Step 6: Commit**

```bash
git add src/lib/db/repos/takedown.ts tests/takedown-cascade.test.ts
git commit -m "feat(takedown): takedownRepo, the single reader of takedown state"
```

---

## Task 4: The cascade — person and contacts

The transactional core, without the membership branch. Split from Task 5 because a reviewer can reject the membership branching while accepting this, and because this half must commit even when the membership half is skipped — which is the rule the whole cascade turns on.

**Files:**
- Create: `src/lib/actions/takedown.ts`
- Test: `tests/takedown-cascade.test.ts`

**Interfaces:**
- Consumes: `MemberCtx`, `TenantTx`, `ActionError`, `runInTenant`, `wrapAction` from `src/lib/actions/context.ts`; `lockTenantGraph`; `personRepo`, `contactRepo`, `takedownRepo`.
- Produces: `_takedownPerson(ctx, tx, input): Promise<TakedownResult>` and `takedownPersonAction(slug, input)`. Types:

```typescript
export type TakedownPersonInput = {
  personId: string
  requestedAt: Date
  verificationMethod: Takedown['verificationMethod']
  verificationRef?: string | null
}
export type TakedownResult = {
  personId: string
  contactsSuppressed: number
  membership: 'none' | 'removed' | 'skipped-self'
  note: string | null   // the curator-facing sentence for a skipped case
}
```

- [ ] **Step 1: Write the failing test**

```typescript
describe('takedown cascade', () => {
  beforeEach(resetDomainTables)

  it('suppresses the person and every one of their contacts in one transaction', async () => {
    // The mutation this catches: the contact-suppression step dropped. It is
    // silent otherwise — the person page 404s either way and nothing visible
    // changes — which is exactly the gap that made "removed" leave a phone
    // number decryptable by any curator holding an id (D5).
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    const a = await seedContact(tenantId, personId, curatorId, 'MEMBERS')
    const b = await seedContact(tenantId, personId, curatorId, 'CURATORS')

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date('2026-08-01'),
      verificationMethod: 'KNOWN_TO_CURATOR',
    }))

    expect(result.contactsSuppressed).toBe(2)
    const { rows } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = ANY($1)`, [[a, b]],
    )
    expect(rows.every((r) => r.suppressed_at !== null)).toBe(true)
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId],
    )
    expect(p.deleted_at).not.toBeNull()
  })

  it('suppresses a SELF contact the acting curator may not read', async () => {
    // The mutation this catches: swapping _listForPersonUnfiltered for
    // listForPerson. The private contacts are the ones most likely to BE the
    // reason for the request, so leaving them live fails the feature for
    // precisely the people it exists for.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    const self = await seedContact(tenantId, personId, curatorId, 'SELF')

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'IN_PERSON',
    }))

    const { rows: [row] } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = $1`, [self],
    )
    expect(row.suppressed_at).not.toBeNull()
  })

  it('tags the person and contact revisions with the group stored on the takedown row', async () => {
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await seedContact(tenantId, personId, curatorId)

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))

    const { rows: [t] } = await adminQuery(
      `SELECT group_id FROM takedown WHERE person_id = $1`, [personId])
    const { rows } = await adminQuery(
      `SELECT DISTINCT table_name FROM revision WHERE group_id = $1 ORDER BY table_name`,
      [t.group_id],
    )
    expect(rows.map((r) => r.table_name)).toEqual(['contact_method', 'person'])
  })

  it('refuses a MEMBER', async () => {
    // The mutation this catches: the gate removed, letting any member complete
    // a takedown. D1 leaves person.ts and family.ts with no role checks at
    // all, so "the surface is member-reachable" is the default here, not the
    // exception.
    const { tenantId, personId, memberCtx } = await seedTenantWithMember()
    await expect(withTenant(tenantId, (tx) => _takedownPerson(memberCtx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))).rejects.toThrow(ActionError)
  })

  it('rolls the person suppression back when the takedown insert fails', async () => {
    // One transaction, not two writes that happen to be adjacent. A person
    // suppressed with no takedown row is the worst state available: removed
    // from the tree, with every guard in the feature reading "not under
    // takedown" and the read paths therefore still showing their name.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await adminQuery(
      `INSERT INTO takedown (tenant_id, person_id, requested_at, recorded_by,
                             verification_method, group_id)
       VALUES ($1, $2, now(), $3, 'OTHER', gen_random_uuid())`,
      [tenantId, personId, curatorId],
    )

    await expect(withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))).rejects.toThrow()

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).toBeNull()
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-cascade.test.ts -t "takedown cascade"
```

Expected: FAIL, `_takedownPerson` not found. Then run `npm run typecheck` and confirm the `ActionError` import in the MEMBER test resolves — an unresolved import there makes `rejects.toThrow(ActionError)` match *any* error, including "module not found", and the test would pass while asserting nothing.

- [ ] **Step 3: Write the action**

```typescript
import crypto from 'node:crypto'
import { ActionError, type ActionResult, type MemberCtx } from './context'
import { runInTenant, wrapAction } from './context'
import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos/person'
import { contactRepo } from '@/lib/db/repos/contacts'
import { takedownRepo, type Takedown } from '@/lib/db/repos/takedown'

export type TakedownPersonInput = {
  personId: string
  requestedAt: Date
  verificationMethod: Takedown['verificationMethod']
  verificationRef?: string | null
}

export type TakedownResult = {
  personId: string
  contactsSuppressed: number
  membership: 'none' | 'removed' | 'skipped-self'
  note: string | null
}

/** Honour a request to be taken off this tree.
 *
 *  ONE transaction covering person + contacts + takedown row + membership.
 *  The membership step is conditional (Task 5) but everything here is not:
 *  the rule is that the person and contact suppression ALWAYS commits, and
 *  the result names what was not done. A cascade that threw on the membership
 *  step would roll back the suppression for roughly 29 of 32 production
 *  people, because most people in a family tree hold no account at all.
 *
 *  Deliberately NOT reusing _removeMember's body: it throws for a non-member
 *  (members.ts:51), which is the common path here rather than an error. */
async function _takedownPerson(
  ctx: MemberCtx, tx: TenantTx, input: TakedownPersonInput,
): Promise<TakedownResult> {
  // First statement, before any read and long before any write — the same
  // ordering _undoRevision uses and for the same reason: a refused member must
  // not move a row even inside a transaction that would later roll back.
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can remove someone at their own request.')
  }

  // person.deleted_at is a graph-relevant column, so this takes the same
  // per-tenant lock _softDeletePerson and undo already take. See that
  // function's comment for why the invariant is worth holding even where the
  // race is currently benign.
  await lockTenantGraph(tx, ctx.tenantId)

  // One group for the whole cascade. It goes on the takedown row AND on every
  // revision the cascade writes, which is what makes retraction able to find
  // exactly these contacts and what makes _undoRevision able to recognise this
  // removal. Minted here rather than inside a repo because it has to span two
  // repos and a table.
  const groupId = crypto.randomUUID()

  await personRepo.softDelete(tx, input.personId, ctx.user.id, groupId)

  // UNFILTERED, and that is load-bearing. A curator may not be permitted to
  // READ a SELF contact but must still be able to suppress it — D4's shape,
  // and here it is the correct behaviour rather than a deferral. The method
  // already excludes rows suppressed earlier, which is what makes this
  // cascade's group mean "the contacts THIS takedown suppressed" and not
  // "every contact they ever had" (spec C8).
  const contacts = await contactRepo._listForPersonUnfiltered(tx, input.personId)
  for (const c of contacts) {
    // No groupId — R1. Contact revisions stay ungrouped, as they are today.
    await contactRepo.suppress(tx, c.id, ctx.user.id)
  }

  // R12: the contact WRITE path takes no tenant lock — lockTenantGraph appears
  // only in family.ts, person.ts and undo.ts. Under READ COMMITTED an
  // addContactAction committing between the read above and this commit leaves a
  // live, unsuppressed row on a taken-down person, outside takedown_contact so
  // retraction never touches it either. Unreadable through the app (listForPerson
  // and reveal both gate on personIsLive) but live plaintext in every nightly
  // dump — the exact gap §2.6 exists to close.
  //
  // Fix it properly by taking the graph lock in the contact-write actions. The
  // cheap mitigation, if that is deferred, is to re-list and suppress once more
  // immediately before recording — say which you did, and if you deferred the
  // real fix, open a follow-up rather than leaving this comment as the record.

  const row = await takedownRepo.record(tx, {
    tenantId: ctx.tenantId,
    personId: input.personId,
    requestedAt: input.requestedAt,
    verificationMethod: input.verificationMethod,
    verificationRef: input.verificationRef ?? null,
    groupId,
    recordedBy: ctx.user.id,
  })

  // The record of what this cascade suppressed (R1). Explicit, not inferred
  // from a revision log that redacts its own values.
  await takedownRepo.recordContacts(tx, row.id, ctx.tenantId, contacts.map((c) => c.id))

  return {
    personId: input.personId,
    contactsSuppressed: contacts.length,
    membership: 'none',
    note: null,
  }
}

export async function takedownPersonAction(
  slug: string, input: TakedownPersonInput,
): Promise<ActionResult<TakedownResult>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _takedownPerson(ctx, tx, input)))
}
```

Export `_takedownPerson` for the tests if that is how neighbouring action modules do it — check `src/lib/actions/person.ts` and match it exactly rather than inventing a second convention.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/takedown-cascade.test.ts && npm run typecheck
```

- [ ] **Step 5: Falsify each of the five**

From a `cp` backup, one at a time, restoring after each:

1. Delete the `for (const c of contacts)` loop → test 1 red.
2. Swap `_listForPersonUnfiltered` for `listForPerson` with the curator as viewer → test 2 red (test 1 stays green, which is the point of having both).
3. Pass no `groupId` to `suppress` → test 3 red.
4. Remove the role gate → test 4 red.
5. Move `takedownRepo.record` above `personRepo.softDelete` → test 5 stays green. **That is a gap, not a pass:** it means the rollback test only proves ordering, not atomicity. Instead falsify it by wrapping the `record` call in its own `withTenant` — the person suppression must then survive the failure and the test must go red.

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/takedown.ts tests/takedown-cascade.test.ts
git commit -m "feat(takedown): the cascade suppresses the person and every contact as one transaction"
```

---

## Task 5: The membership branch and conditional session revocation

**Files:**
- Modify: `src/lib/actions/takedown.ts`
- Test: `tests/takedown-cascade.test.ts`

**Interfaces:**
- Consumes: `membership` from `schema.ts`; `revokeAllSessions` from `src/lib/auth/sessions.ts`; `recordRevisions`.
- Produces: `_takedownPerson` now returns a populated `membership` and `note`. No signature change.

- [ ] **Step 1: Write the failing test**

```typescript
describe('takedown membership branch', () => {
  beforeEach(resetDomainTables)

  it('is a no-op, not an error, for a person with no account', async () => {
    // The mutation this catches: reusing _removeMember wholesale. It throws
    // "That person is not a member of this tree" for a non-member, which would
    // roll back the whole cascade for roughly 29 of 32 production people —
    // making the ordinary path the broken one.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await seedContact(tenantId, personId, ctx.user.id)

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))

    expect(result.membership).toBe('none')
    expect(result.contactsSuppressed).toBe(1)
  })

  it('removes the membership of a linked member who is not the actor', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(tenantId, ctx.user.id)

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))

    expect(result.membership).toBe('removed')
    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, userId])
    expect(rows).toHaveLength(0)
  })

  it('suppresses the record but keeps access when a curator takes down their own record', async () => {
    // The likely real request: "I don't want my details in this tree, but I'll
    // keep running it for the family." _removeMember refuses self-removal
    // outright (members.ts:37-41), so reusing it here would refuse the whole
    // takedown. The suppression must still commit, and the result must SAY the
    // access remains — a skip the curator is not told about is a silent one.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const selfPersonId = ctx.linkedPersonId!

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: selfPersonId, requestedAt: new Date(), verificationMethod: 'IN_PERSON',
    }))

    expect(result.membership).toBe('skipped-self')
    expect(result.note).toMatch(/still have curator access/i)
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [selfPersonId])
    expect(p.deleted_at).not.toBeNull()
    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, ctx.user.id])
    expect(rows).toHaveLength(1)
  })

  it('keeps the last curator’s access and says so', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { personId } = await seedLinkedCurator(tenantId, ctx.user.id)
    await adminQuery(
      `DELETE FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, ctx.user.id])
    // ctx is now a curator whose own membership is gone; re-seed a second
    // curator so the ACTOR is valid and the TARGET is the only other one.
    // Adjust this fixture to whatever seedLinkedCurator makes natural — the
    // assertion is what matters, not the shape of the setup.

    const result = await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    expect(result.membership).toBe('skipped-last-curator')
    expect(result.note).toMatch(/appoint another curator/i)
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-cascade.test.ts -t "takedown membership"
```

Expected: the last three FAIL — `membership` is hard-coded `'none'`.

- [ ] **Step 3: Implement the branch**

Insert before the `takedownRepo.record` call in `_takedownPerson`. Read `membership` through `tx`, **not** through `inviteRepo.linkedMemberFor` — that function uses the bare `db` client, so it cannot see this transaction and cannot be rolled back with it (finding P3).

```typescript
  // Through the request's own transaction, and with the tenant pinned in the
  // where clause: membership carries no RLS policy of its own — it is what
  // DECIDES tenancy — so the tenant is explicit here rather than inherited
  // from the session variable a domain table's read would use. Same reasoning
  // as _removeMember (members.ts:43-47).
  //
  // NOT inviteRepo.linkedMemberFor, which runs on the bare `db` client: it
  // would read outside this transaction and outside its rollback.
  const rows = await tx.select().from(membership)
    .where(eq(membership.tenantId, ctx.tenantId))
  const target = rows.find((m) => m.linkedPersonId === input.personId)

  let membershipOutcome: TakedownResult['membership'] = 'none'
  let note: string | null = null

  if (target) {
    if (target.userId === ctx.user.id) {
      // Self-takedown. _removeMember refuses this outright; here it is a skip,
      // not a refusal, because the person suppression is the thing actually
      // being asked for and it has already happened above.
      membershipOutcome = 'skipped-self'
      note = 'Your record is off the tree. You still have curator access.'
    } else {
      // NO last-curator branch — R7. v1 had one, and it is UNREACHABLE: the
      // actor must be a CURATOR (the gate above), and this branch requires the
      // target to be a DIFFERENT curator, so two curator rows always exist and
      // `curators <= 1` can never fire. members.ts:53-56 already makes exactly
      // this argument about its own guard. A branch that cannot run is worse
      // than no branch: it invites a test that proves nothing (v1 had one of
      // those too) and it puts a reassuring string in front of a case that
      // does not occur.
      //
      // `curators` is therefore not computed at all. If a future change makes
      // a non-curator able to reach this function, THAT change reinstates the
      // guard, and the compiler will not remind it to — so this comment is the
      // reminder.
      await tx.delete(membership).where(and(
        eq(membership.tenantId, ctx.tenantId),
        eq(membership.userId, target.userId),
      ))
      await recordRevisions(tx, {
        tenantId: ctx.tenantId,
        tableName: 'membership',
        recordId: target.userId,
        before: { role: target.role, access: 'active' },
        after: { role: null, access: 'removed' },
        changedBy: ctx.user.id,
        groupId,
      })
      membershipOutcome = 'removed'
      removedUserId = target.userId
    }
  }
```

Declare `let removedUserId: string | null = null` above, and return `membership: membershipOutcome, note`.

- [ ] **Step 4: Add the conditional session revocation, after commit**

`revokeAllSessions` runs on `db`, not `tx` (`sessions.ts:78`), so it cannot join the transaction. It therefore happens in the exported action, after `runInTenant` resolves — not inside `_takedownPerson`. It fails in the safe direction: membership is already gone, so a lingering session loses access on its next request anyway.

```typescript
export async function takedownPersonAction(
  slug: string, input: TakedownPersonInput,
): Promise<ActionResult<TakedownResult>> {
  return wrapAction(async () => {
    const result = await runInTenant(slug, (tx, ctx) => _takedownPerson(ctx, tx, input))

    // DIVERGES FROM _removeMember, deliberately. Sessions carry no tenant
    // (D16), so revokeAllSessions ends them in EVERY tree. _removeMember
    // revokes unconditionally, which is right when the subject is "your access
    // to this tree ended". Here the subject is a privacy right, and signing
    // someone out of an unrelated family's tree as a side effect of exercising
    // it is a real if small harm.
    //
    // So: revoke only when no membership remains anywhere for that account.
    // If memberships remain elsewhere, access to THIS tree is already gone —
    // membership resolves per request — and their other sessions are none of
    // this operation's business.
    //
    // Recorded in D16's row in docs/DEFERRALS-single-user.md and at
    // members.ts's own call site, because an undocumented inconsistency
    // between two functions that look alike is how this repo's docs go stale.
    // CAUGHT SEPARATELY — R6. wrapAction turns any non-ActionError into
    // "Something went wrong — nothing was saved" (context.ts:126-128). The
    // transaction has ALREADY COMMITTED here, so letting a transient session
    // failure escape tells the curator the takedown failed while the person is
    // already taken down — and the natural retry then hits
    // takedown_one_live_per_person and produces the SAME message, because a raw
    // 23505 is not an ActionError either. Two curators have now concluded the
    // feature is broken and it is working.
    try {
      if (result.removedUserId) {
        const remaining = await countMembershipsFor(result.removedUserId)
        if (remaining === 0) await revokeAllSessions(result.removedUserId)
      }
    } catch (e) {
      // Log and continue. It fails in the safe direction: membership is gone,
      // so the session loses access on its next request regardless.
      console.error('takedown: session revocation failed after commit', e)
    }
    return result
  })
}
```

**Map the unique-index violation too**, in `_takedownPerson`, or the second half of R6 stands. A raw `23505` on `takedown_one_live_per_person` must surface as an `ActionError` reading *"This person is already under a takedown."* — not as the generic wrapper message. Catch it around `takedownRepo.record` and re-throw; the test is the concurrent-takedown case in Task 4.

**Note the shape:** `runInTenant` returns the raw `TakedownResult`; `wrapAction` is what turns it into an `ActionResult`. So inside the `wrapAction` callback `result` is the bare object — `result.removedUserId`, not `result.data.removedUserId`. Check `src/lib/actions/person.ts`'s exported actions and match whichever shape they use; if `wrapAction` there only ever receives a single expression, confirm it accepts an async callback before writing this one.

Add `removedUserId: string | null` to `TakedownResult`. Write `countMembershipsFor` beside `revokeAllSessions` in `src/lib/auth/sessions.ts` if no equivalent exists — it counts `membership` rows across all tenants for a user id, which is an account-level question and belongs with the other account-level ones, not in a tenant-scoped repo.

- [ ] **Step 5: Write the session test**

```typescript
it('leaves sessions alone when the account still belongs to another tree', async () => {
  // The mutation this catches: reverting to unconditional revocation. It
  // REQUIRES a fixture where the account is in two tenants — with one tenant
  // both behaviours look identical and the test proves nothing.
  const a = await seedTenantWithCurator()
  const b = await seedTenantWithCurator()
  const { personId, userId } = await seedLinkedMember(a.tenantId, a.ctx.user.id)
  await addMembership(b.tenantId, userId, 'MEMBER')
  const token = await createSession(userId)

  await takedownPersonAction(a.slug, {
    personId, requestedAt: new Date(), verificationMethod: 'PHONE_ON_FILE',
  })

  expect(await sessionIsLive(token)).toBe(true)
})

it('revokes sessions when no membership remains anywhere', async () => {
  const a = await seedTenantWithCurator()
  const { personId, userId } = await seedLinkedMember(a.tenantId, a.ctx.user.id)
  const token = await createSession(userId)

  await takedownPersonAction(a.slug, {
    personId, requestedAt: new Date(), verificationMethod: 'PHONE_ON_FILE',
  })

  expect(await sessionIsLive(token)).toBe(false)
})
```

- [ ] **Step 6: Run everything**

```bash
npm test -- tests/takedown-cascade.test.ts && npm run typecheck && npm run lint
```

- [ ] **Step 7: Falsify**

From a `cp` backup: make the revocation unconditional → the two-tenant test must go red and the single-tenant one must stay green. Then remove the `target.userId === ctx.user.id` branch → the self test red. Then set `curators <= 0` → the last-curator test red. Restore after each.

- [ ] **Step 8: Commit**

```bash
git add src/lib/actions/takedown.ts src/lib/auth/sessions.ts tests/takedown-cascade.test.ts
git commit -m "feat(takedown): membership is conditional and session revocation is scoped

No membership is the ordinary path — 32 people, 3 members — not an error.
Self-takedown and last-curator skip the membership step and say so rather
than refusing the suppression. Sessions are revoked only when no membership
remains anywhere, which diverges from _removeMember on purpose: a session
carries no tenant (D16), and being signed out of an unrelated family's tree
as a side effect of a privacy right is a real harm."
```

---

## Task 6: The undo refusal, server-side

**Files:**
- Modify: `src/lib/actions/undo.ts:611+`
- Test: `tests/takedown-undo.test.ts`

**Interfaces:**
- Consumes: `takedownRepo.liveFor`.
- Produces: a new exported error constant `TAKEDOWN_UNDO_ERROR`, beside the existing `CONTACT_UNDO_ERROR` and `WHITELIST_UNDO_ERROR`.

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect, beforeEach } from 'vitest'

describe('undo refuses a takedown', () => {
  beforeEach(resetDomainTables)

  it('refuses the removal revision through the action, not merely the feed', async () => {
    // The mutation this catches: moving the refusal back to isUndoOffered.
    // That predicate governs the Activity feed ONLY — the button that actually
    // restores a removed person is on the details page, built straight from
    // findRemovalRevision, which never consults it, and undoRevisionAction is
    // an independently reachable POST (D2). A feed-level guard leaves both
    // routes open (spec C9).
    const { tenantId, personId, ctx, slug } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))
    const { rows: [rev] } = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'person' AND record_id = $1 AND field = 'deleted_at'`,
      [personId],
    )

    const result = await undoRevisionAction(slug, { revisionId: rev.id })
    expect(result).toMatchObject({ ok: false })
    expect(result.error).toMatch(/retract/i)

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).not.toBeNull()
  })

  it('refuses the deleted_by half too', async () => {
    // Any member of the group routes through _undoRevisionGroup, which applies
    // ALL of them. A guard that only recognised the deleted_at row would be
    // bypassed by clicking the other half.
    const { tenantId, personId, ctx, slug } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    const { rows: [rev] } = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'person' AND record_id = $1 AND field = 'deleted_by'`,
      [personId],
    )
    expect(await undoRevisionAction(slug, { revisionId: rev.id }))
      .toMatchObject({ ok: false })
  })

  it('still allows undo of an ORDINARY removal', async () => {
    // The other direction, and the one a blanket refusal would break: a plain
    // "Remove this person" must stay undoable exactly as before. Without this
    // test the guard could refuse every person removal in the app and the
    // suite would stay green.
    const { tenantId, personId, ctx, slug } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    const { rows: [rev] } = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'person' AND record_id = $1 AND field = 'deleted_at'`,
      [personId],
    )

    expect(await undoRevisionAction(slug, { revisionId: rev.id }))
      .toMatchObject({ ok: true })
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).toBeNull()
  })

  it('allows undo again once the takedown is retracted', async () => {
    // liveFor, not "a takedown row exists". A retracted takedown must not
    // freeze the person's history forever.
    const { tenantId, personId, ctx, slug } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await adminQuery(
      `UPDATE takedown SET retracted_at = now() WHERE person_id = $1`, [personId])
    const { rows: [rev] } = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'person' AND record_id = $1 AND field = 'deleted_at'`,
      [personId],
    )
    expect(await undoRevisionAction(slug, { revisionId: rev.id }))
      .toMatchObject({ ok: true })
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-undo.test.ts
```

Expected: the first two FAIL — the undo succeeds and the person comes back.

- [ ] **Step 3: Add the guard**

In `src/lib/actions/undo.ts`, immediately after the `contact_method`/`redacted` refusal at `:645-647` and **before** the `members` read at `:665`. Placing it before the group fan-out means one check covers both `_undoRevision` and `_undoRevisionGroup`, and both the deleted_at and deleted_by halves.

```typescript
export const TAKEDOWN_UNDO_ERROR =
  'This person was removed at their own request. Use Retract takedown instead.'
```

```typescript
  // A removal performed as a takedown cannot be undone by ANY surface, ever.
  //
  // Here rather than in isUndoOffered, which governs the Activity feed only:
  // the button that actually restores a removed person is on the details page,
  // built straight from findRemovalRevision (details/page.tsx:29-34), which
  // never consults it — and this action is an independently reachable POST
  // (D2). Hiding the button is presentation; this is the guarantee.
  //
  // isUndoOffered also could not host it: it is a pure synchronous predicate
  // over three fields, and knowing "this group is a takedown" needs a database
  // read. AGENTS.md asks that the pure-predicate property be preserved.
  //
  // Keyed on the group, because undo is atomic over the group: the takedown
  // row stores the cascade's group_id, so any member of it — deleted_at,
  // deleted_by, or a contact suppression — is recognised by the same lookup.
  //
  // liveFor, not "a row exists": a RETRACTED takedown must leave the person's
  // history undoable again, or retraction would freeze the record forever.
  if (rev.groupId !== null && rev.tableName === 'person') {
    const [row] = await tx.select().from(takedown).where(and(
      eq(takedown.groupId, rev.groupId),
      isNull(takedown.retractedAt),
    ))
    if (row) throw new ActionError(TAKEDOWN_UNDO_ERROR)
  }
```

Read through `takedownRepo` instead of inlining the query if the repo gains a `liveForGroup(tx, groupId)` method — prefer that, and add it in Task 3's file rather than here, so the table keeps exactly one reader.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npm test -- tests/takedown-undo.test.ts && npm run typecheck
```

- [ ] **Step 5: Falsify**

From a `cp` backup:
1. Delete the guard → tests 1 and 2 red, 3 and 4 green.
2. Drop `isNull(takedown.retractedAt)` → test 4 red.
3. Change the guard to refuse whenever `rev.tableName === 'person' && rev.field === 'deleted_at'` regardless of takedown → test 3 red. This is the one that proves the guard is *specific* and not a blanket refusal of every removal undo.

Restore after each.

- [ ] **Step 5b: Add the two tests v1 dropped (R15)**

**The `isUndoOffered` test the spec's §6.1 requires.** v1 dropped it entirely. `isUndoOffered` is a pure sync predicate over three fields and cannot do the database read that "is this a takedown" needs — so satisfying it means plumbing a flag through `RevisionSummary`, which is real work the spec anticipated and v1 skipped. Its doc comment (`undo.ts:294-299`) is explicit: *"every condition here must correspond to a refusal down there, or the button becomes a promise the action breaks."* Task 6 creates exactly such a promise — the Activity feed will offer Undo on a takedown removal and the action will refuse it.

**The staleness test, which guards the thing you are most worried about.** The reviewer traced every path by which an *older* revision could un-hide a taken-down person — remove → undo → takedown → undo the earlier removal; takedown → retract → takedown again → undo the retraction — and found all of them refused. But refused by `_undoRevision`'s **staleness check** (`undo.ts:713-718`, mirrored per member at `:518-527`), **not** by the Task 6 guard. That backstop is load-bearing, undocumented in this plan, and tested nowhere. Write the test:

```typescript
it('refuses undo of an EARLIER removal once a takedown has superseded it', async () => {
  // The guarantee here is staleness, not the takedown guard: the older
  // revision's new_value no longer matches the live column. It is the only
  // thing standing between this feature and a person who is under a live
  // takedown but not hidden — so it gets a test even though no line of this
  // branch created it.
  // remove -> undo -> takedown -> attempt undo of BOTH earlier person revisions
})
```

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/undo.ts src/lib/db/repos/takedown.ts tests/takedown-undo.test.ts
git commit -m "feat(takedown): a takedown removal cannot be undone by any surface"
```

---

## Task 7: `retractTakedown`

**Files:**
- Modify: `src/lib/actions/takedown.ts`
- Test: `tests/takedown-undo.test.ts`

**Interfaces:**
- Consumes: `takedownRepo.liveFor`, `takedownRepo.retract`, `contactRepo`, `personRepo`, the `revision` table.
- Produces: `_retractTakedown(ctx, tx, { personId })` and `retractTakedownAction(slug, input)`, returning `{ personId, contactsRestored: number }`.

- [ ] **Step 1: Write the failing test**

```typescript
describe('retractTakedown', () => {
  beforeEach(resetDomainTables)

  it('un-suppresses only the contacts THIS cascade suppressed', async () => {
    // The mutation this catches: un-suppressing every suppressed contact the
    // person has, which resurrects ones they removed months earlier for
    // unrelated reasons (spec C8). The fixture needs a contact suppressed
    // BEFORE the takedown or the test cannot tell the two behaviours apart.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    const old = await seedContact(tenantId, personId, ctx.user.id)
    const kept = await seedContact(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, old, ctx.user.id))

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows } = await adminQuery(
      `SELECT id, suppressed_at FROM contact_method WHERE id = ANY($1)`, [[old, kept]])
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.suppressed_at]))
    expect(byId[kept]).toBeNull()
    expect(byId[old]).not.toBeNull()   // stays suppressed — it was not ours
  })

  it('restores the person', async () => {
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at, deleted_by FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).toBeNull()
    expect(p.deleted_by).toBeNull()
  })

  it('leaves an already-removed person removed, with their ORIGINAL removal intact', async () => {
    // personRepo.softDelete does not check whether the person was already
    // removed, so a takedown of an already-removed duplicate overwrites
    // deleted_at and deleted_by. Retraction must put the ORIGINAL pair back,
    // not null them — restoring someone who was removed for an unrelated
    // reason is the failure, and a boolean "was already deleted" column could
    // not carry the original timestamp to restore.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    const { rows: [before] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows: [after] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(after.deleted_at).not.toBeNull()
    expect(new Date(after.deleted_at).toISOString())
      .toBe(new Date(before.deleted_at).toISOString())
  })

  it('does NOT restore the membership', async () => {
    // The mutation this catches: restoring membership, which silently
    // re-grants access. Re-granting access is an invite, not an undo.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, userId])
    expect(rows).toHaveLength(0)
  })

  it('refuses a MEMBER', async () => {
    const { tenantId, personId, ctx, memberCtx } = await seedTenantWithMember()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await expect(withTenant(tenantId, (tx) => _retractTakedown(memberCtx, tx, { personId })))
      .rejects.toThrow(ActionError)
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-undo.test.ts -t "retractTakedown"
```

Expected: FAIL, `_retractTakedown` not found. Confirm via `npm run typecheck` that `ActionError` resolves in the last test.

- [ ] **Step 3: Implement it**

```typescript
/** The sanctioned reversal. Curator-only, and NOT undo.
 *
 *  It restores what the cascade changed and nothing else:
 *
 *  - The contacts recorded under the cascade's group_id. NOT every suppressed
 *    contact the person has — that would resurrect ones they removed months
 *    earlier for unrelated reasons, and there is no shared timestamp to
 *    reverse by because suppress() stamps new Date() per row (spec C8).
 *  - The person's deleted_at/deleted_by, restored from the cascade's own
 *    revision `before` values rather than nulled. That is exact in both cases:
 *    for a live person it restores null, and for a person who was ALREADY
 *    removed when the takedown ran it restores their original removal — the
 *    timestamp and the author. A boolean "was already deleted" column, which
 *    the spec proposed, could record that it happened but not what to put back.
 *  - NOT the membership. Re-granting access is an invite, not an undo.
 *
 *  Its own writes are ordinary revisions and ARE undoable, unlike the
 *  cascade's. The spec left that open and this is the resolution: the danger
 *  it worried about — undoing half a retraction to re-hide the person with
 *  contacts left visible — cannot happen, because a retraction's person
 *  revision carries no takedown group and its contact revisions are redacted,
 *  so undo refuses them at the existing CONTACT_UNDO_ERROR gate. Undoing the
 *  person half alone re-hides the person with contacts visible, which is the
 *  ordinary soft-delete state and is what the read paths already handle. */
async function _retractTakedown(
  ctx: MemberCtx, tx: TenantTx, input: { personId: string },
): Promise<{ personId: string; contactsRestored: number }> {
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can retract a takedown.')
  }
  await lockTenantGraph(tx, ctx.tenantId)

  const row = await takedownRepo.liveFor(tx, input.personId)
  if (!row) throw new ActionError('This person is not under a takedown.')

  // The cascade's own revisions are the record of what it touched. Tenant
  // scoped by RLS on `tx`, same as every other revision read.
  const written = await tx.select().from(revision)
    .where(eq(revision.groupId, row.groupId))

  // From takedown_contact, NOT from the revision group — R1. The cascade's
  // contact revisions are ungrouped by design now, and they are redacted
  // anyway, so the join table is both the only record and the honest one.
  const contactIds = await takedownRepo.contactsFor(tx, row.id)
  for (const id of contactIds) {
    await contactRepo.unsuppress(tx, id, ctx.user.id)
  }

  const personBefore = written.find(
    (r) => r.tableName === 'person' && r.field === 'deleted_at',
  )
  // deleted_by falls back to the CURRENT column value, not null — R5.
  // recordRevisions skips any field whose before equals after
  // (revisions.ts:39-41). If the same curator removed this person as a
  // duplicate on Monday and took them down on Friday, deleted_by never
  // changed, so the cascade wrote NO deleted_by revision — and `?? null`
  // would restore NULL, recreating the unattributed-removal state
  // repos/actor.ts and OPS-unattributed-revisions-2026-08-18.md exist to
  // prevent. The absence of a revision means "unchanged", not "was null".
  const live = await personRepo.get(tx, input.personId)
  const deletedByRev = written.find(
    (r) => r.tableName === 'person' && r.field === 'deleted_by',
  )
  await personRepo.restoreRemoval(tx, input.personId, ctx.user.id, {
    deletedAt: (personBefore?.oldValue as string | null) ?? null,
    deletedBy: deletedByRev
      ? (deletedByRev.oldValue as string | null)
      : live?.deletedBy ?? null,
  })

  await takedownRepo.retract(tx, row.id, ctx.user.id)
  return { personId: input.personId, contactsRestored: contactIds.length }
}

export async function retractTakedownAction(
  slug: string, input: { personId: string },
): Promise<ActionResult<{ personId: string; contactsRestored: number }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _retractTakedown(ctx, tx, input)))
}
```

- [ ] **Step 4: Add the two repo methods this needs**

Neither exists. `contactRepo.unsuppress` in `src/lib/db/repos/contacts.ts`, mirroring `suppress`:

```typescript
  /** The inverse of suppress, for retractTakedown only.
   *
   *  Idempotent in the same shape: a row that is not suppressed returns
   *  without writing, so a retraction cannot manufacture a revision claiming
   *  it restored something that was never hidden.
   *
   *  redact: true like suppress, and for the same reason — a contact_method
   *  revision must never carry the value, and undo must keep refusing these
   *  rows at the CONTACT_UNDO_ERROR gate. */
  async unsuppress(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    const [before] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    if (!before) throw new Error(`contact ${id} not found in tenant scope`)
    if (before.suppressedAt === null) return
    const now = new Date()
    await tx.update(contactMethod)
      .set({ suppressedAt: null, suppressedBy: null, updatedAt: now })
      .where(eq(contactMethod.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'contact_method', recordId: id,
      before: { suppressedAt: before.suppressedAt.toISOString() }, after: { suppressedAt: null },
      ...attribution(actor), redact: true,
    })
  },
```

`personRepo.restoreRemoval` in `src/lib/db/repos/person.ts`, beside `softDelete`:

```typescript
  /** Put deleted_at/deleted_by back to a specific prior pair.
   *
   *  Distinct from "restore" because the target is not always null: a takedown
   *  of an already-removed person overwrote a real removal, and retracting it
   *  must restore THAT removal rather than making the person live. The caller
   *  supplies the pair, read from the cascade's own revision `before` values.
   *
   *  The two columns move together in one group, exactly as softDelete's do
   *  and for the reason its comment gives. */
  async restoreRemoval(
    tx: TenantTx, id: string, actor: Actor,
    to: { deletedAt: string | null; deletedBy: string | null },
  ): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const deletedAt = to.deletedAt === null ? null : new Date(to.deletedAt)
    await tx.update(person).set({ deletedAt, deletedBy: to.deletedBy }).where(eq(person.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: {
        deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
        deletedBy: before.deletedBy ?? null,
      },
      after: { deletedAt: to.deletedAt, deletedBy: to.deletedBy },
      ...attribution(actor), groupId: crypto.randomUUID(),
    })
  },
```

- [ ] **Step 5: Run the tests to verify they pass**

```bash
npm test -- tests/takedown-undo.test.ts && npm run typecheck
```

- [ ] **Step 6: Falsify**

From a `cp` backup, one at a time:
1. Replace the group-scoped contact list with every suppressed contact on the person → test 1 red.
2. Null `deletedAt` unconditionally instead of reading the revision's `oldValue` → test 3 red, test 2 green. Both matter.
3. Add a membership re-insert → test 4 red.
4. Remove the role gate → test 5 red.

Restore after each.

- [ ] **Step 7: Commit**

```bash
git add src/lib/actions/takedown.ts src/lib/db/repos/contacts.ts src/lib/db/repos/person.ts tests/takedown-undo.test.ts
git commit -m "feat(takedown): retraction restores exactly what the cascade changed

Contacts are found by the cascade's revision group, so a contact the person
suppressed months earlier for their own reasons stays suppressed. The person's
deleted_at/deleted_by are restored from the cascade's revision 'before' values
rather than nulled, which is exact when the takedown overwrote an existing
removal — a boolean column could record that it happened but not what to
restore. Membership is not restored: re-granting access is an invite."
```

---

## Task 8: The read paths (§3.6)

The finding that reshaped the spec. Suppressing rows is not enough — four read paths deliberately ignore `deleted_at`, and a taken-down person's name reaches **any MEMBER** through them.

**Files:**
- Modify: `src/lib/db/queries/profile.ts:499`
- Modify: `src/lib/db/queries/union.ts:26-38`
- Modify: `src/lib/invites/repo.ts:170-190`
- Modify: `src/lib/db/repos/stories.ts:23-31`
- Test: `tests/takedown-readpaths.test.ts`

**Interfaces:**
- Consumes: `takedownRepo.liveFor`, `takedownRepo.liveForMany`.
- Produces: `getPersonBundleForDetails` returns `{ bundle, takenDown: boolean }` rather than `PersonBundle | null` — a breaking change with exactly one call site (`details/page.tsx:59,114`), which Task 10 updates.

- [ ] **Step 1: Write the failing test**

Every test here needs a **MEMBER** viewer. A curator-only test cannot see the leak, because the whole finding is that MEMBERs can.

```typescript
describe('read paths under a live takedown', () => {
  beforeEach(resetDomainTables)

  it('the union page header omits a taken-down partner', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: partnerId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const view = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect(view.partnerA?.id).not.toBe(partnerId)
    expect(view.partnerB?.id).not.toBe(partnerId)
  })

  it('an ORDINARY soft delete still names the partner', async () => {
    // The other direction. cardFor is deliberately unfiltered so a union page
    // still names a removed partner — a blanket liveness filter here would
    // break ordinary soft-delete behaviour, which is why this needs a
    // takedown-aware exception rather than an isNull(deletedAt).
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { unionId, partnerId } = await seedUnion(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: partnerId }))

    const view = await withTenant(tenantId, (tx) => getUnionEditBundle(tx, unionId))
    expect([view.partnerA?.id, view.partnerB?.id]).toContain(partnerId)
  })

  it('the invites list omits a taken-down person from the As column', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna' })
    await seedInvite(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const invites = await inviteRepo.listForTenant(tenantId)
    expect(invites[0].personName).toBeNull()
  })

  it('stories are filtered by person liveness', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await seedStory(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    expect(await withTenant(tenantId, (tx) => storyRepo.listForPerson(tx, personId)))
      .toHaveLength(0)
  })

  it('getPersonBundleForDetails reports the takedown so the page can gate on it', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const out = await withTenant(tenantId, (tx) => getPersonBundleForDetails(tx, personId))
    expect(out.takenDown).toBe(true)
    expect(out.bundle).not.toBeNull()   // the curator's retract control needs it
  })

  it('GEDCOM export omits a taken-down person', async () => {
    // Covered by NO test today. snapshot.ts hands out unfiltered names and
    // child links, and only export.ts's id-map discipline keeps a removed
    // person out of the file. That discipline is exactly the kind of implicit
    // safety that a later refactor breaks silently.
    const { tenantId, ctx, slug } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anna', surname: 'Keefe' })
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const ged = await exportTenantGedcom(tenantId)
    expect(ged).not.toMatch(/Anna/)
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npm test -- tests/takedown-readpaths.test.ts
```

Expected: tests 1, 3, 4, 5 FAIL; 2 and 6 pass already (6 because the id-map discipline holds today — it is a regression guard, not a fix).

- [ ] **Step 3: `union.ts` — `cardFor`**

Keep the existing comment explaining why it is unfiltered, and add the exception:

```typescript
  const [row] = await tx.select().from(person).where(eq(person.id, personId))
  if (!row) return null
  // The one exception to "deliberately NOT filtered by deleted_at" above: a
  // person under a LIVE takedown asked to be off this tree, and the union
  // page header is one of the three places their name still reached any
  // MEMBER holding a URL. An ordinary soft delete is unaffected — a removed
  // partner is still named, which is the behaviour the comment above defends.
  if (await takedownRepo.liveFor(tx, personId)) return null
  const [card] = await buildCards(tx, [row])
```

- [ ] **Step 4: `stories.ts` — `listForPerson`**

`storyRepo.listForPerson` filters `story.deletedAt` only, never the person's. Add the person-liveness join in the same shape `contactRepo.listForPerson` already uses — reuse `personIsLive` rather than writing a second version of it:

```typescript
  async listForPerson(tx: TenantTx, personId: string): Promise<Story[]> {
    // Person liveness, not just story liveness. Stories about a taken-down
    // person are one of the four paths §3.6 found still rendering their name
    // and their memories to any member with the details URL.
    if (!(await personIsLive(tx, personId))) return []
    return tx.select().from(story)
```

Note this is a **liveness** gate, not a takedown gate: a story about an ordinarily-removed person is already unreachable through the UI, and gating on liveness here is the simpler correct rule. Confirm no caller depends on stories surviving a soft delete — `grep -rn 'listForPerson' src/` and read each hit.

- [ ] **Step 5: `invites/repo.ts` — `listWhere`**

The person name is a `leftJoin` on `personName`. Filter it after the map rather than in SQL, so one `liveForMany` covers the whole page:

```typescript
  const takenDown = await withTenant(tenantId, (tx) =>
    takedownRepo.liveForMany(tx, rows.map((r) => r.row.personId).filter(Boolean) as string[]))

  return rows.map((r) => ({
    ...withStatus(r.row),
    inviterName: r.inviterName,
    // Null for a person under live takedown. This list is read by EVERY
    // member (D23), so it is the widest of the four leaks §3.6 found.
    personName: r.row.personId && takenDown.has(r.row.personId)
      ? null
      : [r.given, r.surname].filter(Boolean).join(' ') || null,
```

- [ ] **Step 6: `profile.ts` — `getPersonBundleForDetails`**

Change the return type. Keep the existing comment and extend it:

```typescript
// ... existing comment ...
//
// It now also reports whether the person is under a LIVE takedown, because the
// page must gate on that: this function's whole reason for skipping the
// liveness filter is so the removal banner can render the record behind it,
// and for a takedown that record is exactly what must not render. The page
// decides what to show; this reports the fact. Returning the bundle even for a
// taken-down person is deliberate — the curator's retract control needs it.
export async function getPersonBundleForDetails(
  tx: TenantTx, personId: string,
): Promise<{ bundle: PersonBundle | null; takenDown: boolean }> {
  const [personRow] = await tx.select().from(person).where(eq(person.id, personId))
  if (!personRow) return { bundle: null, takenDown: false }
  const takenDown = (await takedownRepo.liveFor(tx, personId)) !== undefined
  return { bundle: await assemblePersonBundle(tx, personRow), takenDown }
}
```

- [ ] **Step 7: Fix the one call site**

`tsc` names it: `details/page.tsx:59` and `:114`. Task 10 does the page's gating; here, just destructure so the build passes.

- [ ] **Step 8: Run the tests and the suite**

```bash
npm test -- tests/takedown-readpaths.test.ts && npm test && npm run typecheck && npm run lint
```

- [ ] **Step 9: Falsify each path**

From a `cp` backup, revert each of the four to unfiltered, one at a time, and confirm the *named* test goes red and test 2 stays green. Test 2 going red means you filtered on liveness rather than takedown, which breaks ordinary soft delete — that is the mistake this task exists to avoid.

For the GEDCOM test, falsify differently: it guards behaviour nothing changed. Break `export.ts`'s id-map discipline (emit from `snap.names` instead of `snap.persons`) and confirm test 6 goes red. If it does not, the test is not reaching the path it claims to.

- [ ] **Step 10: Commit**

```bash
git add src/lib/db/queries/profile.ts src/lib/db/queries/union.ts src/lib/invites/repo.ts src/lib/db/repos/stories.ts "src/app/(authed)/t/[slug]/person/[id]/details/page.tsx" tests/takedown-readpaths.test.ts
git commit -m "feat(takedown): the four unfiltered read paths refuse a live takedown

Each is deliberately unfiltered and carries a comment saying why, so none can
take a blanket liveness filter — an ordinary soft delete must still render.
Each gets a takedown-aware exception instead, and a test in each direction.
Adds the GEDCOM regression guard the export never had: only export.ts's id-map
discipline keeps a removed person out of the file."
```

---

## Task 8b: The three read paths the spec never found, and the invite row (R3, R4, R13, R14)

**This task exists because the design review found more leaks than the spec did — and two of them are on pages a MEMBER visits every day, needing no stale URL at all.** Task 8's four paths are the ones the spec knew about. These are not.

**Files:** `src/lib/db/queries/profile.ts:281-333`, `src/lib/invites/repo.ts`, `src/lib/actions/invites.ts:212`, `src/lib/actions/story.ts`, `src/app/(authed)/t/[slug]/union/[id]/page.tsx:72-79`

- [ ] **Step 1: `loadPeopleWithDeath` — the surviving spouse reads "Widowed"**

`profile.ts:315-333` filters `isNull(event.deletedAt)` and never joins `person`. Its own comment says it is *deliberately* not filtered by the partner's `deleted_at`. Callers pass unfiltered id lists at `:413` (both person bundles) and `:663`/`:691` (focus bundle, over partners and grandparents).

Anna asks to be taken off. Her widower Tom's page renders **"Widowed"** (`person/[id]/page.tsx:164`) — a fact whose only source is Anna's DEATH event. Any member sees it. Exclude ids under live takedown; leave ordinary soft delete alone, since the comment's reasoning holds there.

- [ ] **Step 2: `loadUnionEvents` — her wedding date and place, drawn on the tree**

`profile.ts:281-313`, union-scoped, same shape. Feeds `buildTreeUnions` at `:556` → `TreeChart.tsx:161-163,181,196,200`. `isEmptyUnion` (`:522-525`) keeps any union with children, so after the takedown the chart still draws a couple node captioned e.g. `Married 1962 · St Mary's, Boston` on `/t/[slug]/tree` and every relative's focus chart.

- [ ] **Step 3: The invites row leaks her EMAIL — and the spec's revocation step was never implemented**

`invites/page.tsx:158` renders `{r.email}` in "Sent to". The page's only gate is `if (!membership) notFound()` at `:92`. Task 8 Step 5 nulls **`personName` only**, so `/t/keefe/invites` shows `anna@example.com` beside a blank "As" column, to every member, forever — while the cascade suppresses that identical value out of `contact_method`.

Two changes, both needed: **revoke live invites inside the cascade transaction** (spec §3.3 requires it; v1 implemented it nowhere and did not defer it), and **blank `email` as well as `personName`** in `listWhere` for a person under live takedown. Revoking alone does not help — a revoked invite still renders its row.

- [ ] **Step 4: Close the unauthenticated existence oracle (R13) — one line**

`invites.ts:212` tells a stranger holding a stale token *"That person was removed from the tree. Ask whoever invited you."* It is reached by `previewInvite` on the **public** `/invite/accept` route, and it confirms both that the person exists in some tree and that they left. Q4 forbids exactly this. Change it to `DEAD_TOKEN`, the message an expired token already produces. Assert in a test that the two strings are **byte-identical**.

- [ ] **Step 5: Close the story WRITE path (R14)**

`actions/story.ts:55-56` and `:75-78` gate on `story.deletedAt` but never call `requireLivePerson` — unlike `_addStory` at `:33`. Task 8 filters the read; a memory attached to a taken-down person is still **editable and deletable by its author**.

- [ ] **Step 6: Gate the union page's form payload (R3)**

`union/[id]/page.tsx:72-79` serializes the removed person's **UUID** into the client `UnionForm` and prefills her marriage/divorce dates and places as editable fields. Nulling the card in Task 8 leaves all of that.

- [ ] **Step 7: One test per leak, each from a MEMBER viewer, each with the ordinary-soft-delete counterpart**

Same discipline as Task 8: falsify by reverting each filter and confirm the *named* test goes red while the ordinary-removal test stays green.

- [ ] **Step 8: Commit**

```bash
git commit -m "feat(takedown): the leaks the spec's read-path audit missed

Widowed status, the wedding caption on the tree chart, and the invited
email address — the last two reachable from pages every member visits, with
no stale URL involved. Also implements the live-invite revocation §3.3
required and the plan never did, and closes the unauthenticated existence
oracle at invites.ts:212, which told a stranger holding a dead token that the
person existed and had left."
```

---

## Task 9: Invite refusal — REWRITTEN, the premise was false (R2)

⚠ **v1 said the cascade "reopens the invite path". It does not, and this is a 13th error in the spec as well as in the plan** — spec C3's reasoning shares it. `_sendInvite` (`invites.ts:56-58`) and `loadUsableInvite` (`:210-213`, shared by `acceptInvite`, `acceptOpenInvite` **and** the public `previewInvite`) already refuse any soft-deleted person, and the latter carries a comment saying precisely why it is there.

So v1's tests 1–3 **pass today against unmodified code** — the textbook mutation-first failure — and v1's test 4 asserted `{ok: true}` for a case line 57 refuses. An implementer following it literally would find test 4 red and be tempted to weaken the existing `deletedAt` guard, **reopening invites for every removed person in the app.** Delete that test. Do not write it.

What remains is genuinely worth doing, but it is defence-in-depth, not a hole:

- [ ] **Step 1: Add the takedown check alongside the existing `deletedAt` check, not after it**

Both guards, in both places. The `deletedAt` one is what fires today; the takedown one survives a future change that makes a taken-down person live — which is not hypothetical, since retraction restores exactly that.

- [ ] **Step 2: Write tests that would fail if BOTH guards were absent**

Since `deletedAt` already refuses, a test that merely asserts refusal proves nothing about the new code. **Construct the state the new guard is for:** a live takedown on a person whose `deleted_at` is null. Reach it by taking the person down, then restoring `person.deleted_at` directly via `adminQuery` without retracting. That is not a state the app produces, and saying so in a comment is part of the test — it exists to pin a backstop, and a backstop's test has to build the world the backstop is for.

- [ ] **Step 3: Falsify** — remove the `deletedAt` guard and confirm the new tests still pass; remove the takedown guard and confirm they go red. If they pass with the takedown guard gone, they are testing `deletedAt` and this task did nothing.

- [ ] **Step 4: Commit**

---

## Task 10: The client surfaces

**No automated test can reach any of this.** There is no component-test harness — vitest only, no jsdom, no Testing Library, no Playwright. This task ends with a QA document that reads "written, not yet run", not with a claim of verification.

**Files:**
- Modify: `src/app/(authed)/t/[slug]/_components/DangerZone.tsx`
- Create: `src/app/(authed)/t/[slug]/_components/TakedownDialog.tsx`
- Modify: `src/app/(authed)/t/[slug]/person/[id]/details/page.tsx`
- Create: `docs/QA-takedown.md`

- [ ] **Step 0: Write the `'use server'` wrappers — without these the actions are unreachable (R8)**

`src/lib/actions/*.ts` are **not** `'use server'`. Every client-invocable action goes through a route-local wrapper, and that wrapper **must** call `revalidatePath` or `redirect` — in Next 16 an action doing neither *"does NOT re-render the current route — the mutation would succeed but the page would keep showing stale data"* (`details/_components/actions.ts:27-35`, which says exactly this).

v1 listed no wrapper anywhere, so as written the dialog could not call anything. Add `submitTakedown` and `submitRetractTakedown` beside `submitRemovePerson`. `redirect` is not available here — Task 10 Step 3 keeps the curator on the page to read the result `note` — so they must `revalidatePath`, and revalidate **every** path the cascade changed: the person page, the details page, the tree, the invites list, and each affected union.

- [ ] **Step 1: Gate `DangerZone` by role and correct its stale comment**

`DangerZone` has **no role gate**, so without one a MEMBER sees the "They asked to be removed" branch and gets an `ActionError` back from the server — a UI offering a path the server refuses. It is mounted **twice** (`person/[id]/page.tsx:221` and `details/page.tsx:167`), so "one entry point" means one *component* appearing in two places.

Add a `role` prop, pass it from both mount sites, and render only the plain removal for a MEMBER.

In the same pass, correct its inline comment claiming undo is available "from any member's Activity view" — false since D2 was closed on 2026-08-18, when undo became curator-only.

- [ ] **Step 2: Replace `window.confirm` with the reason dialog**

`DangerZone`'s confirm is `window.confirm` (`DangerZone.tsx:31-34`), which cannot collect a date and a verification method. A new modal client component:

- **"A duplicate, or a mistake"** → `softDeletePersonAction`, unchanged.
- **"They asked to be removed"** → collects `requestedAt` (a date input) and `verificationMethod` (a select over the five enum values), plus an optional `verificationRef`, then calls `takedownPersonAction`.

The `verificationRef` field's label and helper text must say what it is for: *"A reference to where the request is recorded — a ticket number, a message id, a date. Not a description."* A short label on a text box is how the free-text narrative §8.3 withdrew comes back under a new name. The 100-character limit is enforced by the database; mirror it as `maxLength` so the user finds out before submitting rather than after.

Never the words "erased" or "deleted forever".

- [ ] **Step 3: Render the result's `note`**

The three skipped cases return a `note` — "Your record is off the tree. You still have curator access.", "Appoint another curator to also end their access." A skip the curator is not told about is a silent one, and the whole point of branching rather than throwing is that the result *names* what was not done.

- [ ] **Step 4: Gate the details page and swap the banner**

`details/page.tsx` now receives `{ bundle, takenDown }` from Task 8. Under a live takedown:

- **CURATOR-only.** A MEMBER gets `notFound()`. This page is the widest of the four leaks — no role gate today, and it renders name, facts, stories and memories for a removed person by design.
- For a curator, render the takedown banner and the retract control **alone**: no name in the header (`:91`), no facts, no stories, no memories, no tabs.
- The banner replaces the `UndoButton` with a retract control. The Undo button would fail anyway — Task 6 refuses it server-side — but offering a button that always errors is its own defect.

- [ ] **Step 5: Write `docs/QA-takedown.md`**

In the shape of `docs/QA-invites.md`. It must read **"written, not yet run"** at the top and must not say "verified". Cover at minimum:

| Check | Why it cannot be automated |
|---|---|
| A MEMBER sees no "They asked to be removed" option | Client-side role gate |
| The dialog collects a date and a method, and refuses to submit without them | Client component |
| A `verificationRef` over 100 characters is refused before submit | Client validation mirroring a DB constraint |
| The three skip notes render | Server action result → client state |
| The details page 404s for a MEMBER under a live takedown | Route-level gate |
| The details page shows the banner and retract control ALONE for a curator | Rendering |
| The union page header omits the name | Rendering; the query is tested, the page is not |
| The invites list "As" column is blank | Rendering |
| Retract restores the person and the contacts reappear | End-to-end through the UI |
| At 390px | No viewport testing exists |

- [ ] **Step 6: Verify what CAN be verified**

```bash
npm test && npm run typecheck && npm run lint && npm run build
```

The build is the only automated check that touches these components at all. Say exactly that in the commit message — not that the surfaces work.

- [ ] **Step 7: Commit**

```bash
git add "src/app/(authed)/t/[slug]/_components/" "src/app/(authed)/t/[slug]/person/[id]/details/page.tsx" docs/QA-takedown.md
git commit -m "feat(takedown): the reason dialog, the role gate, and the takedown banner

DangerZone had no role gate, so a MEMBER would have been offered a path the
server refuses. Its window.confirm cannot collect a date and a method, so the
takedown branch is a new modal. Its comment claiming undo is available from any
member's Activity view is corrected — false since D2 closed on 2026-08-18.

NOT verified beyond the build: there is no component-test harness. docs/QA-takedown.md
is written and NOT yet run."
```

---

## Task 11: Documentation and the register

**Files:**
- Modify: `docs/DEFERRALS-single-user.md`
- Modify: `docs/superpowers/specs/2026-08-18-takedown-design.md`
- Modify: `AGENTS.md`
- Modify: `src/lib/actions/members.ts` (comment only)

- [ ] **Step 1: Record the session-revocation divergence in D16**

Add to D16's row: `_removeMember` revokes sessions unconditionally; `takedownPersonAction` revokes only when no membership remains anywhere. Both behaviours are deliberate, and the reason each is right for its own operation. The spec asks for this at **both call sites and in D16's row** — add the comment to `members.ts` beside `revokeAllSessions` too, pointing at the takedown action.

- [ ] **Step 2: Amend the spec with findings P1–P4**

In place, dated, per house convention — corrections are made with dated notes rather than deletions, so the record shows what was believed and when. Extend §0's corrections table with C13–C16:

| # | The spec said | Reality |
|---|---|---|
| C13 | §3.1: `group_id` "is the same `group_id` the cascade's revisions already share." | **False.** `personRepo.softDelete` minted its own internally and returned void; `contactRepo.suppress` wrote `group_id NULL`. Nothing was shared. Both now take an optional `groupId`. |
| C14 | §3.1: the cascade "must also record whether the person was already soft-deleted." | **Unnecessary, and weaker than what exists.** `softDelete` already records the `before` pair in the revision. A boolean records that it happened; the revision records what to restore. |
| C15 | §3.2 step 5: resolve `personId → userId` via `linkedMemberFor`. | **Wrong client.** That function runs on the bare `db` handle, so it reads outside the cascade's transaction and outside its rollback. The membership read goes through `tx`, as `_removeMember`'s does. |
| C16 | §3.6's table omits `contactRepo.listForPerson`. | **Correct, and worth stating.** It already gates on `personIsLive`. A takedown check there would be dead code. |

- [ ] **Step 3: Add the `group_id` finding to AGENTS.md's trap list**

Short, in the voice of the existing bullets:

> - **A repo method that writes a revision may mint its own `group_id` and not tell you.** `personRepo.softDelete` did exactly that, and `contactRepo.suppress` wrote none at all — so "the operation's revisions share a group" was assumed by a spec and true of nothing. If you need a group to span two repos, thread it in explicitly and check what the method already does with one.

- [ ] **Step 4: Update the test count**

AGENTS.md's "1163 tests across 106 files" line is already stale (the prompt's verified state is 1168/107, plus this branch's new files). Measure it, do not recall it:

```bash
npm test 2>&1 | tail -5
```

Write what it prints, with the date. That line has been wrong on the day it was written before.

- [ ] **Step 5: Commit**

```bash
git add docs/ AGENTS.md src/lib/actions/members.ts
git commit -m "docs(takedown): four spec claims that did not survive the implementation

C13-C16. The group_id one is the substantive one: the spec's retraction and
undo-refusal designs both rested on the cascade's revisions already sharing a
group, and they shared nothing. Records the session-revocation divergence in
D16 and at both call sites, per the spec's own instruction."
```

---

## Task 12: Branch verification

- [ ] **Step 1: Full suite, lint, typecheck, build**

```bash
npm test && npm run lint && npm run typecheck && npm run build
```

Expected: all green. Lint: zero errors, and exactly one warning — the known pre-existing one in `tests/rls-isolation.test.ts`. Any other warning is yours.

- [ ] **Step 2: If the suite is red, check whether it is environmental first**

Two checkouts sharing one test database truncate each other's fixtures. Re-run once before debugging. If a second run is green, it was environmental and there is nothing to fix.

- [ ] **Step 3: Confirm the migration is safe to ship ahead of the code**

**Migrations reach production BEFORE the code that reads them.** Read the generated SQL once more and confirm every statement is additive: a new enum, a new table, a new index, a new constraint, and a grant narrowing on a table that does not yet exist anywhere else. Nothing in it can affect running code, because nothing running reads `takedown`. Say so explicitly in the PR — that property is what makes the migration-first order safe here, and it will not be true of every branch.

- [ ] **Step 4: Take a manual backup before deploying**

A schema change blinds the restore drill for up to 24 hours: the newest backup predates the new table and its row-count check fails on it. `docs/runbooks/restore-drill.md` has the working invocation.

- [ ] **Step 5: Do NOT push without confirming**

Pushing `main` deploys `web`. Confirm with the owner first, and follow `docs/runbooks/production-migrations.md` — the migration goes first, and its credential lives on the `backup` service with its host rewritten from `DATABASE_URL`.

- [ ] **Step 6: Report what is and is not verified**

Verified by automated test: the cascade, the membership branches, the conditional session revocation, retraction, the undo refusal, the four read paths, the GEDCOM guard, the invite refusals, the table's constraints and grants.

**Not verified:** every client surface in Task 10. `docs/QA-takedown.md` is written and not yet run. Say that plainly rather than reporting the branch as done.

---

## Self-review

**Spec coverage.** §3.1 → Task 1. §3.2 → Tasks 4, 5. §3.3 → Task 5. §3.4 → Task 5. §3.5 → Tasks 6, 7. §3.6 → Task 8. §4.2 → Task 10. §4.4 → Task 10. §6.1's table → Tasks 1–9, one test per named mutation. §6.2 → Task 10's QA doc.

**Deliberately out of branch 1**, per the confirmed build order: §3.7 (the write guards `family.ts:279-283` and `:355-358` still refuse against an invisible person — an open decision the spec did not make, and it needs a pass over `assertMarriageAllowedOn`); §3.8 (the intake row, branch 2); §4.1 `/privacy` and the consent surface (branch 2); §4.3 the re-add warning (branch 2, because its wording depends on the `/privacy` copy and it must disclose nothing on a MEMBER surface); §5.1's DELETE-refusal test extension and the restore-drill line; §5.2 the weekly prune; §5.3 the purge runbook (branch 3).

**Both reviewers independently flagged §3.7 as the one unsafe deferral, and the design review sharpened why:** `union/[id]/page.tsx` has no role gate, so after Task 8 `cardFor` returns `null` and the surviving spouse's curator sees "Partner not recorded" — while `family.ts:279-283` refuses *"That family already has two parents recorded"*. Today the name at least renders, so the refusal is explicable. **Branch 1 makes it inexplicable.** Decide it before the first real takedown.

Also newly in scope and not deferrable, per R3/R4/R13/R14: Task 8b. And one leak this plan does NOT close, recorded so it is not mistaken for handled — `/t/[slug]/members` (`members/page.tsx:26` is its only gate) renders the account `displayName` of a self-takedown curator to every member, permanently, with no marker. Q3's answer says "nothing in the tree, no tombstone"; that is false for the self-takedown branch, and this plan created the branch. Decide it with §3.7.

**§3.7 was the gap v1 flagged.** After this branch ships, a surviving spouse's curator can hit *"That family already has two parents recorded"* or *"They are already recorded as this person's partner"* against someone the UI insists is gone, with no way to understand the refusal. Branch 1 makes that reachable in production. It is not in scope here because the spec left the decision open — but it should be decided before, not after, the first real takedown.
