# Name fields paired on desktop — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On desktop, the five name fields on both create forms become three rows — First + Middle, Preferred alone, Last + Maiden — and "Name at birth" is renamed "Maiden name".

**Architecture:** One new presentational component, `src/app/ui/FieldRow`, wraps two `Field`s in a CSS grid: one column by default, two at `min-width: 900px`. Both create forms use it and both widen from `32rem` to `39rem` at the same breakpoint. Nothing below the name block changes shape, and no form field name, action, query or schema is touched — the rename is label-and-hint only.

**Tech Stack:** Next.js 16.3 App Router, React 19.2, CSS Modules, design tokens in `src/app/ui/tokens.css`, vitest 4.

Spec: `docs/superpowers/specs/2026-08-11-name-fields-two-column-design.md`

## Global Constraints

- **`900px` is the only desktop breakpoint.** It already exists in `tree/page.module.css:9` and `TreeExplorer.module.css:36`. Do not introduce a second threshold.
- **Below 900px nothing changes.** Five stacked name fields, same order, same `var(--space-5)` spacing as today.
- **Tokens only.** No hardcoded colors, spacing or sizes — every value comes from `src/app/ui/tokens.css`. `18px` (`--font-size-body`) is the font floor; nothing reads smaller.
- **`Field.module.css` is not modified.** Ten other forms consume `Field`; width rules stay scoped to the two create forms.
- **The form field stays `name="birthSurname"`.** No change to `actions.ts`, `RESTORED_FIELDS`, `createPerson`, `maidenNameFor`, or any query.
- **New label text, exactly:** `Maiden name`
- **New hint text, exactly:** `Their last name before marriage, if it changed.`
- **CSS width selector, exactly:** `.form select, .form input[type='text'] { width: 100% }` — a bare `input` selector would stretch the gender radios to full width.
- **Every task ends green:** `npm test`, `npx tsc --noEmit`, `npx eslint .` — all three, before the commit.

## Why these tasks have no test-first cycle

This repo has no component-test infrastructure: `vitest.config.ts` includes only `tests/**/*.test.ts`, runs in the node environment with a real Postgres, and there is no jsdom and no testing-library in `devDependencies`. Standing up that stack to assert a presentational `<div>` carries a CSS-module class would test React, not this change.

The verification that actually has teeth here is:

1. **The existing suite stays green with zero edits.** `tests/maiden-name.test.ts`, `tests/actions-person.test.ts`, `tests/profile-marital.test.ts`, `tests/person-labels.test.ts` and `tests/audit-regression.test.ts` all exercise the path behind this label. If any needs editing, the change reached further than intended — stop and report it rather than editing the test.
2. **Typecheck and lint.**
3. **A real browser** at both widths on both forms (Task 4).

Every task below states all three.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `src/app/ui/FieldRow.tsx` | Create | Pairs two fields on desktop, stacks below 900px. Presentational only. |
| `src/app/ui/FieldRow.module.css` | Create | The one-column → two-column grid. |
| `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.tsx` | Modify (263–301) | Name block uses `FieldRow`; label + hint renamed. |
| `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.module.css` | Modify (`.form`) | `stretch`, button `align-self`, 39rem at 900px. |
| `src/app/(authed)/person/new/NewPersonForm.tsx` | Modify (25–46) | Same name block; label + hint renamed. |
| `src/app/(authed)/person/new/NewPersonForm.module.css` | Modify (`.form`) | Same, plus the text-input width rule it lacks. |
| `docs/GATE-maiden-name-on-create.md` | Modify | Amendment line recording the rename. |

---

### Task 1: `FieldRow`, applied to the add-relative form

The screen in the original report. `FieldRow` is created here rather than in a task of its own because a component with no consumer is not an independently reviewable deliverable.

**Files:**
- Create: `src/app/ui/FieldRow.tsx`
- Create: `src/app/ui/FieldRow.module.css`
- Modify: `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.tsx:263-301`
- Modify: `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.module.css:1-11`

**Interfaces:**
- Consumes: `Field` from `@/app/ui/Field` (already imported by the form).
- Produces: `FieldRow({ children }: { children: ReactNode })` exported from `@/app/ui/FieldRow`, and the class `.row` in `FieldRow.module.css`. Task 2 imports the same component with the same signature.

