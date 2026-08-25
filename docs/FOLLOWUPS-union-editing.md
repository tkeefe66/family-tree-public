# Union editing — follow-ups

Residual findings from the union-editing branch (merged to `main` at `0c3f769`,
2026-08-09). Everything here was surfaced by review, judged deferrable, and
consciously not fixed on that branch. Recorded because none of it is visible in
the git history — the reasoning lived in the execution ledger, which is scratch.

See `docs/GATE-union-editing.md` for what was and was not verified, and
`docs/superpowers/specs/2026-08-08-union-editing-design.md` for the design.

---

## FIXED 2026-08-10 (`72dbc41`): the marriage invariant is now hard

The invariant is: *a live MARRIAGE event implies its union's type is `MARRIAGE`*.
Break it and a profile renders "Married 1962" while deriving a non-married
status — the contradiction the whole feature was built to remove.

Four code paths that could break it were closed on the branch. A fifth was left
open, because it is not a logic hole but a race: under READ COMMITTED, two
transactions could each pass every guard on state the other had not committed.

- Tx A (`_updateUnionDetails`): reads union = MARRIAGE, asserts, inserts the MARRIAGE event.
- Tx B (`_updateUnion` → PARTNERSHIP): reads union = MARRIAGE, finds no live marriage
  event (A uncommitted), writes the type, commits.
- A commits. Live MARRIAGE event on a PARTNERSHIP union, every guard having passed.

Different rows, so no row-lock conflict prevents it.

**Closed by the coarse fix**, the first of the two shapes sketched here
originally: `lockTenantGraph` is now the first statement of both `_updateUnion`
and `_setUnionEvent`, taken before any read, and `undo.ts`'s `targetsGraph`
includes an `event` revision touching `deleted_at`. Advisory locks are
transaction-scoped and re-entrant, so `_updateUnionDetails` calling both costs
nothing. It serialises union edits per tenant, which is free at this scale, and
matches what `_addSpouse` / `_addChild` / `_addParent` / `_addSibling` already do.

**Covered by tests that really interleave two connections.**
`tests/union-concurrency.test.ts` holds each transaction open past its guard read
with a barrier, so the interleaving is deterministic rather than a race the test
hopes to lose. Verified as non-tautological on 2026-08-11 by removing the lock
from `_updateUnion`: two of its three tests fail immediately, and pass again when
it is restored.

### A correction, recorded because it nearly cost real work

This entry claimed for a day that the fix was outstanding, and on 2026-08-11 it
was *re-edited* to reassert that — sharpening the argument for urgency — without
anyone checking the code. It had been fixed the day before. The whole section
was an argument about a deadline for work already done.

Two lessons, both cheap and both ignored at the time:

- A followups file is a claim about the code, not a record of it. `grep
  lockTenantGraph src/lib/actions/family.ts` would have settled it in seconds.
- The existence of `tests/union-concurrency.test.ts` — named for exactly this
  race, and passing — was visible the whole time.

The premise the deferral rested on is worth keeping, though, because it was
independently falsified: "production has one tenant with one member" stopped
being true when the invite to `tkeefe66@icloud.com` was accepted, and became
true again only when that membership was removed in the reset of 2026-08-11
(`docs/OPS-tenant-reset-2026-08-11.md`). A deferral resting on "nobody else has
an account yet" expires without warning and without anyone deciding it should.

## FIXED 2026-08-10: the type `<select>` desynchronised after a refused save

Found by manual QA on 2026-08-10, fixed on the same branch. What follows is the
original report, kept because the mechanism is worth having on file; the fix
that shipped is at the end.

**The type `<select>` desynchronised from React state after a refused save.**

Reproduce: open a union with a wedding recorded, change Relationship to
"Partners", Save. The save is correctly refused. Then look at the form — the
dropdown reads "Married" again, but the Marriage and Divorce sections are still
hidden.

