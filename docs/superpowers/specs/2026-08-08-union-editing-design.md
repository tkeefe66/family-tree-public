# Union editing — divorce, marriage corrections, marking a union married (design)

Written 2026-08-08, closing the two gaps recorded in `docs/GATE-person-profile.md`.

---

## Starting cold from this document

This spec is approved and ready to plan. **Next step: write an implementation
plan with `superpowers:writing-plans`, then execute it with
`superpowers:subagent-driven-development`.** Do not start coding from this
document directly.

**Where things stand (2026-08-08):**

- Phases 0, 1a, 1b, 1c and the person-profile work are all shipped and verified
  against production. `main` is deployed; there is no in-flight branch.
- Suite: **53 files / 509 tests**, `tsc` clean, `npm run lint` 0 errors (1 known
  pre-existing warning in `tests/rls-isolation.test.ts` — leave it).
- Production: Postgres 18.4, migrations 0000–0008 applied, one tenant
  ("Keefe Family"), one member, one live person (Tom Keefe). App at
  `https://family-tree.tomkeefe.ai`; Railway autodeploys every push to `main`,
  so **feature work belongs on a branch**.

**Read these first — they carry the conventions and the traps:**

- `AGENTS.md` — this is a modified Next.js 16.3; read `node_modules/next/dist/docs/`
  before writing framework code (`middleware.js` is `proxy.js` here).
- `docs/GATE-person-profile.md` — the two gaps this spec closes, and four bug
  classes that a green test suite did not catch.
- `docs/GATE-phase-1b.md` and `docs/GATE-phase-1c.md` — earlier verified state.

**Hard-won traps, all previously shipped as bugs in this repo:**

- **Value exports crossing the `'use client'` boundary fail silently** —
  `undefined` at runtime, invisible to `tsc`, `npm run build` and every test.
  Client components import **types** only from server modules.
- **Writing into an uncontrolled input programmatically** needs the native
  prototype setter; React's tracker swallows the synthetic `input` event
  otherwise and `onChange` never fires. See `src/app/ui/DateField.tsx`.
- **Migrations must reach production before the code does.** Code-first means
  `42703` on every affected read — a total outage, not a degradation. (This spec
  needs no migration.)
- **`drizzle-kit push` / `introspect` must never run against production** — the
  `sex_at_birth` enum order differs between the live DB and the snapshots, and
  those commands emit `DROP TYPE` plus a full `person` table rewrite. See
  `drizzle/0007_gender_values.sql`.
- **Watch for vacuous tests.** This plan's predecessors shipped two: one passed
  with the value under test hardcoded, another was satisfied by a row the fixture
  wrote during setup. Ask of every assertion: *would this fail if I deleted the
  behavior it names?* Verify by applying the mutation, not by reading the test.

**Non-negotiable invariants:** zero `any` (type assertions are the sanctioned
escape); soft delete only (`app_rw` has no DELETE grant); `revision` is
append-only; every client-supplied id verified through a tenant-scoped read
before any write (FK checks bypass RLS); no direct db access from `src/app/**`
(enforced by `tests/import-boundary.test.ts`, whose allowlist is sorted and
compared with `toEqual`); never `Promise.all` two queries sharing one `tx`.

---

## Context

The person-profile work shipped with two holes, both stemming from the same
absence: **there is no way to edit a union after it is created.**

1. **Divorce is unreachable.** `setUnionEventAction` shipped with no caller, so
   `DIVORCED` can never be derived. Worse, the person-level add-fact list still
   offers "Divorce", and recording one there shows "Divorce — 1975" in Facts
   while Marital status directly below still reads "Married" — because divorce is
   a property of a *union*, not a person. That contradiction is visible today.
2. **Marriage details are write-once.** The only writer is spouse creation. A
   wedding-date typo is uncorrectable, a wedding learned later is unrecordable,
   and a union scaffolded by adding a child or parent (type `UNKNOWN`) can never
   be marked married at all.

Capture-first — the premise that partial knowledge is always recordable —
currently holds at creation and nowhere after. This closes that.

## Scope

**In:** a union page at `/union/[id]`; editing relationship type; recording,
correcting and clearing marriage date and place; the same for divorce; marking a
union as ended; removing the person-level "Divorce" fact option.

**Out:** editing partner slots (who is married to whom — that is a
relationship-graph change with cycle implications, not an attribute edit);
deleting a union; contacts (Plan B); role management.

## Decisions

**The union gets its own page at `/union/[id]`.** A union belongs to two people,
so hanging its editor off one partner's details page would make the same record
editable from two places — the shape that produced the "partnership displaying
Married" contradiction. One page per couple, reached from the `⚭` line on either
partner's tree view.

