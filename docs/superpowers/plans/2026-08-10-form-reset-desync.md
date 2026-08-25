# Form-Reset Desync Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the union page, a refused save keeps what the user tried to change and shows the fields the error tells them to clear.

**Architecture:** Two independent changes. A pure visibility rule makes the refusal actionable and is the only part automated tests here can reach. Applying the already-shipped `useAfterActionSettles` hook keeps the user's selection on screen.

**Tech Stack:** Next.js 16.3 (modified build — see `AGENTS.md`), React 19, Vitest.

---

## REVISED 2026-08-10 — read this before anything else

This plan was written before a production hotfix overtook part of it. **Two of
the original five tasks are already done and shipped**, and the hook the
original specified does not exist under that name or shape. What follows is the
revision; do not work from an older copy.

**Already shipped in `8e08252` (on `main`, deployed and verified):**

- *Original Task 1 (reproduce RelativeForm)* — **done.** All three of its
  controlled values reproduced. Evidence in
  `.superpowers/sdd/2026-08-10-form-reset-desync/task-1-report.md`, summary in
  `docs/FOLLOWUPS-union-editing.md`.
- *Original Task 4 (fix RelativeForm)* — **done**, and it grew: `mode`,
  `unionId`, **and** `unionType` are all re-synced there. The `unionId` case was
  filing children under the wrong parents in production.

**The hook already exists — do not create another one.**
`src/app/ui/useAfterActionSettles.ts`, shipped in the same commit. Its shape is
**not** what the original plan described:

```ts
// what exists, and what to use:
useAfterActionSettles(pending: boolean, onSettled: () => void): void

// what the original plan specified, and what must NOT be built:
useResyncAfterAction(ref, value, pending): void
```

It takes a callback rather than a control ref, deliberately: the repair differs
per control type (`.value` for a select, `.checked` across a radio group), and
baking that into the hook would make it guess. `RelativeForm` is the reference
call site — match its shape.

**Corrections to the original text**, both from the hotfix review, which
verified the mechanism against the `react-dom` source rather than reasoning
about it:

- A `mode` revert **cannot** create a duplicate person. The two subforms are
  mutually exclusive, so the name input is absent in `existing` mode and the
  resubmit posts an empty name, which `_createPerson` refuses. The symptom is a
  confusing error, not a bad write.
- The original said the `mode` radios would need a different fix from the
  selects and suggested adding `defaultChecked` beside `checked`. That would
  have produced a React controlled/uncontrolled warning. What shipped instead
  sets both the property and the attribute inside the resync callback.

**What remains** is the union page only: Tasks 1–4 below.

---

## Global Constraints

From `docs/superpowers/specs/2026-08-10-form-reset-desync-design.md`.

- **Branch, not `main`.** Railway autodeploys every push to `main`. Work happens on `fix/form-reset-desync`, already created, checked out, and rebased onto the shipped hotfix.
- **Zero `any`.** Type assertions are the sanctioned escape.
- **Client components import _types only_ from server modules.** A value export crossing the `'use client'` boundary is `undefined` at runtime — invisible to `tsc`, `npm run build`, and every test. This repo has shipped that bug.
- **No direct db access from `src/app/**`** (`tests/import-boundary.test.ts` enforces it).
- **No migration and no schema change.** *Revised: the action layer is in scope after all.* This line originally read "no action-layer change — client-side only", inherited from the spec's `Out:` list. Task 2 was added to this document afterwards and modifies `src/lib/actions/family.ts`: hiding the fields was necessary but not sufficient, because clearing them and changing the type in one save was still refused by the guard reading the not-yet-cleared event. The change was explicitly authorised when Task 2 was added. Everything else in the spec's `Out:` list still holds.
- **Do not touch the absent-vs-blank contract**: an absent form section means "leave what is stored alone", a blank one means "clear it". A control that renders must submit; a control that does not render must not. This is why the visibility rule below matters — it changes what renders.
- **Vacuous tests are the known failure mode.** For every assertion ask: *would this fail if I deleted the behaviour it names?* Verify by mutation, not by reading.
- Baseline: **58 files / 563 tests**, `tsc` clean, `npm run lint` 0 errors (one known pre-existing warning in `tests/rls-isolation.test.ts` — leave it).

## File Structure

**Created:**

| File | Responsibility |
|---|---|
| `src/app/(authed)/union/visibility.ts` | The Marriage-section rule as a pure function. Plain module, no directive — imported by a client component. |
| `tests/union-visibility.test.ts` | Unit tests for the rule. |