Verified mechanically rather than inferred: a marker set on the `<form>` element
before submitting survives, so the form did not remount; yet `select.value` is
`MARRIAGE` while there are zero `<fieldset>` elements, which only happens when
`selectedType` is not `MARRIAGE`.

**Cause.** React 19 resets the form after a Server Action submits. A form reset
restores controls to their `selected`/`checked` **attributes**, which still hold
the server's original render — while `useState` keeps the user's choice, and
React does not re-sync the DOM because its own vdom value never changed. The
same reset is why the Status checkbox correctly reverts (there the attribute
agrees with React's intent); on the `<select>` the two disagree.

**Why it was worth fixing.** The refusal message tells the user to clear the
marriage date and place — and the form had just hidden those fields. A reload was
the only way back. The data was safe; the recovery path was not.

**Fix that shipped.** Neither of the two approaches sketched here at the time
(keying the form on the action's error state, or syncing `selectedType` from the
action result). Three changes, because the dead end had three parts and the
desync was only the visible one:

- `c6ccaa6` — a `shouldShowMarriage` rule in
  `src/app/(authed)/union/visibility.ts`: the Marriage section renders when a
  marriage is **recorded OR** the type is selected, not on selection alone. This
  is what actually reopens the recovery path, since it keeps the fields the
  refusal names on screen whatever the dropdown says.
- `fdcdf8b` / `6ffb77f` — write ordering in `_updateUnionDetails`: a retraction
  is applied **before** the leaving-MARRIAGE guard reads what is recorded, so
  "clear the date and place, then change the type" succeeds in one save instead
  of being refused by its own uncleared event. An assertion still goes after the
  type that authorises it.
- `348e854` — the `<select>` itself, using the `useAfterActionSettles` hook
  already shipped for `RelativeForm`: re-assert `selectedType` onto the DOM node
  once the action settles. Same mechanism, same remedy, no new pattern.

- `7a1a6b3` — a follow-up from the whole-branch review, in the same area: the
  component derived "is a marriage recorded?" from the date and place **text**,
  so a live MARRIAGE event with both columns null read as no marriage and hid
  the section again. It now takes `hasMarriage={marriage !== null}` from the
  page, mirroring `hasDivorce`.

It has a step in the manual QA list, since no automated check in this repo can
see the desync itself.

## FIXED 2026-08-10: the same defect on the add-relative form

Reproduced on all three of its controlled values, then fixed and shipped in
`8e08252`. Measured against a local dev database, not inferred; full evidence in
`.superpowers/sdd/2026-08-10-form-reset-desync/task-1-report.md`. In every case a
marker set on the `<form>` before submitting survived the refusal, so the form
resets in place rather than remounting.

- `unionType` (`<select>`): reverted to "Unknown" while the Married on / Married
  at fields stayed on screen. Identical signature to the union page's select.
- `mode` (radios): reverted to "New person" while the "Someone already in the
  tree" picker stayed on screen. The plausible-sounding guess that both radios
  end up unchecked is **wrong** — React's server render does emit a `checked`
  attribute, so the group snapped back silently. The resubmit then posted
  `mode=new` with no name field on screen, refusing with "Given name is
  required" for a field the user was never shown. It could not create a
  duplicate person: the two subforms are mutually exclusive, so the name input
  is absent in `existing` mode and `_createPerson` rejects the empty value.
- `selectedUnionId` (radios, **not** a `<select name="unionId">` — a snippet
  looking for a select reads nothing and looks like a pass): reverted to the
  first family while the "Relationship to …" labels still named the second
  family's parent, and the next submit filed the child under the **wrong
  parents**, successfully and with no warning. The worst of the three, and
  verified end to end in the database both before and after the fix.

Fix: `src/app/ui/useAfterActionSettles.ts` plus `RelativeForm` re-asserting all
three when the action settles.

## FIXED 2026-08-11: a refused save wiped everything you typed

Found while reproducing the radio desync (2026-08-10). React 19's
post-Server-Action form reset clears **uncontrolled** fields too — on
`RelativeForm` they have no `defaultValue`, so a validation error empties the
whole form. Retyping the cleared first name is enough to retry, so this is
friction rather than a dead end.

A sharper variant: controls with a `defaultChecked` do not empty, they revert to
a **valid-looking wrong value**. The `sex` radios go back to Unknown and
`relationshipToParentA/B` back to BIOLOGICAL. Display matches the DOM, so
nothing is hidden — but a user whose attention is on the error and the name they
must retype will silently overwrite their own ADOPTED with BIOLOGICAL.

This is *not* the desync bug and was not fixed by the resync hook, which only
re-asserts controlled values.

**Fix that shipped.** The action echoes what was submitted back on every
refusal (`AddRelativeFormState.values`), and each field seeds its default from
it. That is the mechanism React's reset is built around — it restores controls
to their attributes, so making the attributes hold the reader's own values turns
the reset from destructive into a no-op. It needs no JavaScript: the server
re-renders with those values.

One field type resisted it, and the reason is worth keeping. A `<select>` has no
`value` attribute — its selectedness lives on `<option selected>`, applied at
mount and not re-applied on later renders — so `defaultValue` cannot repair it
and the reset always won. `relationshipToParentA/B` and `existingId` are
therefore re-asserted through the existing `useAfterActionSettles` hook instead.

Verified in a browser end to end: a refused save now preserves the surname,
birthplace, birth text, gender, and both relationship selects. The last of those
is the one that mattered — ADOPTED reverting to BIOLOGICAL was a different fact
saved on the retry, not merely lost typing.

Note the union page does not suffer this: its fields are seeded from props with
`defaultValue`, so a reset restores the stored values rather than emptying them.
`RelativeForm` creates new people, so it has nothing to seed from.

## Open: clearing a wedding retracts only one of several competing assertions

Found by the Task 2 review (2026-08-10), pre-existing rather than introduced.

A union may legitimately carry more than one live MARRIAGE event —
`findLiveUnionEvent`'s own header calls them "competing claims, not mess".
Clearing the wedding through the union page soft-deletes only `pickPreferred`'s
choice, so `_updateUnion`'s guard then finds the survivor and refuses the type
change. The user has cleared the only fields the page shows and is told to clear
them again: the same dead end Task 2 removed for the single-event case.

The invariant is never breached — the refusal is correct, and rollback is clean
(verified). What is wrong is that the message describes an action the app
rejects.

Needs a decision before it can be fixed, which is why it was not folded into
Task 2: should "clear the wedding" retract **every** live MARRIAGE assertion on
the union, or should the refusal name the competing one so the user knows what
they are up against? The first is simpler and matches what the single field on
screen implies; the second preserves the competing-assertions model the query
layer deliberately supports.

Not reachable through the UI today — nothing in the app creates a second live
MARRIAGE event on one union — so this is latent until an importer or a
resolution UI arrives.

## From the form-reset branch review (2026-08-11) — none blocking

Surfaced by the whole-branch review and its scoped re-review, judged deferrable,
recorded because the reasoning lived in a scratch ledger.

- **`hasMarriage` is a bare `boolean`.** `UnionForm` no longer derives "is a
  marriage recorded?" itself — the page passes `marriage !== null` — but the prop
  type accepts any boolean, so a future caller could re-derive it from text and
  compile clean. That is exactly the bug `7a1a6b3` fixed. Passing the event, or a
  branded type, would make it by-construction; today it is convention plus a doc
  comment.
- **Two independent queries must keep agreeing.** The page's `marriage !== null`
  and the guard's `findLiveUnionEvent(...) !== null` are separate reads with
  separate `pickPreferred` calls. They agree today, verified against a live
  database including the both-columns-null case, but nothing pins the
  equivalence.
- **A no-change Save on a union holding a contentless marriage event retracts
  it.** Correct per the absent-vs-blank contract — the section renders, so it
  posts, and a blank patch means "clear it" — but it also discards that event's
  `description` and `source_id`, which the form never renders. Recoverable via
  undo. Only reachable for an event whose date and place are both null.
- **The rollback test pins rollback, not ordering.** Revert the
  retraction-before-guard order and it still passes, because the clear simply
  never runs and the post-state is identical. Other tests cover the ordering, but
  this one silently degrades to a tautology if that regresses.
- **A stale comment.** `src/app/(authed)/union/[id]/_components/actions.ts` says
  "The marriage and divorce sections only render for a marriage." Untrue for the
  marriage section since `c6ccaa6`. Pre-existing relative to the fix wave.

## Worth doing, unscheduled

**Audit for rows predating the rule.** *(Moot for production as of 2026-08-11:
the tenant was emptied — see `docs/OPS-tenant-reset-2026-08-11.md` — so there are
no unions left to violate anything. Keep the query for whenever a GEDCOM import
lands, which is exactly the situation it was written for.)* `assertMarriageAllowedOn` first appears at
`af66bdc`. Rows written before it — and rows reachable through the undo doors
this branch closed — could already violate the invariant, and nothing detects or
repairs them. Production is very small, so this is cheap insurance rather than a
real worry:

```sql
SELECT e.id, e.subject_id, u.type
  FROM event e JOIN family_union u ON u.id = e.subject_id
 WHERE e.subject_type = 'UNION' AND e.type = 'MARRIAGE'
   AND e.deleted_at IS NULL AND u.type <> 'MARRIAGE';
```

**DONE 2026-08-11 (`aa39b96`). `cardFor` duplicated `profile.ts`'s card
assembly.** `src/lib/db/queries/union.ts` reimplemented the row→card mapping that
`buildCards` already does, because `buildCards` was unexported and `loadCardMap`
forces a `deleted_at` filter the union page deliberately skips — so adding a
field to `PersonCard` meant remembering two places.

`buildCards` is now exported and `cardFor` calls it. The function still exists,
because it differs from `loadCardMap` in exactly one way that matters: it does
not filter soft-deleted people, since a soft-deleted partner leaves a live union
and the union page has to name whoever it can rather than blanking its own
header. That difference is now the only thing the function contains.

**A fifth writer nothing guards.** `src/lib/fixtures/sullivan.ts` writes a union
MARRIAGE event through `eventRepo` directly. Currently consistent, but a
seed-time assertion would keep it honest.

**DONE 2026-08-11. Dead re-export removed.** `assertMarriageAllowedOn` had moved
to `src/lib/actions/marriage-rule.ts` while `family.ts` still re-exported it,
giving two legitimate import paths with nothing to choose between them. Confirmed
zero importers of the re-export — every caller already used `./marriage-rule` —
and deleted.

---

## Known, accepted

- **The note about clearing a divorce is untrue when two live DIVORCE rows exist.**
  Reachable: record a divorce → clear it → record another → undo the first clear
  (undo's door-2 guard is deliberately scoped to MARRIAGE events). Clearing "the
  divorce" then soft-deletes only the preferred row, the re-read still finds the
  other, and `is_current` stays forced — silently. Pre-existing hazard; this
  branch's copy newly promises against it.
- **A non-marriage union carrying a live divorce is a UI dead end.** No on-screen
  path makes it current; the escape is retype to Married, clear, save, retype back.
- **The union page names a soft-deleted partner** where the tree and details pages
  blank them. Intended per spec, but the two screens genuinely disagree.
- **`_addEvent` still accepts any event type for a PERSON subject**, so a crafted
  call could write a person-level DIVORCE. Not reachable from a browser —
  `src/lib/actions/*` are plain functions, not Server Actions, and the only caller
  hardcodes the subject type. Consistent with the spec's "removes an input, not data".
- **The union page's fieldsets and legends are unstyled.** `page.module.css` was
  deliberately skipped; every other form in the app classes its fieldsets, so
  expect browser-default borders and link colour.
- **The Status note is a sibling `<p>`, not wired via `aria-describedby`**, so it
  is not announced when the checkbox takes focus. Matches the existing pattern in
  the codebase; worth fixing repo-wide rather than here.