- [ ] **Step 1: Create the component**

`src/app/ui/FieldRow.tsx`:

```tsx
import type { ReactNode } from 'react'
import styles from './FieldRow.module.css'

// Two fields side by side on desktop, stacked below 900px — the app's only
// desktop breakpoint, shared with the tree pages. Presentational only: the
// Fields inside keep their own labels, hints, ids and aria wiring, so this
// wrapper is invisible to everything except layout.
//
// Takes `children` rather than two named props, but the desktop grid is fixed
// at two columns: exactly two children are supported, and a third would wrap
// onto a row of its own.
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className={styles.row}>{children}</div>
}
```

- [ ] **Step 2: Create the stylesheet**

`src/app/ui/FieldRow.module.css`:

```css
/* The gap is --space-5, the same gap both create forms already put between
   their fields. That is what makes a stacked row on a phone identical to the
   fields not being wrapped at all, rather than merely similar. */
.row {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-5);
}

@media (min-width: 900px) {
  .row {
    grid-template-columns: 1fr 1fr;
  }
}
```

- [ ] **Step 3: Import it in the form**

In `RelativeForm.tsx`, after the existing `Field` import (line 4):

```tsx
import { FieldRow } from '@/app/ui/FieldRow'
```

- [ ] **Step 4: Replace the name block**

Replace `RelativeForm.tsx:263-301` — the five `<Field>` elements from `First name` through `Name at birth` — with this. Every `name`, `required`, `autoComplete` and `defaultValue={was(...)}` is carried over unchanged; the reset-restoration is per-input and does not care what wraps it.

```tsx
          <FieldRow>
            <Field label="First name">
              <input
                name="given" type="text" required autoComplete="given-name"
                defaultValue={was('given')}
              />
            </Field>

            <Field label="Middle name">
              <input
                name="middle" type="text" autoComplete="additional-name"
                defaultValue={was('middle')}
              />
            </Field>
          </FieldRow>

          {/* What they go by. Recorded as its own name and shown in place of the
              formal one, while the birth name stays on the record.
              Full width and unpaired: its hint is the longest line in the block,
              and a half-width box with an empty cell beside it reads as a field
              someone forgot to fill in. */}
          <Field label="Preferred name" hint="What they went by, if different — “Tom” for Thomas.">
            <input
              name="preferred" type="text" autoComplete="nickname"
              defaultValue={was('preferred')}
            />
          </Field>

          <FieldRow>
            <Field label="Last name">
              <input
                name="surname" type="text" autoComplete="family-name"
                defaultValue={was('surname')}
              />
            </Field>

            {/* "Maiden name", not "Name at birth": the query layer derives
                maidenName from this, the profile renders "(née Sullivan)", and
                the guided married-name flow calls it that too. The field
                itself is still birthSurname. */}
            <Field
              label="Maiden name"
              hint="Their last name before marriage, if it changed."
            >
              <input
                name="birthSurname" type="text" autoComplete="off"
                defaultValue={was('birthSurname')}
              />
            </Field>
          </FieldRow>
```

- [ ] **Step 5: Widen the form and fix the ragged widths**

In `RelativeForm.module.css`, replace the opening `.form` rule:

```css
.form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-5);
  max-width: 32rem;
}
```

with:

```css
/* `stretch`, not `flex-start`: under flex-start every field shrank to its own
   contents, so the two fields carrying hint paragraphs rendered wider than the
   three without one. That is why the column was ragged, and why the two halves
   of a FieldRow would otherwise be unequal. */
.form {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-5);
  max-width: 32rem;
}

/* The one child that must not stretch — a single action, not a full-width bar. */
.form > button {
  align-self: flex-start;
}

/* 39rem, not more: .main (authed.module.css) caps its content box at
   42rem minus 3rem of padding = 39rem = 624px, so anything larger here
   renders identically and only misleads whoever tunes it next. Each half
   of a paired row is therefore ~300px — enough for a name, with the
   Maiden-name hint wrapping to two lines. */
@media (min-width: 900px) {
  .form {
    max-width: 39rem;
  }
}
```

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

- [ ] **Step 7: Lint**

Run: `npx eslint .`
Expected: `0 errors`. One pre-existing warning (`'tenant' is defined but never used` in `tests/rls-isolation.test.ts`) is present before this work starts and is not yours to fix.

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: all files pass, **with no test file edited**. If a test fails, the change touched behavior it should not have — stop and report rather than editing the test.