**Modified:**

| File | Change |
|---|---|
| `src/app/(authed)/union/[id]/_components/UnionForm.tsx` | Use the rule; use the existing hook on the type select. |
| `src/lib/actions/family.ts` | Task 2: apply a marriage retraction before the leaving-MARRIAGE guard reads what is recorded. The one action-layer change on this branch — see the revised constraint above. |
| `tests/union-edit.test.ts` | Task 2: pin both orderings — retraction-before-guard, and type-before-assertion for a union being marked married in the same submit. |
| `docs/GATE-union-editing.md` | New manual QA steps. |

**Explicitly NOT created:** any new hook. See the revision note above.

---

### Task 1: The Marriage-section visibility rule

**Files:**
- Create: `src/app/(authed)/union/visibility.ts`
- Create: `tests/union-visibility.test.ts`
- Modify: `src/app/(authed)/union/[id]/_components/UnionForm.tsx`

**Interfaces:**
- Produces: `shouldShowMarriage({ selectedType, hasRecordedMarriage }): boolean`

- [ ] **Step 1: Write the failing test**

Create `tests/union-visibility.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { shouldShowMarriage } from '@/app/(authed)/union/visibility'

describe('the Marriage section is visible when', () => {
  it('the user has selected Married, even with nothing recorded yet', () => {
    // The headline flow: a scaffolded UNKNOWN union being married and dated in
    // one save needs somewhere to type the date before anything is stored.
    expect(shouldShowMarriage({ selectedType: 'MARRIAGE', hasRecordedMarriage: false })).toBe(true)
  })

  it('a marriage is recorded and Married is still selected', () => {
    expect(shouldShowMarriage({ selectedType: 'MARRIAGE', hasRecordedMarriage: true })).toBe(true)
  })

  // The bug. Selecting a non-marriage type used to hide the section, so the
  // refusal ("clear the marriage date and place first") pointed at fields that
  // were no longer on screen and the user could not act on it.
  it('a marriage is recorded but the user has selected something else', () => {
    expect(shouldShowMarriage({ selectedType: 'PARTNERSHIP', hasRecordedMarriage: true })).toBe(true)
    expect(shouldShowMarriage({ selectedType: 'UNKNOWN', hasRecordedMarriage: true })).toBe(true)
  })
})

describe('the Marriage section is hidden when', () => {
  it('nothing is recorded and the union is not a marriage', () => {
    expect(shouldShowMarriage({ selectedType: 'PARTNERSHIP', hasRecordedMarriage: false })).toBe(false)
    expect(shouldShowMarriage({ selectedType: 'UNKNOWN', hasRecordedMarriage: false })).toBe(false)
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npm test -- --run tests/union-visibility.test.ts`
Expected: FAIL — cannot resolve `@/app/(authed)/union/visibility`.

- [ ] **Step 3: Write the rule**

Create `src/app/(authed)/union/visibility.ts`. **No `'use client'` and no `'use server'` directive** — this is imported by a client component, and a value export out of a server module reaches one as `undefined` at runtime with no compile error. Same reasoning as the sibling `labels.ts`.

```ts
import type { FamilyUnion } from '@/lib/db/repos'

type MarriageVisibility = {
  selectedType: FamilyUnion['type']
  /** Whether the union already has a wedding date or place stored. */
  hasRecordedMarriage: boolean
}

/** Whether to render the Marriage section.
 *
 * Recorded OR selected, not selected alone. Selection alone is what made a
 * refusal a dead end: leaving MARRIAGE with a wedding on record is refused
 * with "clear the marriage date and place first", and hiding the section on
 * the unsaved dropdown change removed the very fields that message points at.
 *
 * The `selected` half still carries the flow this page exists for — a
 * scaffolded UNKNOWN union being marked married and dated in a single save
 * has nothing recorded yet, so it needs the section on selection alone. */
export function shouldShowMarriage(
  { selectedType, hasRecordedMarriage }: MarriageVisibility,
): boolean {
  return selectedType === 'MARRIAGE' || hasRecordedMarriage
}
```

- [ ] **Step 4: Run it and watch it pass**

Run: `npm test -- --run tests/union-visibility.test.ts`
Expected: PASS, all 4.

- [ ] **Step 5: Use it in `UnionForm`**

In `src/app/(authed)/union/[id]/_components/UnionForm.tsx`:

- Import `shouldShowMarriage` from `'../../visibility'`.
- Derive `const hasRecordedMarriage = marriageDate !== '' || marriagePlace !== ''` from props the page already passes.
- Replace the Marriage fieldset's `{isMarriage && (` with `{showMarriage && (` where `const showMarriage = shouldShowMarriage({ selectedType, hasRecordedMarriage })`.

**Leave the Divorce fieldset on `isMarriage`.** Different question, out of scope; the resulting dead end is already recorded in `docs/FOLLOWUPS-union-editing.md`.

**Check the absent-vs-blank contract while you are here.** Showing the Marriage section on a non-marriage union means its inputs now submit where previously they did not, so `submitUnionEdit` will receive a `marriage` patch it used to receive as absent. Read `_updateUnionDetails` and confirm that is correct: it should be, because the fields carry the recorded values and resubmitting them unchanged is a no-op — but verify rather than assume, and say what you found in your report.

Update the component's header comment: it currently says the sections are revealed by "the type SELECTED HERE, not the type stored", which stops being true of the Marriage section.

- [ ] **Step 6: Prove the test is not vacuous**

Temporarily revert the rule body to `return selectedType === 'MARRIAGE'`, re-run, and confirm *"a marriage is recorded but the user has selected something else"* goes red. Restore.

- [ ] **Step 7: Typecheck, lint, full suite, commit**

```bash
npx tsc --noEmit && npm run lint && npm test -- --run
git add "src/app/(authed)/union" tests/union-visibility.test.ts
git commit -m "fix: show the Marriage section when a wedding is recorded, not only when selected"
```

Expected suite: 59 files / 567 tests.

---

### Task 2: Apply a marriage clear before the type change

**Added 2026-08-10 after Task 1's review.** Making the fields visible was necessary but not sufficient. `_updateUnionDetails` runs `_updateUnion`'s leaving-MARRIAGE guard at `family.ts:408`, **before** `_setUnionEvent` processes the clear at `:410`. So a user who does exactly what the refusal asks — pick Partners, clear the date and place, save — is refused a *second* time, by a message telling them to clear fields that are already empty on screen. Escaping needs setting the type back to Married, saving, then switching again: a dance nobody will guess.

The rule this task establishes: **a retraction is applied before the guard that judges what is recorded; an assertion is applied after the type that authorises it.**

**Files:**
- Modify: `src/lib/actions/family.ts` (`_updateUnionDetails` only)
- Modify: `tests/union-edit.test.ts`

**Interfaces:** no signature changes. `_updateUnionDetails` keeps its input shape.

- [ ] **Step 1: Write the failing test**

Append to `tests/union-edit.test.ts`. Reuse the existing `beforeEach`, `marriedCouple`, `liveEvents`, and `unionRow` helpers.

```ts
describe('leaving MARRIAGE while clearing the wedding in one submit', () => {
  // The refusal says "clear the marriage date and place before changing this".
  // Doing precisely that, in one save, has to work — otherwise the message
  // describes an action the app rejects.
  it('succeeds, soft-deleting the wedding and changing the type', async () => {
    const unionId = await marriedCouple()   // MARRIAGE with a wedding recorded

    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'PARTNERSHIP', isCurrent: true,
      marriage: { date: { text: '' }, placeText: '' },
    }))

    expect((await unionRow(unionId)).rows[0].type).toBe('PARTNERSHIP')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
  })

  // The guard still has to bite when the user is NOT clearing — leaving
  // MARRIAGE while keeping a wedding date is the contradiction it exists for.
  it('is still refused when the wedding is kept', async () => {
    const unionId = await marriedCouple()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'PARTNERSHIP', isCurrent: true,
        marriage: { date: { text: '1872' }, placeText: '' },
      })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)

    // Refused means nothing moved — including the event this submit touched.
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(1)
  })

  // And the ordering that already existed must survive: a scaffolded UNKNOWN
  // union marked married and dated in one save still needs type-before-event,
  // because _setUnionEvent asserts against the union's STORED type.
  it('still records a wedding on a union being marked married in the same submit', async () => {
    const unionId = fixture.unions.bridgetUnknown
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      marriage: { date: { text: '1885' }, placeText: 'Cork' },
    }))
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(unionId, 'MARRIAGE')).rows[0].date_text).toBe('1885')
  })
})
```

- [ ] **Step 2: Run and watch the first test fail**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: the first test FAILS with `LEAVE_MARRIAGE_MESSAGE`. The second and third already pass — they pin behaviour that must not change.