**The person-level "Divorce" fact option is removed.** With a real union path it
is redundant *and* it is the source of the current contradiction. Divorce becomes
recordable in exactly one place, where "divorced from whom" is answerable.
Existing person-level DIVORCE events stay readable — this removes an input, not
data. (Production has none.)

**Type changes are allowed but refused when they would contradict.** Anything →
`MARRIAGE` is always allowed; that is the gap being fixed. **Leaving `MARRIAGE` is
refused while a live MARRIAGE event exists on the union**, with a message saying
to clear the marriage date and place first. This follows the rule the last review
upheld: never silently drop a recorded fact, and never forge a claim nobody made.

Stated that way deliberately, in two respects. It keys off the *departure*, not
the destination: `MARRIAGE` → `UNKNOWN` is as reachable from this page's picker as
`MARRIAGE` → `PARTNERSHIP`, and it produces precisely the contradiction described
in Context — the union line rendering "Married 1962" while the summary derives
something else. `assertMarriageAllowedOn` already refuses *any* non-`MARRIAGE`
type, so departure-keyed is the rule the code actually holds; naming only
`PARTNERSHIP` leaves a hole the enum walks straight through.

And it keys off the *event*, not the fields. "A date or place exists" and "a
MARRIAGE event exists" coincide today only because capture-first writes no event
when both are blank. The event is the durable form of the condition, and the only
form a guard can read directly.

**Recording a divorce also ends the union**, in the same transaction, and the UI
says so before you submit. `deriveMaritalStatus` already excludes a union with a
divorce event from "current", so leaving `is_current = true` would not change the
derived status — but it would leave the stored row saying two things at once.
An explicit, stated side effect is preferable to incoherent data or a hidden one.

**Clearing a divorce does not un-end the union.** The `is_current = false` that
recording it set stays set, so the derived status stays `DIVORCED` —
`deriveMaritalStatus` returns it on `!isCurrent` alone
(`src/lib/domain/marital-status.ts:34`). The asymmetry is intentional: the
relationship did end, and quietly marking it current again would forge exactly the
kind of claim the refusal rule above exists to prevent. Someone who wants it
current again says so in the Status section. The UI states this where the divorce
is cleared, on the same principle that made the ending side effect explicit.

**Clearing a date or place soft-deletes the event**, never DELETEs it —
`app_rw` has no DELETE grant and the project is soft-delete-only throughout.

## Data model

**No schema change** — every column this needs is already there. But three pieces
of *code* it needs are not, and each is a task in its own right. Do not read the
"already in place" list below as "the write paths are ready."

**Already in place:**

- `family_union.type` and `is_current` — writable via `unionRepo.update`
  (`src/lib/db/repos/unions.ts:27`) and both on `undo.ts`'s `family_union`
  whitelist, so type and ended-state changes are undoable.
- Marriage and divorce are `event` rows with `subject_type = 'UNION'`, carrying
  the full fuzzy-date column set and `place_id`.
- `_setUnionEvent` (`src/lib/actions/family.ts:227`) verifies the union through a
  tenant-scoped read and refuses a `MARRIAGE` event on a non-marriage union via
  `assertMarriageAllowedOn`.

**Missing, and needed:**

1. **`_setUnionEvent` can only create.** Its single write is `eventRepo.create`,
   and the blank-date-and-place case returns `{ eventId: null }` — a silent no-op,
   not a clear. Correcting and clearing both need new semantics: find the
   preferred live event for `(union, type)` and **update it in place**
   (`eventRepo.update`, passing a `groupId` so the date-field revisions group as
   one undo), and treat blank-both as **soft-delete-if-present**
   (`eventRepo.softDelete`) rather than a no-op return.

   Upsert explicitly — *not* "create another one." `eventRepo.create` with
   `isPreferred: true` calls `clearPreferredEvents`, so a second event would
   display correctly while leaving a demoted ghost row behind and a history that
   reads like two weddings. A correction is one assertion revised, and the
   revision log is where that shows up.

   The page edits the preferred event only. Unions carrying several MARRIAGE
   events are already possible — `loadUnionEvents` runs them through
   `pickPreferred` (`src/lib/db/queries/profile.ts:251`) — and the others are
   competing assertions, not mess to clean up here.

2. **`EVENT_TYPE_ORDER` has to split in two.** `FactsList` builds its groups by
   mapping over that array (`FactsList.tsx:30`), so an event whose type is absent
   from it does not render *at all*. Deleting `DIVORCE` from the one shared list
   would hide every existing person-level divorce — the exact opposite of the
   promise above that this removes an input, not data. So: the display order keeps
   `DIVORCE`, a new add-fact order drops it, and `AddFactForm`
   (`AddFactForm.tsx:42`) switches to the latter.

