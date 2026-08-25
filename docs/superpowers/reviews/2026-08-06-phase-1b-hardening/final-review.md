# Final whole-branch review — phase 1b hardening (d385a57..4abb9ef, 12 commits)

Reviewer: opus, post-hoc whole-branch review. Merge base d385a57. All 12 commits already on main.

**VERDICT: CHANGES_REQUESTED** — one Critical regression in the plan's own headline feature
(grouped/checked undo), verified by execution, plus one Important reachable-by-normal-navigation
gap that the per-task reviews correctly identified as out-of-brief but that nobody re-scoped.

Everything else in the branch is genuinely good work: the layering split is correct, the guard
primitive is the right shape, the lock is placed correctly at all six entry points, and the
binding project constraints all hold (zero `any` — grepped `: any` / `as any` across `src`,
`tests`, `scripts`, zero hits; no DELETE grant added; no `src/lib/db/**` → `src/lib/actions/**`
import; no `Promise.all` on a shared tx; `revision` still append-only).

---

## Evidence

| Check | Result |
| --- | --- |
| `npm test` (baseline, start of review) | 34 files / **315 passed / 0 failed**, 19.98s |
| `npm test` (after all probing, tree restored) | 34 files / 315 passed / 0 failed |
| `git status --short` after restoration | empty (verified twice; the one temporary edit to `undo.ts` was reverted byte-identically, which the empty status proves) |
| Zero-`any` grep | 0 hits |