- [ ] **Step 9: Commit**

```bash
git add src/app/ui/FieldRow.tsx src/app/ui/FieldRow.module.css \
  "src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.tsx" \
  "src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.module.css"
git commit -m "feat: pair the name fields on desktop and rename to Maiden name"
```

---

### Task 2: The same block on the add-person form

`NewPersonForm` is visually identical to `RelativeForm`'s name block today. Changing one and not the other would make the two create paths diverge.

**Files:**
- Modify: `src/app/(authed)/person/new/NewPersonForm.tsx:25-46`
- Modify: `src/app/(authed)/person/new/NewPersonForm.module.css:1-11`

**Interfaces:**
- Consumes: `FieldRow({ children }: { children: ReactNode })` from `@/app/ui/FieldRow`, created in Task 1.
- Produces: nothing consumed by a later task.

- [ ] **Step 1: Import `FieldRow`**

In `NewPersonForm.tsx`, after the existing `Field` import (line 4):

```tsx
import { FieldRow } from '@/app/ui/FieldRow'
```

- [ ] **Step 2: Replace the name block**

Replace `NewPersonForm.tsx:25-46` — the five `<Field>` elements from `First name` through `Name at birth`. This form has no `was()` restoration (it does not re-render with submitted values), so the inputs are bare:

```tsx
      <FieldRow>
        <Field label="First name">
          <input name="given" type="text" required autoComplete="given-name" />
        </Field>

        <Field label="Middle name">
          <input name="middle" type="text" autoComplete="additional-name" />
        </Field>
      </FieldRow>

      {/* Full width and unpaired: its hint is the longest line in the block,
          and a half-width box with an empty cell beside it reads as a field
          someone forgot to fill in. */}
      <Field label="Preferred name" hint="What they go by, if different — “Tom” for Thomas.">
        <input name="preferred" type="text" autoComplete="nickname" />
      </Field>

      <FieldRow>
        <Field label="Last name">
          <input name="surname" type="text" autoComplete="family-name" />
        </Field>

        {/* "Maiden name", not "Name at birth": the query layer derives
            maidenName from this and the profile renders "(née Sullivan)".
            The field itself is still birthSurname. */}
        <Field
          label="Maiden name"
          hint="Their last name before marriage, if it changed."
        >
          <input name="birthSurname" type="text" autoComplete="off" />
        </Field>
      </FieldRow>
```

Note this form's Preferred name hint reads "What they **go** by" (present tense) while `RelativeForm`'s reads "What they **went** by". That difference is pre-existing and deliberate — leave both as they are.

- [ ] **Step 3: Widen the form, fix the ragged widths, add the width rule**

In `NewPersonForm.module.css`, replace the opening `.form` rule and the `.form textarea` rule:

```css
.form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-5);
  max-width: 32rem;
}

.form textarea {
  width: 100%;
}
```

with:

```css
/* `stretch`, not `flex-start`: under flex-start every field shrank to its own
   contents, so the two fields carrying hint paragraphs rendered wider than the
   three without one. That is why the column was ragged, and why the two halves
   of a FieldRow would otherwise be unequal. */
.form {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-5);
  max-width: 32rem;
}

/* The one child that must not stretch — a single action, not a full-width bar. */
.form > button {
  align-self: flex-start;
}

/* Scoped to input[type='text'], not a bare `input`: a bare selector would
   stretch the gender radios below to the full width of the form.
   RelativeForm.module.css scopes its own copy the same way. */
.form select,
.form input[type='text'] {
  width: 100%;
}

.form textarea {
  width: 100%;
}

/* 39rem, not more: .main (authed.module.css) caps its content box at
   42rem minus 3rem of padding = 39rem = 624px, so anything larger here
   renders identically and only misleads whoever tunes it next. Each half
   of a paired row is therefore ~300px — enough for a name, with the
   Maiden-name hint wrapping to two lines. */
@media (min-width: 900px) {
  .form {
    max-width: 39rem;
  }
}
```

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`
Expected: no output, exit 0.

- [ ] **Step 5: Lint**

Run: `npx eslint .`
Expected: `0 errors`. One pre-existing warning (`'tenant' is defined but never used` in `tests/rls-isolation.test.ts`) is present before this work starts and is not yours to fix.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: all files pass, with no test file edited.

- [ ] **Step 7: Commit**

```bash
git add "src/app/(authed)/person/new/NewPersonForm.tsx" \
  "src/app/(authed)/person/new/NewPersonForm.module.css"
