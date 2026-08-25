# Final fix round — phase 1b hardening

Responds to `final-review.md` (verdict CHANGES_REQUESTED). Single sanctioned fix round.

**Status: complete.** All in-scope items fixed. Nothing was found wrong or riskier than
described; nothing was forced; no existing assertion was weakened.

| | |
| --- | --- |
| Baseline (`4abb9ef`) | 34 files / 315 passed / 0 failed |
| Final | 34 files / **333 passed / 0 failed** (18 new) |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors (1 pre-existing warning, `tests/rls-isolation.test.ts:4`, untouched file) |
| `git status --short` | empty |

## Commits

| sha | scope |
| --- | --- |
| `3a85c43` | C1 — jsonb double-parse |
| `27e51ce` | I1, I2, T6l, T7p, T7o |
| `c8c4135` | I3, T7n, M1/T5k, T4i |

---

## C1 — jsonb double-parse (CRITICAL)

**Fixed at the column definition.** `src/lib/db/schema.ts:9-41` adds a `jsonbValue`
`customType` — `dataType: () => 'jsonb'`, `toDriver: JSON.stringify` (byte-identical to
`PgJsonb.mapToDriverValue`), `fromDriver: (v) => v`. drizzle's `jsonb()` is no longer imported
into the file at all, so the trap cannot be re-introduced by adding a column.

Applied to **every** jsonb column in the schema, not just the two named:

- `revision.old_value`, `revision.new_value` — the reported defect.
- `media.exif`, `media_tag.bounding_box` — same exposure, fixed rather than excused. Neither is
  read or written by any code path today (grepped `src`, `tests`, `scripts`: declaration only),
  so this is pre-emptive, and the type they expose is unchanged (`unknown` either way).

Write behaviour is unchanged, and `getSQLType()` is still `jsonb`, so **no migration**:
drizzle-kit serializes a `customType` by its `dataType` string, which
`drizzle/meta/*_snapshot.json` already demonstrates for the pre-existing `bytea` customType
(`"type": "bytea"`). The staleness comparison was deliberately **not** loosened — a coercing
equality would have re-opened the audit-dag F5 lost-update hole that check exists to close.

### Regression tests (`tests/undo.test.ts`, describe `jsonb round-trip … (C1)`)

- `'1991'`, `'true'`, `'null'`, `'0.5'` — parameterised round trip through
  `_updatePerson` → `listRevisionsFor`. Asserted with `toBe`, plus an explicit
  `typeof === 'string'`; `toEqual(1991)` would have passed on the number, and the type *is* the
  bug.
- `'007'` — **control**, documented as such in place. Leading zeros are illegal JSON, so
  `JSON.parse` threw and the old double-parse handed the string back untouched. It passed before
  and after. Pinned so it is never mistaken for coverage of the case that failed.
- Undo-of-undo through `person.notes = '1991'` — the single-field path.
- `_updateEvent` with `date: { text: '1991' }` then undo — the grouped date path, the headline
  case.

### Discrimination check — performed

Reverted `fromDriver` to drizzle's exact body
(`if (typeof value === "string") { try { return JSON.parse(value) } catch { return value } }`),
re-ran `tests/undo.test.ts`, restored, re-ran.

```
with the bug restored:  6 failed | 19 passed
  expected 1991 to be '1991'     // Object.is equality
  expected true to be 'true'
  expected null to be 'null'
  expected 0.5 to be '0.5'
  undo-of-undo …            Error: This has changed since that edit — undo the newer change first.
  bare-year date group …    Error: This has changed since that edit — undo the newer change first.
after restoring:        25 passed
```

The `'007'` control stayed green through the mutation, as intended. The two undo failures
reproduce the review's exact false error message.

### Do already-written rows need repair?

**Effectively read-side only; no repair needed, and none is possible for the one write-side
residue.**

- The write path was always correct. `recordRevisions` serialises real JS column values through
  `JSON.stringify`; nothing about `toDriver` changed.
- One write-side residue exists in principle: `_undoRevision` recorded
  `after: { [jsKey]: toJsonValue(value) }` where `value` came from the double-parsed
  `rev.oldValue`, so an undo that *restored* a JSON-parseable string wrote a JSON **number**
  into `revision.new_value`. Such a row stays un-undoable after this fix, and `revision` rejects
  UPDATE even for admin, so it cannot be corrected in place.
- **No such row exists.** Checked the dev database directly: `revision` holds **0 rows** total
  (`SELECT count(*) FROM revision` → 0; `count(*) FILTER (WHERE reason LIKE 'undo:%')` → 0), and
  the test database is truncated per test. The phase-1b deploy gate has not run, so there is no
  production data. Fixed before the gate, as the review required.
- Live domain columns were never wrong: `applyFieldUpdate` passing the number `1991` to a `text`
  column is sent by node-pg as `'1991'`.

---

## I1 — `_addName` / `_addEvent` bypassed the liveness guard

`requireLivePerson` moved from `family.ts` to `src/lib/actions/person.ts:27-45` and now guards
both. It had to move rather than be imported: `person.ts` cannot import `family.ts`, because
`family.ts` already imports `_createPerson` from `person.ts` — the dependency runs one way. No
new module was created. `family.ts` imports it back and its local copy is gone.