3. **`FocusBundle.unions` carries no id.** Its entries are
   `{ partner, marriage, type, children }` (`src/lib/db/queries/profile.ts:72`),
   and the tree view says so outright — *"FocusBundle's unions have no stable id"*
   (`src/app/(authed)/person/[id]/page.tsx:174`). The `⚭` line cannot link to
   `/union/[id]` until that query returns one. Add `unionId`, and retire the stale
   comment and the index-as-key along with it. The details page is unaffected:
   `ProfileBundle.ownUnions` already carries the whole `FamilyUnion`.

## Flows

### The union page

`/union/[id]`, inside `(authed)`. Header names both partners — "Gate Profile and
Robin Nakamura" — falling back gracefully when a partner slot is empty or the
partner has been soft-deleted, which the profile work established can happen. The
empty-slot case is not an edge case here: a union scaffolded by
`_addChildToPerson`/`_addParent` is exactly the `findSingleParentUnion`
(`family.ts:107`) shape with `partner_b_id` NULL, and it is also the union the
headline test walks. One fixture covers both.

Sections:

- **Relationship type** — Married / Partners / Unknown, with the refusal rule above.
- **Marriage** — date (free text + the existing `DateField` picker) and place.
  Visible only when the type is Married, consistent with the add-spouse form.
- **Divorce** — date and place, plus a stated note that recording it marks the
  marriage as ended. Visible only when the type is Married.
- **Status** — whether the union is current, editable directly for the case where
  a relationship ended without a divorce record.

Reached from the `⚭` line on the tree view of either partner.

### Guards

The `unionId` comes from the URL, so it is verified through a **tenant-scoped
read** before anything renders — FK checks bypass RLS, so that read is the
boundary, not the FK. Same rule the invite work's `?added=` banner follows.

A soft-deleted union is refused rather than edited.

### Write ordering within one submit

A single submit can carry both a type change and a marriage date — marking an
`UNKNOWN` union married and dating the wedding in one go is the headline case this
spec exists for. `_setUnionEvent` asserts against the union's **stored** type
(`family.ts:244`), never a caller-supplied one, so **the type write lands first**,
in the same transaction. Reversed, the marriage write is refused on a union the
user has just marked married — a self-inflicted failure on the primary flow.

## Testing

- Type change: `PARTNERSHIP` → `MARRIAGE` succeeds. Leaving `MARRIAGE` is refused
  while a live MARRIAGE event exists, and succeeds once cleared; the refusal
  writes nothing. **Cover both destinations** — `PARTNERSHIP` *and* `UNKNOWN`. A
  test that only asserts the `PARTNERSHIP` case passes against the enum hole this
  spec was revised to close.
- Marriage details: recorded on a union that had none (the write-once gap);
  corrected; cleared, soft-deleting the event rather than deleting the row.
- Correction updates rather than duplicates: after correcting a date, the union
  has exactly one live MARRIAGE event and its `id` is unchanged. Assert the id,
  not just the count — a create-and-demote implementation leaves one *preferred*
  event too, and a count of live rows alone would not separate them.
- Divorce: recorded, derives `DIVORCED`, and sets `is_current = false` in the same
  transaction — assert both, since the status would derive correctly even if the
  flag were missed.
- Clearing a divorce soft-deletes the event and leaves `is_current = false`; the
  derived status stays `DIVORCED`. This is the asymmetry Decisions states, so it
  is asserted rather than left to be discovered.
- Type change plus marriage date in one call: an `UNKNOWN` union ends up
  `MARRIAGE` with the date recorded, not refused — the write-ordering rule above.
- A union scaffolded by `_addChildToPerson`/`_addParent` (type `UNKNOWN`) can be
  marked married and then carry a marriage date — this is the gap, so it gets a
  test that walks the whole path.
- Cross-tenant `unionId` is refused and writes nothing.
- Every change lands in history and undoes — union type and `is_current` are
  already whitelisted; assert the round trip rather than assuming it.
- Person-level "Divorce" is gone from the add-fact options, **and** an existing
  person-level DIVORCE event still renders. These are two assertions against two
  different lists now (Data model #2). Verify the second by mutation: drop
  `DIVORCE` from the *display* order and confirm the test goes red. Conflating the
  two lists is the whole failure mode, so a test that cannot tell them apart is
  worth nothing here.

Two failure modes this project has produced before, worth stating: a test that
passes whether or not the guard exists (seed a second tenant, or assert on values
rather than counts), and an assertion satisfied by fixture noise (scope by
`record_id` and `field`, never a bare `count(*)`).

## Deferred

Editing partner slots; deleting a union; a union's own story/media; "single" as a
derived state; the `sex_at_birth` → `gender` rename.