- [ ] **Step 3: Reorder**

In `_updateUnionDetails`, split the marriage write by whether it is a retraction. Do **not** read the union's type to decide — key off the patch itself, which is simpler and needs no extra query:

```ts
  // A retraction goes before the guard that judges what is recorded; an
  // assertion goes after the type that authorises it.
  //
  // _updateUnion refuses a move away from MARRIAGE while a wedding is still on
  // record. Applied blindly type-first, that refuses the very sequence the
  // refusal message asks for — clear the date and place, then change the type —
  // because the event is still live when the guard reads it. Clearing first
  // means the guard judges the end state this submit is actually asking for.
  //
  // Keeping type-first for a non-blank marriage is equally deliberate:
  // _setUnionEvent asserts against the union's STORED type, so marking a
  // scaffolded UNKNOWN union married and dating the wedding in one submit only
  // works if the type lands first. Both orderings are pinned by tests.
  //
  // Leaving MARRIAGE while KEEPING a date is still refused: the clear branch
  // does not run, the type write goes first, and the guard sees the live event.
  const clearingMarriage = input.marriage !== undefined
    && input.marriage.date.text.trim() === ''
    && input.marriage.placeText.trim() === ''

  if (input.marriage && clearingMarriage) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'MARRIAGE',
      date: input.marriage.date, placeText: input.marriage.placeText,
    })
  }

  await _updateUnion(ctx, tx, { unionId: input.unionId, type: input.type })

  if (input.marriage && !clearingMarriage) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'MARRIAGE',
      date: input.marriage.date, placeText: input.marriage.placeText,
    })
  }
```

Leave the divorce block, the `liveDivorce` re-read, and the `isCurrent` settlement exactly as they are — they run after all of this and are unaffected. Update the function's leading comment, which currently says "Type first" without qualification.

Everything stays inside the one transaction, so no intermediate state is observable, and `lockTenantGraph` is already held by both callees.

- [ ] **Step 4: Run and watch all three pass**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: PASS, including the two that were already green.

- [ ] **Step 5: Run the whole union suite — this changed shared write ordering**

Run: `npm test -- --run tests/union-edit.test.ts tests/union-events.test.ts tests/union-concurrency.test.ts tests/profile-marital.test.ts tests/union-queries.test.ts`
Expected: PASS. If anything here fails, the reorder broke an invariant — stop and report rather than adjusting the test.

- [ ] **Step 6: Prove both orderings are load-bearing**

Two mutations, restoring after each:
1. Remove the `clearingMarriage` early branch (always type-first) → the first new test must go red.
2. Invert it so the marriage write is *always* first → the third test ("marked married in the same submit") must go red with "A marriage date or place only applies to a marriage."

Report both failure messages. A single mutation would only prove half of this.

- [ ] **Step 7: Full suite, typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint && npm test -- --run
git add src/lib/actions/family.ts tests/union-edit.test.ts
git commit -m "fix: clear a wedding before the type guard reads it"
```

Expected: 59 files / 570 tests.

---

### Task 3: Re-sync the union type select using the existing hook

**Files:**
- Modify: `src/app/(authed)/union/[id]/_components/UnionForm.tsx`

**Interfaces:**
- Consumes: `useAfterActionSettles(pending, onSettled)` from `@/app/ui/useAfterActionSettles` — **already exists, do not rewrite it.**

- [ ] **Step 1: Read the reference call site first**

Read `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.tsx` — the block that calls `useAfterActionSettles` — and `src/app/ui/useAfterActionSettles.ts` itself. Match that shape rather than inventing a second idiom for the same problem.

- [ ] **Step 2: Apply it**

In `UnionForm.tsx`:

- Add `useRef` to the React import and `import { useAfterActionSettles } from '@/app/ui/useAfterActionSettles'`.
- Add `const formRef = useRef<HTMLFormElement>(null)` and put `ref={formRef}` on the `<form>`.
- After the `useState` line:

```tsx
  // React 19 resets this form once the action settles, restoring controls to
  // their `selected` attribute — the server's first render, which React never
  // updates for a controlled select after mount. Without this, a refused save
  // ("clear the marriage date and place first") snapped the dropdown back to
  // the stored type while state kept the user's choice, so the form contradicted
  // itself and the user's attempt was lost. Same mechanism, same remedy as
  // RelativeForm; see useAfterActionSettles for the full explanation.
  useAfterActionSettles(pending, () => {
    const select = formRef.current?.querySelector<HTMLSelectElement>('select[name="type"]')
    if (select) select.value = selectedType
  })