git commit -m "feat: same paired name block and Maiden name label on the add-person form"
```

---

### Task 3: Amend the gate doc

`docs/GATE-maiden-name-on-create.md:9` quotes the old label and hint verbatim as the record of what shipped as `a3a4274`. It is amended, not edited: a gate doc rewritten to claim it always said "Maiden name" stops being evidence of anything.

**Files:**
- Modify: `docs/GATE-maiden-name-on-create.md`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing.

- [ ] **Step 1: Add the amendment**

Immediately after the "What shipped" paragraph that ends *…so the profile reads
*Diana Keefe (née Sullivan)*.*, insert:

```markdown
**Amended 2026-08-11.** The field was renamed **Maiden name**, with the shorter
hint "Their last name before marriage, if it changed." The label above is what
originally shipped and is left as written; "Name at birth" was the only place in
the app that called it something other than a maiden name, and it read as "their
full original name" rather than the surname they were born with. Nothing under
the label changed — the form field is still `birthSurname`. See
`docs/superpowers/specs/2026-08-11-name-fields-two-column-design.md`.
```

- [ ] **Step 2: Confirm the old label survives nowhere in `src/`**

Run: `grep -rIn 'label="Name at birth"' src tests`
Expected: **no matches.** Grep for the label attribute, not the bare phrase: Tasks 1 and 2 each add a code comment that quotes the old phrase to contrast it with the new one, so a bare-phrase search returns two expected hits from those comments alone. Matches under `docs/` are correct and expected — that is the historical record.

- [ ] **Step 3: Commit**

```bash
git add docs/GATE-maiden-name-on-create.md
git commit -m "docs: record the Name at birth to Maiden name rename on the gate"
```

---

### Task 4: Verify in a real browser

Nothing above proves what the change is for. CSS grid behavior at a breakpoint is not observable from a passing node test.

**Files:** none modified.

**Interfaces:**
- Consumes: Tasks 1–3, committed.
- Produces: nothing.

- [ ] **Step 1: Start the dev server**

Run: `npm run dev`
Expected: server listening, no build error in the output.

- [ ] **Step 2: Check the add-relative form at desktop width**

Open `/person/<id>/add/sibling` for any person, at a viewport ≥1000px wide.

Confirm all five:
- First name and Middle name sit on one row, equal width.
- Preferred name is one full-width field below them, its hint on a single line.
- Last name and Maiden name sit on one row, equal width.
- The label reads **Maiden name** with the hint "Their last name before marriage, if it changed."
- The submit button is **not** full width.

- [ ] **Step 3: Check the same form at phone width**

Narrow the viewport below 900px (or use device emulation at 390px).

Confirm: five name fields stacked in the original order — First, Middle, Preferred, Last, Maiden, then Gender — with the same vertical spacing between them as between Gender and Born below. No horizontal scrollbar.

- [ ] **Step 4: Check the add-person form at both widths**

Repeat Steps 2 and 3 at `/person/new`. Same five checks, then confirm the Notes textarea and the gender radio rows are unchanged — in particular that the **radios are not stretched to the full width of the form**, which is what a bare `input` selector in the CSS would have caused.

- [ ] **Step 5: Save a person with a maiden name, end to end**

On `/person/new`, enter First name `Diana`, Last name `Keefe`, Maiden name `Sullivan`, and save.

Expected: the person's profile reads **Diana Keefe (née Sullivan)**. This is the one check that proves the renamed label still writes the same `birthSurname` the derivation reads.

- [ ] **Step 6: Report**

State what was confirmed and, if anything failed, what and where. No commit — this task changes no files.

---

## Out of scope

- Pairing Born + Birthplace, or any field below the name block.
- The `married-name` guided flow and the profile's maiden-name prompt. They already say "maiden name"; this rename aligns the form to them.
- Any change to how `birthSurname` is stored, derived or displayed.
- A width change to any form other than these two.
- Adding component-test infrastructure (jsdom, testing-library) to this repo.
