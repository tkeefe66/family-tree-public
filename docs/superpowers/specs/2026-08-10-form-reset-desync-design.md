# Form state desynchronising after a Server Action reset (design)

Written 2026-08-10, from a defect found by the union-editing manual QA
(`docs/GATE-union-editing.md`, "Defect found") and recorded in
`docs/FOLLOWUPS-union-editing.md`.

---

## Starting cold from this document

> **PARTLY SUPERSEDED 2026-08-10.** Reproducing the suspected RelativeForm bug
> (this spec's first task) found that it filed children under the **wrong
> parents** in production. That half was pulled out, fixed, and shipped ahead of
> the rest in `8e08252`. Two things below are now wrong and are corrected in the
> plan's revision note — read that first:
>
> - **The hook shipped as `useAfterActionSettles(pending, onSettled)`**, taking a
>   callback, not as `useResyncAfterAction(ref, value, pending)`. The "The hook"
>   section below describes a signature that does not exist. The repair differs
>   per control type, so the hook stays out of that decision.
> - **"Deliberately narrow — string-valued controls only" did not survive
>   contact.** Radio groups turned out to be the worst case, because radios post
>   DOM state and so a desync there writes bad data rather than showing it. The
>   shipped hook is control-agnostic for exactly that reason.
>
> The design's *decisions* all held: keep the attempt, recorded-OR-selected
> visibility, one shared mechanism, and reproduce before fixing. It was the
> mechanism sketch that needed reality. Only the union page remains.
>
> **The scope moved too.** "**Out:** the action layer" below is no longer true.
> Recorded-OR-selected visibility keeps the fields the refusal names on screen,
> but it does not make clearing them work: `_updateUnionDetails` wrote the type
> before the events, so the leaving-MARRIAGE guard still read the uncleared
> wedding and refused the very sequence the message asks for. Fixing that meant
> reordering the writes in `src/lib/actions/family.ts`, which was explicitly
> authorised and shipped in `fdcdf8b` / `6ffb77f`. The rest of the `Out:` list
> stands. See the plan's Task 2 and its revised constraint line.

This spec is approved. **Next step: work from
`docs/superpowers/plans/2026-08-10-form-reset-desync.md`, reading its revision
note first.** Do not code from this document directly.

**Where things stand (2026-08-10):**

- Union editing is shipped and deployed. `main` is at `ba2224e`, pushed, and
  Railway reports that exact commit `SUCCESS` on the `web` service. Local,
  `origin/main`, and the deployed commit all agree.
- Suite: **58 files / 563 tests**, `tsc` clean, `npm run lint` 0 errors (one
  known pre-existing warning in `tests/rls-isolation.test.ts` — leave it).
- Production: Postgres 18.4, migrations 0000–0008, one tenant, one member.
  App at `https://family-tree.tomkeefe.ai`. Railway autodeploys every push to
  `main`, so **feature work belongs on a branch.**

**Read these first:**

- `AGENTS.md` — this is a modified Next.js 16.3; read `node_modules/next/dist/docs/`
  before writing framework code.
- `docs/GATE-union-editing.md` — how the defect was found and proven.
- `docs/FOLLOWUPS-union-editing.md` — the other open items on this feature,
  none of which this spec addresses.

**Hard-won traps, all previously shipped as bugs here:**

- **Value exports crossing the `'use client'` boundary fail silently** —
  `undefined` at runtime, invisible to `tsc`, `npm run build`, and every test.
  Client components import **types** only from server modules.
- **Writing into an uncontrolled input programmatically** needs the native
  prototype setter; React's tracker swallows the synthetic event otherwise.
  See `src/app/ui/DateField.tsx`. This spec's hook is the mirror image of that
  problem and must not reintroduce it — see "The hook" below.
- **Watch for vacuous tests.** Ask of every assertion: *would this fail if I
  deleted the behaviour it names?* Verify by mutation, not by reading.

**Non-negotiable invariants:** zero `any`; no direct db access from
`src/app/**`; client components import types only from server modules; no
migration in this work.

---

## Context

React 19 resets a form after a Server Action completes. The reset restores DOM
controls to their `defaultValue` / `defaultChecked` / `selected` **attributes**
— which still hold the server's original render. React does not re-write a
controlled field whose `value` prop is unchanged between renders, because from
its point of view nothing changed. So the DOM and React state drift apart.

This was proven, not inferred. A marker set on the `<form>` element before
submitting survived the round trip, so the component did not remount; yet
`select.value === 'MARRIAGE'` while `document.querySelectorAll('fieldset')` was
empty — sections are hidden only when state is *not* `MARRIAGE`.

**Symptom on the union page.** A union has a wedding recorded. The user picks
"Partners" and saves. The save is correctly refused: *"Clear the marriage date
and place before changing this to something other than a marriage."* The reset
then flips the dropdown back to "Married" while state stays `PARTNERSHIP`, so
the marriage fields stay hidden. The user is told to clear two fields that are
not on screen, and only a reload recovers. **No data is at risk** — the refusal
wrote nothing. The recovery path is what is broken.

**Suspected symptom on the add-spouse page.** `RelativeForm.tsx` has the same
shape: `useState` values (`mode`, `selectedUnionId`, `unionType`) driving
conditional sections inside a `useActionState` form, including a controlled
`<select value={unionType}>` gating the marriage date fields. The desync there
would run the other way — dropdown reverts to "Unknown" while the marriage
fields stay visible — and resubmitting would post a marriage date against an
`UNKNOWN` union, which `assertMarriageAllowedOn` refuses, producing a loop the
user cannot break without reloading.

**This is suspected, not proven.** Confirming it is the first task, and if it
does not reproduce, that half of the work is dropped rather than "fixed."

## Scope

**In:** the visibility rule for the union page's Marriage section; a shared hook
that re-syncs a controlled control after an action settles; applying both to
`UnionForm`; applying the hook to `RelativeForm` if and only if the bug
reproduces there.

**Out:** ~~the action layer~~ (superseded — see the banner above), the
absent-vs-blank contract, the concurrency work just shipped, the union page's
missing styles, and every other item in `docs/FOLLOWUPS-union-editing.md`.

## Decisions

**A refused save keeps the user's attempt on screen.** The refusal is
instructional — "clear these first" — so the most useful screen is the one where
what you tried is still selected and the fields you must clear are visible.
Resetting to the saved state would make you redo the change after clearing:
two round trips where one will do.

**The Marriage section shows when a marriage is recorded OR "Married" is
selected.** Today it shows only on the selection, which is what makes a refusal
a dead end. Under the new rule, recorded data is never hidden by an unsaved
dropdown change, and the "mark a scaffolded union married and date the wedding
in one save" flow — the whole reason union editing exists — still works because
the *selected* half of the rule covers it.

Stated as a pure function rather than an inline `&&`, because it is the rule the
bug was about and it is the only part of this fix that automated tests in this
repo can reach.

**One shared hook, not two patches.** Two call sites with an identical need is
where the abstraction earns its place, and it means the next Server Action form
in this app gets this right rather than rediscovering the bug. It also
generalises an idiom already here: `AddFactForm` uses a `wasPending` ref to
detect action completion and bump a remount key. This is the complement —
instead of clearing a form on success, re-assert state after any completion.

**The hook is deliberately narrow.** String-valued controls only. The union
page's "current" checkbox is uncontrolled (`defaultChecked`) and already behaves
correctly — the reset restores the server's value, which is exactly what should
happen there. Widening the hook to checkboxes would invite someone to "fix"
correct behaviour.

**Rejected: dropping React state and driving visibility from CSS `:has()`.**
It would delete the bug class rather than patch it — no state, nothing to
desync. But a hidden-by-CSS input still submits, so `formData.get('marriageDate')`
would be non-null for a section the user never saw. That breaks the
absent-vs-blank contract the entire action layer is built on, where an absent
patch means "leave what is stored alone" and a blank one means "clear it."
Not viable.

## The hook

```ts
useResyncAfterAction(ref, value, pending): void
```

Watches `pending` for a true→false transition — the moment the action settles
and React has reset the form — and writes `value` onto `ref.current` if the two
disagree.

Two things it must not do:

- **It must not dispatch an event.** React state is already correct; only the
  DOM is stale. Dispatching `change` would re-enter the component's own handler
  and could fight the very state it is restoring.
- **It must not use the native prototype setter.** `DateField` needs that trick
  because it is writing into an *uncontrolled* input and needs React's tracker
  to notice. Here the opposite is true: the control is controlled, React's
  intent is already right, and a plain `el.value = value` is what makes the DOM
  agree without disturbing anything.

## Testing

- `shouldShowMarriage` unit tests, all four combinations of
  (`selectedType === 'MARRIAGE'`) × (`hasRecordedMarriage`). The
  downgrade-with-a-wedding-recorded case is the one the bug was about, so it
  gets the mutation check: revert the rule to selection-only and that assertion
  must go red.
- The hook has no automated coverage — this repo has no component-test harness,
  and adding one is a whole-repo decision, not this fix's to make. It is
  verified by manual QA, and the gate report says so plainly.
- Two new manual QA steps, added to `docs/GATE-union-editing.md`:
  1. On a union with a wedding recorded, select "Partners" and save. The save is
     refused; the dropdown must still read **Partners**, and the Marriage fields
     must be **visible** so the date and place can be cleared. Clearing them and
     saving again must then succeed.
  2. The add-spouse equivalent, if task 1 proved the bug there.
- Full suite, `tsc`, `lint`, and `npm run build` all green before merge.

## Deferred

Everything else in `docs/FOLLOWUPS-union-editing.md`: the union page's styling,
`cardFor`'s duplication of `buildCards`, the dead `assertMarriageAllowedOn`
re-export, the two-live-DIVORCE-rows edge case, and the audit for rows
predating the marriage rule.