```

- [ ] **Step 3: Typecheck, lint, build, full suite**

Run: `npx tsc --noEmit && npm run lint && npm run build && npm test -- --run`
Expected: all clean, `/union/[id]` in the route table, test count unchanged from Task 1.

None of these can see a DOM desync or a `'use client'` value-export failure. Task 4's walk is the only check that can.

- [ ] **Step 4: Commit**

```bash
git add "src/app/(authed)/union"
git commit -m "fix: keep the union type select in step after a refused save"
```

---

### Task 4: Manual QA and gate

**Files:**
- Modify: `docs/GATE-union-editing.md`

- [ ] **Step 1: Gates**

Run and paste real output: `npm test -- --run`, `npx tsc --noEmit`, `npm run lint`, `npm run build`.

- [ ] **Step 2: Walk it in a browser**

Local dev server against the **local** database — confirm `DATABASE_URL` points at `localhost` before any write; never production. `npm run db:seed` gives a fresh Sullivan tenant; create a password login and sign in under the "Sign in with a password instead" disclosure (a collapsed `<details>`).

Two traps that have cost time on this codebase: `document.querySelector('form button[type=submit]')` matches the header's **Sign out** form first — scope to the form you mean. And measure with JS rather than screenshots; a screenshot cannot tell a reset from a remount. Mark the form (`form.dataset.qaMark = 'x'`) before submitting to tell them apart.

On a union with a wedding recorded:

1. Select **Partners**. The Marriage section must **stay visible** — it did not before.
2. Save. Refused, with the clear-the-marriage message.
3. **The dropdown must still read "Partners"** — this is the fix — and the marriage date and place must be on screen.
4. Clear both **without touching the dropdown** and save again. It must **succeed** in this one submit and the union becomes a partnership. Before Task 2 this was refused a second time, by a message telling the user to clear fields that were already empty — so this step is the one that proves the refusal is genuinely actionable rather than merely visible.
5. Confirm in the database: the marriage event is soft-deleted (`deleted_at` set, row intact) and `family_union.type` is `PARTNERSHIP`.

Then the flows this could plausibly have broken:

6. A scaffolded `UNKNOWN` union: select Married, type a date, save once — both persist. (The headline flow; the rule's `selected` half preserves it.)
7. A partnership with nothing recorded: the Marriage section must **not** appear.
8. A no-op save on a union with a wedding: nothing changes, and no spurious revision appears in Activity.

- [ ] **Step 3: Mutation-check the fix in the browser**

Comment out the `useAfterActionSettles` call, repeat steps 1–3, and confirm the dropdown reverts. Restore. A fix with no automated test needs this to show it is load-bearing rather than merely co-present.

- [ ] **Step 4: Record results and commit**

Add a dated section to `docs/GATE-union-editing.md` in the same shape as the existing "Manual QA — PERFORMED" section. State plainly that the hook has no automated coverage and this walk is its only verification. Do not claim production verification.

```bash
git add docs/GATE-union-editing.md
git commit -m "docs: QA results for the union-page form-reset fix"
```

Do not push or merge — the user's call.

---

## Self-Review

**Spec coverage.** Every decision in the spec maps to a task or is already shipped: recorded-OR-selected visibility → Task 1; unit tests for the rule → Task 1; keep-the-attempt → Task 3; shared hook across both forms → shipped in `8e08252` and reused by Task 3; reproduce before fixing → done, and it found a production data-corruption bug; manual QA for the hook → Task 4. Task 2 has no counterpart in the spec: it is the action-layer ordering fix, found after the plan was written and added here, which is why the constraint line above was revised.

**Known gaps, stated rather than hidden:**

- **The hook has no automated test**, here or on the shipped side. No component-test harness exists and adding one is a whole-repo decision. Task 4's walk plus its mutation check is the only verification, and the gate report says so.
- **The Divorce section keeps the selection-only rule**, so a non-marriage union carrying a divorce is still a UI dead end. In the follow-ups, out of scope here.
- **The wiped-uncontrolled-fields problem is untouched.** It is the largest open item from this work and needs its own design; see `docs/FOLLOWUPS-union-editing.md`.
- **This plan's own history is a caution.** It confidently specified a hook signature, a `defaultChecked` remedy that would have produced a React warning, and a `mode` symptom that could not occur. All three were corrected by reproducing and by reading React's source. Prefer measuring to reasoning in this area.