UI half also done, per the review's belt-and-braces direction: `FactsList` and `NamesList` take
`isRemoved` and skip `AddFactForm` / `AddNameForm`. The server check is the boundary; the UI
change is what stops a user reaching a dead end from the removed-person details page they can
already navigate to.

Tests (`tests/actions-person.test.ts`): both actions reject a removed person and write nothing;
a third case pins that both still work for a live person, so the guard is on removal rather than
on the read. **Mutation-verified** — reverting to `personRepo.get` makes both resolve instead of
reject.

## I2 — `_addChildToPerson` self-coparent

`family.ts` rejects `identityIdOf(input.otherParent) === input.personId` before `resolvePerson`,
so nothing is created or touched, matching `_addParent`'s existing shape. T5's
`family_union_distinct_partners` CHECK stays as the backstop rather than the primary control.

Test asserts the exact message `"A person can't be their own co-parent."`, zero self-unions, and
that no person was created. **Mutation-verified** — removing the guard restores
`"Something went wrong — nothing was saved."` verbatim, exactly as the review reported.

## I3 + T7n — soft-delete's two revisions

`personRepo.softDelete` and `eventRepo.softDelete` now pass one `groupId` for the
`deleted_at`/`deleted_by` pair, so either half undoes both through the existing
`_undoRevisionGroup`.

**T7n.** `_undoRevision` now reads the group's members *before* the lock and evaluates
`targetsGraph` over them (`members.some((m) => m.field === 'deleted_at')`), passing the already-
read members down to `_undoRevisionGroup` rather than having it re-query. Reading before the
lock is safe and necessary, and is documented in place: `revision` is append-only (the DB rejects
UPDATE even for admin), so that read is not half of any check-then-write and cannot go stale —
while the lock decision has to know which fields the undo will actually apply. Every read of the
**target row** still comes after the lock.

Third consequence (the raw UUID in the Activity feed) is closed two ways: the row no longer
renders separately (M1 below), and `summarize()` now knows `deleted_by` holds an `app_user` id
and renders a display name, reusing the join `attachChangedByNames` already performs.

Tests: group shape (two revisions, one non-null shared `group_id`); undoing **either** member
clears both columns and restores visibility, for person and for event.
**Mutation-verified** — dropping the `groupId` leaves `deleted_by` set after undo and splits the
feed row back into two.

## Parked minors ruled "fix now"

- **T4i** — `isPreferred` removed from `EventPatch` (`repos/events.ts:10-18`) with a comment
  explaining why. No caller passed it (grepped); a future one is now a compile error rather than
  a silent `clearPreferredEvents` bypass.
- **T5k / M1** — `collapseRevisionGroups` (exported from `undo.ts`) folds each group into one row
  with one button, applied in **both** renderers. It keeps the first member's id — any member
  routes through `_undoRevisionGroup` — and joins the member summaries so nothing is hidden.
  Grouped by `group_id` rather than by adjacency, because members share a `changed_at` exactly
  (frozen `now()` per transaction) and their relative order in the result is not guaranteed.
  Applied in the renderers rather than in `listRecentRevisions`/`listPersonHistory`: the details
  page's removal banner needs the uncollapsed list to find the `deleted_at` revision, and for the
  same tie-ordering reason the collapsed representative cannot be relied on to be that row.
- **T6l** — `family.ts`'s STANDING SECURITY RULE block rewritten to describe what the file
  actually does (person ids through `requireLivePerson`, union ids through `unionRepo.get`); the
  duplicate accurate block below it is now redundant and was folded in.
- **T7o** — comment added to `lockTenantGraph` naming READ COMMITTED as a load-bearing
  dependency and explaining the mechanism (the waiter is saved by seeing the winner's *committed*
  rows; a frozen REPEATABLE READ snapshot would not show them). **Also made executable**, as
  asked: `tests/graph-concurrency.test.ts` asserts `SHOW transaction_isolation` inside
  `withTenant` is `read committed`. Not flaky — no timing involved, just the session's effective
  level — and it is not a tautology: without it, adding an `isolationLevel` to `withTenant` would
  reopen the race with the existing concurrency test still green, since exactly one call still
  succeeds either way.
- **T7p** — `lockTenantGraph` added as the first statement of `_softDeletePerson`.

## Out of scope, untouched

M2, T1a, T2d, T2e, and everything the review marked "won't fix".

## Concerns

1. **`revision` rows written by a future undo of a numeric-looking value are still
   un-undoable — but none exist.** Covered above; recording it here because it is the one thing
   this fix cannot repair retroactively, and the deploy gate is what keeps it at zero.
2. **`collapseRevisionGroups` is presentation-layer, so it is not enforced.** A third renderer
   added later would reintroduce the N-buttons defect. Both current renderers are fixed and the
   helper is the obvious thing to reach for, but nothing fails if someone doesn't.
3. **The combined group summary joins members in result order**, which is unspecified for rows
   sharing a `changed_at`. Cosmetic — field order within one collapsed row may vary between
   loads. Tests assert containment rather than exact text for that reason.
4. **`media.exif` / `media_tag.bounding_box` are fixed but unexercised** — no code reads or
   writes them yet, so the fix there is asserted by construction (identical `customType`), not by
   a test.
5. **M2 remains**, as instructed: `_undoRevision` and `_undoRevisionGroup` still carry three
   near-verbatim parallel blocks. This round added one more shared line of context between them
   (the hoisted `members` read), which slightly reduces the drift surface but does not remove it.