**Verified by execution, not by reading** (temporary probe file `tests/zz-probe.test.ts`, plus one
temporary `console.log` inside `undo.ts`'s group staleness loop; both removed, tree clean):

1. Grouped date undo is **refused on the first click** for a bare-year date text — see C1.
2. Single-field undo is refused for any numeric-looking string value — see C1.
3. The undo revision written for such a value stores a JSON **number** in `revision.new_value` —
   permanent type drift in an append-only log.
4. `_addChildToPerson` with `otherParent.existingId === personId` is rejected by the DB CHECK
   (0 self-unions created) but surfaces as `"Something went wrong — nothing was saved."` — see I2.
5. `personRepo.softDelete` now writes **two** revisions (`deleted_at`, `deleted_by`); undoing the
   `deleted_at` one leaves `deleted_by` populated on a live person — see I3.

---

## 1. Cross-task findings

### C1 — CRITICAL. Undo is permanently refused for any numeric-looking string value, including bare-year dates. (T3 × T5 × the jsonb column definition)

**Files:** `src/lib/actions/undo.ts:357-363` (single-field staleness),
`src/lib/actions/undo.ts:216-224` (group staleness), `src/lib/db/schema.ts:220-221`
(`oldValue`/`newValue` are `jsonb`), `node_modules/drizzle-orm/pg-core/columns/jsonb.js:24-32`.

**Mechanism.** `node-pg` already parses `jsonb` into a JS value. Drizzle's
`PgJsonb.mapFromDriverValue` then parses it **again**:

```js
mapFromDriverValue(value) {
  if (typeof value === "string") { try { return JSON.parse(value) } catch { return value } }
  return value
}
```

So a stored JSON string whose *content* is itself valid JSON — `"1991"`, `"1850"`, `"true"`,
`"null"` — reads back as the number `1991` / boolean / null, not as the string it was written as.
This is a latent representation quirk that existed before the plan and was harmless: pre-plan
`_undoRevision` (`git show d385a57:src/lib/actions/undo.ts`) had **no** staleness check and simply
applied `old_value`.

**What the plan did.** T3 added the staleness guard as a strict `JSON.stringify` equality between
the live column and `rev.newValue`. T5 then replicated it per group member. Both now compare a
string against a number and always fail.

**Verified behaviour** (probe, real DB, real actions):

```
_addEvent(BIRTH, date: '12 March 1990'); _updateEvent(date: '1991')
grouped revisions: date_precision DAY→YEAR, date_start 1990-03-12→1991-01-01, date_text "12 March 1990"→"1991"
live event:        datePrecision YEAR, dateStart '1991-01-01', dateText '1991'   (all three match)

staleness trace:   date_precision  "YEAR"        vs "YEAR"        OK
                   date_start      "1991-01-01"  vs "1991-01-01"  OK
                   date_text       "1991"        vs 1991          MISMATCH  <-- number, not string

undo #1 (any member) -> { ok:false, error:"This has changed since that edit — undo the newer change first." }
undo #2 (any member) -> same
```

Single-field path, same failure:

```
_updatePerson(notes: '1991'); _updatePerson(notes: 'later note')
undo the newest        -> ok   (notes back to '1991')
undo THAT undo         -> { ok:false, "This has changed since that edit..." }
  because the undo revision it wrote is  { old_value: "later note", new_value: 1991 }
```

**Why this is Critical, not cosmetic.**

- A bare year is the single most common date form in genealogy, and `dateFieldsFor` /
  `parseFreeDate` explicitly support it. `_updateEvent` is the **only** production caller of
  `eventRepo.update`, so grouped date undo — the feature T5 shipped — is non-functional for the
  most likely real input.
- One poisoned member kills the **whole** group: the staleness loop runs over every member before
  any write, so a numeric `date_text` makes all five date columns permanently un-undoable.
- The error message is actively false. Nothing has changed since that edit; the user is told to
  "undo the newer change first" when there is no newer change and no path forward.
- The double-parsed value also flows into `applyFieldUpdate` (a JS number written into a `text`
  column) and into the new undo revision's `after` — so `revision` now accumulates rows whose
  `new_value` is a JSON number where the column is text. `revision` rejects UPDATE even for the
  admin role, so those rows can never be corrected.
- It is a **regression**: this exact undo worked before the plan.

**Why no per-task review caught it.** Every test fixture in `tests/undo.test.ts`,
`tests/revision-capture.test.ts` and `tests/audit-regression.test.ts` uses non-JSON-parseable
strings — `'11 May 1923'`, `'between 1850 and 1860'`, `'abt 1850'`, `'changed'`, `'unchanged'`.
T3's reviewer mutation-tested the guard (it does discriminate), T5's reviewer mutation-tested the
per-member loop (it does apply group-wide). Both were right about what they checked. Neither had
reason to vary the *shape of the value*, and only the two tasks in combination make the failure
total.

**Fix direction.** Fix at the source, not at the comparison: define `revision.old_value` /
`new_value` with a `customType` (or `.$type` + explicit `mapFromDriverValue: (v) => v`) so the
already-parsed driver value is passed through unchanged. That closes the staleness comparison, the
`applyFieldUpdate` write, and the recorded `after` value in one place. Patching only the
comparison (e.g. `String(current) === String(newValue)`) leaves points 3 and 4 open.

Regression test to add alongside: an `_updateEvent` round trip with `date: { text: '1991' }`, and
a `person.notes = '1991'` undo-of-undo. Both are red today.

**Data-migration note.** Rows already written with a numeric `new_value` cannot be fixed in place
(`revision` is append-only). This is only tolerable because the phase-1b deploy gate (predecessor
plan Task 11) has not run — fix this **before** that gate, not after.

---

### I1 — IMPORTANT. A removed person's details page renders working "add name" and "add fact" forms. (T6 × the unchanged details page)

**Files:** `src/lib/actions/person.ts:159-160` (`_addName`), `:209-213` (`_addEvent`),
`src/app/(authed)/person/[id]/details/page.tsx:42-54, 73-91`,
`.../_components/NamesList.tsx:34`, `.../_components/FactsList.tsx:63`.

T6 introduced `requireLivePerson` (`family.ts:39-44`) and routed every relationship builder
through it, closing audit-ui-guards #1/#2. `_addName` and `_addEvent` still use a bare
`personRepo.get`, which by design has no `deletedAt` filter (undo depends on that —
`repos/person.ts:17-20`, load-bearing, correctly documented).

The T6 reviewer flagged this and correctly parked it as out-of-brief. What the ledger did **not**
record is how reachable it is. `PersonDetailsPage` deliberately renders a removed person (it uses
`getPersonBundleForDetails`, not the soft-delete-filtered bundle, so the "Undo removal" banner can
be shown). It gates only the Danger Zone on `!isRemoved`. `FactsList` and `NamesList` — and with
them `AddFactForm` and `AddNameForm` — render unconditionally. So attaching a name or a fact to a
removed person needs **no tampering at all**: navigate to a removed person's details page from the
Activity feed and use the form that is right there.

That makes this the same class as audit-ui-guards #1/#2, at the same severity, on a path the
plan's Self-Review marks as closed by T6.

**Fix.** Route both subject reads through a liveness check (lift `requireLivePerson` into a shared
helper — it currently lives in `family.ts`, which `person.ts` does not import), and hide/disable
the two add forms when `isRemoved`. Belt and braces: the server check is the boundary, the UI
change is what stops the user hitting a dead end.

---

### I2 — IMPORTANT. `_addChildToPerson`'s `otherParent` path has no distinct-partner guard; T5's CHECK catches it, but as an opaque 500. (T5 F6 fix × T2/predecessor `_addChildToPerson`)

**File:** `src/lib/actions/family.ts:256-268`.

T5 closed audit-dag F6 in `_addParent` (`family.ts:351-354`) and added the DB-level
`family_union_distinct_partners` CHECK. `_addChildToPerson` guards
`childExistingId === input.personId` and `childExistingId === otherParentId`, but never
`otherParentId === input.personId`, and then does
`unionRepo.create({ partnerAId: input.personId, partnerBId: otherParentId })`.

Verified: submitting `otherParent: { existingId: <same id as personId> }` produces

```
{ ok:false, error:"Something went wrong — nothing was saved." }
self-unions in db: 0
```

The good news is that this is T5's CHECK doing exactly the job the migration's own header claims
("Application-level guards can be bypassed by any future code path that writes `family_union`
directly"). Pre-T5 this path silently created a self-married union — a second, unfixed instance of
F6 that the plan's Self-Review records as closed. So T5 *did* close the data hole, on a path it
never knew about, which is a point in its favour.

The remaining defect is a real one though: an F6-class rejection that reaches the user as
`wrapAction`'s generic catch-all instead of an `ActionError`, and `console.error`s a raw Postgres
23514. Add the missing app-level guard (`if (otherParentId === input.personId) throw new
ActionError("A person can't be their own co-parent.")`) so the CHECK stays a backstop rather than
the primary control.

---

### I3 — IMPORTANT. `deleted_at` and `deleted_by` are written together but recorded as two independently-undoable revisions; T5 built the grouping primitive and it wasn't applied. (T4 × T5 × the unchanged history/activity UI)

**Files:** `src/lib/db/repos/person.ts:36-50`, `src/lib/db/repos/events.ts:119-133`,
`src/lib/actions/undo.ts:321-326`, `src/app/(authed)/app/activity/page.tsx:44-54`,
`src/app/(authed)/person/[id]/details/_components/HistoryList.tsx:23-33`.

Pre-plan, `softDelete` recorded one revision (`deleted_at`). T4 added `deleted_by` capture, so it
now records two. Verified:

```
after _softDeletePerson:  deleted_at null→"2026-08-07T02:16:28.408Z"
                          deleted_by null→"fcb55ebe-…"
undo the deleted_at row:  ok
person after undo:        { deleted_at: null, deleted_by: "fcb55ebe-…" }
```

Three consequences, none of which any single-task review was positioned to see:

1. **A live person carries a stale `deleted_by`.** Harmless to the graph, wrong as audit data.
2. **The Activity feed gains a row reading `deleted_by: (empty) → fcb55ebe-b684-…`** — a raw UUID
   shown to end users, with its own Undo button, next to the meaningful removal row. `summarize()`
   (`undo.ts:126-129`) has no per-field formatting, and T4 didn't revisit it.
3. **T7's lock gate keys on a single field** (`rev.field === 'deleted_at'`, `undo.ts:323`), so
   undoing the `deleted_by` half takes no lock. Benign today because `deleted_by` is not graph-
   relevant, but it is the same single-field assumption as parked item T7(1).

This is exactly the "fields that must move together" problem T5 solved with `revision.group_id`,
five days of work earlier in the same branch. `personRepo.softDelete` / `eventRepo.softDelete`
should pass one `groupId` for the pair; `targetsGraph` should then be evaluated over group members
(which also closes parked T7(1)). Alternatively drop `deleted_by` from the undo WHITELIST and stop
recording it as a user-visible revision — but grouping is the better answer, because it reuses a
mechanism that already exists and is already tested.

---

### M1 — MINOR. Grouped edits render one row and one Undo button *per column*, in two places. (T5 × unchanged UI — expands parked item T5)

**Files:** `src/app/(authed)/person/[id]/details/_components/HistoryList.tsx:23-33` **and**
`src/app/(authed)/app/activity/page.tsx:44-54` (the ledger named only the first).

A date re-parse renders up to five rows with five Undo buttons. Clicking one undoes the whole
group correctly (when C1 doesn't block it), after which the other four hard-error with
`"This has changed since that edit — undo the newer change first."` Fix once, in both renderers:
collapse consecutive rows sharing a non-null `group_id` into a single row with one button and one
combined summary.

### M2 — MINOR. `undo.ts` and `family.ts` idiom drift after 4+ tasks each.

Both files stayed coherent — no contradictory patterns, guards consistently placed before writes,
lock consistently first. Two small inconsistencies:

- `undo.ts:266, 269` pass `rowTenantId` (read off the target row) to `clearPreferredNames` /
  `clearPreferredEvents`, while every other `recordRevisions` call in the file passes
  `ctx.tenantId`. Under RLS these are always equal, so this is style, not a bug — but it reads as
  if one of them is load-bearing.
- The single-field and group paths in `undo.ts` now duplicate three blocks nearly verbatim
  (staleness, family_union cycle, is_preferred demotion-restore). T5's reviewer was right to
  insist the group path keep all three; the residue is ~40 lines of parallel logic that will drift.
  A shared `applyOneRestore(tx, ctx, tableName, recordId, member, target)` would collapse it.

### M3 — MINOR. Stale comment: `family.ts:24-30`.

The STANDING SECURITY RULE block still says ids are re-checked "via `personRepo.get` /
`unionRepo.get`". After T6 the person side goes through `requireLivePerson`. The accurate block
sits directly below at `:31-38`, so the file contradicts itself in ten lines.

### Cross-task interactions checked and found CLEAN

Recorded so a future reader doesn't redo them:

- **T1 guard ↔ T3/T5 undo whitelist.** The guard excludes soft-deleted *unions* on the stated
  grounds that `family_union.deleted_at` is not undo-whitelisted. Confirmed: the `family_union`
  whitelist (`undo.ts:43-45`) is `partner_a_id, partner_b_id, type, is_current` — no `deleted_at`.
  `child_link`'s is relationship fields only. The premise still holds after T3/T4/T5 all edited
  that table. No code path anywhere sets `family_union.deleted_at` (no `softDelete` on
  `unionRepo`), so the excluded-edge case is unreachable in both directions.
- **T1 guard ↔ T6 liveness.** `personRepo.get` is still byte-identical to base and still
  unfiltered; `requireLivePerson` wraps it at the call sites instead. `undo.ts:74`'s dependency on
  the unfiltered read survives.
- **T2 picker switch ↔ T6.** `add/[relation]/page.tsx` now excludes via the uncapped,
  soft-delete-**inclusive** sets. Removed people are already absent from `listPeople`, so the only
  behavioural delta is that people reachable *through* a removed person are now excluded — which
  is the F3 property, intended.
- **T5 CHECK ↔ T3 undo of a partner slot.** `applyFieldUpdate` could in principle drive a 23514.
  Traced every writer of `partner_a_id`/`partner_b_id`: only `_addParent`'s open-slot fill, whose
  revisions always have `old_value = null`. Restoring null can't collide. Not reachable.
- **T7 lock ↔ T5 group dispatch.** `targetsGraph` is computed from `rev` alone and taken before
  every subsequent read including `_undoRevisionGroup`'s member select. Lock ordering holds.
- **T7 lock re-entrancy ↔ T2 delegation.** `_addChildToPerson`/`_addSibling` → `_addChild` takes
  the key twice in one transaction; T7's reviewer confirmed re-entrancy directly against Postgres.
- **T8 allowlist ↔ T2's page change.** `page.tsx` now imports `db/queries/graph-guard.ts`, which
  reaches the client only via `db/tenant.ts` — an allowlist member, so the BFS stops there. No new
  offender, and the boundary test still discriminates (T8's re-review mutation-tested it).
- **T4 demotion-restore ↔ T5 group path.** Both `is_preferred` blocks present and symmetric;
  `is_preferred` revisions carry `group_id = null`, so today they always take the single-field
  path. Confirmed by reading, not assumed.

---

## 2. Triage of the parked minor findings

| # | Item (ledger line) | Verdict | Rationale |
| --- | --- | --- | --- |
| T1a | Forced-cycle termination test covers only `descendantIdsForGuard`, not `ancestorIdsForGuard` | **fix later** | The visited-array is shared, but the two directions use different JOIN clauses (`graph-guard.ts:29-38`). Upward termination on a corrupt graph is genuinely untested. Cheap to add. |
| T1b | Depth-cap test proves 14 > 12 but doesn't pin the boundary | **won't fix** | The property under test is "uncapped". Pinning 12 vs 13 would assert a number the guard deliberately doesn't have. |
| T2c | `_addSibling` re-runs the cycle check `_addChild` performs immediately after | **won't fix** | Redundant but not wrong, and it carries a better-targeted error message ("already an ancestor — they can't also be a sibling") than `_addChild`'s generic one. Removing it trades a user-facing message for a few ms. |
| T2d | `assertNoCycleForUnionPartner` in `_addParent`'s open-slot multi-child branch has no dedicated test | **fix later** | Real coverage gap on a Critical-class guard. T9's suite doesn't reach it either. File it with T1a. |
| T2e | `findSingleParentUnion` has no `ORDER BY` | **fix later** | Unreachable via the current action set, but it's a one-line `.orderBy(familyUnion.createdAt)` that makes the #5 fix deterministic. Bundle with the next family.ts touch. |
| T2f | Rejected child-add resets the "Which family?" radio | **won't fix** | Pre-existing UX, correctly scoped out. Belongs in a UX ticket, not this branch. |
| T3g | `as Record<string, unknown>` cast at `undo.ts:357` | **won't fix** | Type assertions are the sanctioned escape and it is documented in place. The alternative (index signature on the row union) would be worse. |
| T3h | Plan says `undo.test.ts` has 11 tests; it has 14 | **won't fix** | Historical plan doc. Editing it now rewrites the record. |
| T4i | `EventPatch` still types `isPreferred` as settable through `eventRepo.update` | **FIX NOW** | Controller pre-flagged, correctly. `eventRepo.update`'s raw `.set` bypasses `clearPreferredEvents`, so a future caller silently reopens audit-dataloss C2 — and unlike the undo path, nothing would fail. `EventPatch = Partial<Pick<Event, ...>>` minus `isPreferred` (`repos/events.ts:10-12`) makes it a compile error instead of a landmine. One line, zero runtime cost, permanent. |
| T5j | Group path doesn't re-check `redacted` per member | **won't fix** | `redact` is a per-`recordRevisions`-call flag, so every member of a group shares it; `contact_method` is caught by the `tableName` check on `rev`, and the member loop proves all members share `rev.tableName`. Structurally unreachable, not merely unreached. |
| T5k | `HistoryList` renders 5 rows × 5 Undo buttons per date group | **FIX NOW** | Only user-visible defect on the list, and it is worse than recorded: the same bug is in `app/activity/page.tsx:44-54` too. See M1. Collapse on `group_id` in both renderers. |
| T6l | `family.ts:24-30` STANDING SECURITY RULE comment is stale for the person side | **FIX NOW** | Cosmetic in isolation, but it is the file's security-boundary documentation and it now contradicts the accurate block ten lines below. Comment drift on a security invariant is how the next person gets it wrong. One-line edit. |
| T6m | `_addName`/`_addEvent` have no liveness check | **FIX NOW** (upgraded to Important) | Not a tampering-only path: a removed person's details page renders both add forms through plain navigation. See I1. |
| T7n | `targetsGraph`'s person conjunct evaluated on the clicked revision, not group members | **fix later** | Unreachable today (only `event` groups exist) and I3's fix — grouping `deleted_at`/`deleted_by` — would make it reachable, so fix it *as part of* I3 rather than standalone. |
| T7o | `tenant.ts:19` — lock is only sufficient under READ COMMITTED | **FIX NOW** | Correctly identified as the cheapest high-value item on the list. A future `isolationLevel: 'repeatable read'` on `withTenant` reopens the race with every test green — there is no test that can catch it, which is precisely why a comment is the right control. One sentence in the `lockTenantGraph` header naming `withTenant`'s isolation level as a load-bearing dependency. |
| T7p | `_softDeletePerson` writes `person.deleted_at` without the lock | **FIX NOW** | Benign today (the guard is soft-delete-inclusive, so no cycle is reachable), but it is a one-line `await lockTenantGraph(tx, ctx.tenantId)` at `person.ts:288` and it restores the stated invariant "every writer of a graph-relevant column takes the lock". Leaving it means the invariant is already false the day it ships, and the next reader can't rely on it. |
| T7q | `graph-concurrency.test.ts:56` never asserts a waiter actually blocked | **won't fix** | The ledger's own reasoning is right — a timing assertion is flaky in CI, and the test's real protection came from the reviewer's lock-removal mutation, which is recorded. |
| T9r | Each rejecting call runs in its own `withTenant`, so rollback alone satisfies a naive "no partial rows" | **won't fix** | The state assertions still catch wrong-reason rejections, and F4's "zero `undo:<R2>` revisions" is the one that needed to distinguish. Restructuring to share a transaction would collide with the frozen-`now()` gotcha. |
| T9s | Tests assert exactly-one preferred vs the brief's at-least-one | **won't fix** | Deliberate tightening, matches what T4 fix-round-1 established. The brief's weaker form would let a two-preferred regression through. |
| T9t | Test 2 carries the sequence past the rejection | **won't fix** | Deliberate and correct — the audit's claim was that the cycle is *latent* after step 3, so step 4 is the assertion that matters. |

**Summary: 6 fix now (T4i, T5k, T6l, T6m, T7o, T7p), 4 fix later (T1a, T2d, T2e, T7n), 10 won't fix.**

---

## 3. Does the plan deliver what the Self-Review claims?

Spot-checked the plan's mapping (`docs/superpowers/plans/2026-08-06-phase-1b-hardening.md:1086`)
against the working tree.

**Closed in production code, confirmed:** DAG F1 (`family.ts:207-214`, per-partner loop),
F2 (`queries/graph-guard.ts` uncapped + picker switched at `page.tsx:48-52`),
F3 (guard walk includes soft-deleted people; only unions filtered),
F4 (`undo.ts:368-372` + `:237-243`), F5 (`undo.ts:357-363` + `:216-224`),
F6 (`family.ts:351-354` + `drizzle/0003`), F7 (`family.ts:190-195`),
dataloss C1/C2 (`names.ts:19-33`, `events.ts:40-60`, both recording revisions),
deletedBy capture (`repos/person.ts:41-49`, `repos/events.ts:124-132`),
date-group undo (delivered by T5 rather than T3 — documented controller deviation, not a defect),
ui-guards #3 (`person.ts:87-103`, fresh in-tx membership read), #4, #5 (`family.ts:280-283`),
#6 (real prior `deletedAt` captured), #7 (the staleness check).

**Claimed closed but only partly closed:**

- **ui-guards #1/#2 → T6.** Closed for `family.ts` (the only files the audit named), **not** for
  `_addName`/`_addEvent`, which are reachable through the UI with no tampering. See I1. The
  Self-Review's one-line mapping reads as "soft-deleted editability: closed"; it is not.
- **DAG F6 → T5.** Closed for `_addParent` at the app layer and for everything at the DB layer.
  `_addChildToPerson`'s `otherParent` path is caught only by the CHECK. See I2.

**Closed only by a test, not by production code:** T8 and T9 — but both are declared as test-only
in the plan itself, so that is honest, not a gap. T8's allowlist-aware BFS carries two real
positive controls (`tests/import-boundary.test.ts:238-252, 254-296`) and was mutation-tested by
its re-reviewer; T9's five sequences were each verified red-on-revert.

**Materially undermined by C1:** F5 ("undo is a checked write") and the date-group feature are
present in code and pass their tests, but do not work for a common real input. The finding is
recorded against T3/T5 above rather than against the mapping, since the mapping is accurate about
what was *built*.

---

## 4. Quality of the whole

**Good.** The `db/queries` (pure) vs `actions` (throwing) split for the guard was the right call
and is the single best structural decision in the branch — it kept the dependency direction clean
under pressure from three consuming tasks. Comments are unusually load-bearing and mostly accurate:
`queries/graph-guard.ts:4-23`, `drizzle/0003_graph_integrity.sql:1-19` and `undo.ts:249-261` each
explain a decision that would otherwise look like a mistake. The `IS DISTINCT FROM` deviation and
its live truth-table verification is exemplary. No dead code found; `traversal.ts` is still used
(by display queries and its own tests) and correctly *not* used by any guard.

**Needs attention.** M2 (idiom drift and ~40 lines of parallel logic in `undo.ts`), M3 (stale
security comment in `family.ts`), and `summarize()` (`undo.ts:126-129`) which now renders raw UUIDs
to end users because T4 started recording `deleted_by` and nobody revisited the formatter.

---

## Recommended sequence

1. **C1** — fix the jsonb round-trip at the column definition, add the two red regression tests.
   Blocks the phase-1b deploy gate.
2. **I1** — liveness check on `_addName`/`_addEvent`, hide the forms when removed.
3. **I3 + T7n** — group `deleted_at`/`deleted_by`, evaluate `targetsGraph` over group members,
   and give `summarize()` per-field formatting so no raw UUID reaches the Activity feed.
4. **I2** — app-level co-parent guard in `_addChildToPerson`.
5. **The five remaining fix-nows** — T4i (`EventPatch`), T5k/M1 (collapse groups in both
   renderers), T6l (comment), T7o (isolation-level comment), T7p (lock in `_softDeletePerson`).
6. File T1a, T2d, T2e as follow-ups.

The four "fix later" items and the ten "won't fix" items do not gate anything.
