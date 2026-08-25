# The name fields, paired on desktop — design

Reported from the live site, 2026-08-11, against the add-relative form: five name
fields in one tall column, each a different width, and a field labelled "Name at
birth" that records what everything downstream calls a maiden name.

Two changes, both confined to the two create forms:

1. On desktop the five name fields become three rows — First + Middle, Preferred
   alone, Last + Maiden.
2. "Name at birth" becomes "Maiden name".

---

## What is actually wrong today

**The column is taller than it needs to be.** First, Middle and Last names are
short values that read as one unit. Stacking them singly makes a form of five
scrolls where three would do, and on a wide screen the right half of the page is
empty while the reader scrolls.

**The widths are ragged.** Both forms are
`display: flex; flex-direction: column; align-items: flex-start`. A flex child
under `flex-start` shrinks to its content, so a field's width is decided by the
widest thing inside it. Preferred name and Name at birth carry hint paragraphs;
the other three do not. That is the whole reason those two boxes are wider in the
report — not a width rule anywhere, an absent one. Fixing the pairing without
fixing this would leave the two columns of each row visibly unequal.

**The label names the wrong thing.** The column stores `birthSurname`, the query
layer derives `maidenName` from it (`profile.ts:371`), the profile renders
"(née Sullivan)", and there is a whole guided `married-name` flow built on it.
"Name at birth" is the only place in the app that calls it something else, and it
reads as "their full original name" rather than "the surname they were born
with".

---

## Decisions taken

| Question | Decision |
|---|---|
| Desktop form width | `32rem` → `39rem` at the existing `900px` breakpoint |
| Preferred name | Full width, its own row |
| Which forms | Both — `RelativeForm` and `NewPersonForm` |
| The maiden-name hint | Shortened |
| Below 900px | Unchanged: five stacked fields, same order |

`900px` is not a new breakpoint. It is the one the tree pages already use
(`tree/page.module.css:9`, `TreeExplorer.module.css:36`), and adding a second
desktop threshold would mean the app changes shape twice on the way to a laptop.

`39rem` (624px), not the `44rem` first proposed: the shared `.main` container
(`authed.module.css`) caps content at `42rem` minus `3rem` of padding, so
`39rem` is the widest the form can actually render — anything larger is
unreachable. That still beats splitting the current `32rem`: ~300px per
column versus ~244px, though the Maiden-name hint wraps to two lines at that
width rather than one. Accepted rather than widening the page shell past
every other page in the app.

---

## 1. `FieldRow` — one component, both forms

The pairing is identical on both forms, so it lives in one place rather than as
duplicated grid rules in two CSS modules.

`src/app/ui/FieldRow.tsx`:

```tsx
/** Two fields side by side on desktop, stacked below 900px. Presentational
 *  only — the Fields inside keep their own labels, hints and wiring. */
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className={styles.row}>{children}</div>
}
```

`FieldRow.module.css`:

```css
.row {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-5);
}

@media (min-width: 900px) {
  .row { grid-template-columns: 1fr 1fr; }
}
```

The gap is `--space-5`, the same gap both forms already put between fields, so a
stacked `FieldRow` on a phone is indistinguishable from the fields not being
wrapped at all. That is the property that makes the mobile layout provably
unchanged rather than merely similar.

It takes `children` rather than two named props. The grid is fixed at two
columns on desktop, though, so exactly two children are supported — a third
would wrap alone onto its own row, not join a row of three.

## 2. The block, in both forms

```tsx
<FieldRow>
  <Field label="First name">…</Field>
  <Field label="Middle name">…</Field>
</FieldRow>

<Field label="Preferred name" hint="…">…</Field>

<FieldRow>
  <Field label="Last name">…</Field>
  <Field label="Maiden name" hint="Their last name before marriage, if it changed.">…</Field>
</FieldRow>
```

Every `name`, `required`, `autoComplete` and `defaultValue` is carried over
untouched — including `RelativeForm`'s `was('given')` / `was('middle')` /
`was('surname')` / `was('birthSurname')` reset-restoration, which is per-input
and does not care what wraps it.

Preferred name stays full width and unwrapped. Its hint — *What they went by, if
different — "Tom" for Thomas* — is the longest line in the block, and a half-width
box with an empty cell beside it reads as a field someone forgot to fill in.

## 3. Width and the ragged edges

In **both** `NewPersonForm.module.css` and `RelativeForm.module.css`:

```css
.form {
  align-items: stretch;   /* was: flex-start */
  max-width: 32rem;
}

.form > button { align-self: flex-start; }

@media (min-width: 900px) {
  .form { max-width: 39rem; }
}
```

`stretch` is what makes every field the width of the form instead of the width of
its own contents. The submit button is the one child that must not stretch — it
is a single action, not a full-width bar — hence the `align-self` on it.

`NewPersonForm.module.css` additionally needs what `RelativeForm.module.css`
already has:

```css
.form select,
.form input[type='text'] { width: 100% }
```

Without it a stretched field still contains a browser-default-width input. The
selector is scoped to `input[type='text']` rather than `input` because a bare
`input` would also stretch the gender radios to the full width of the form —
which is why `RelativeForm.module.css` scopes its own copy the same way.

**`Field.module.css` is not touched.** Ten other forms consume `Field` —
login, invite, union editing, the details page's four forms — and a width rule
added there would silently reshape all of them. The rules stay scoped to the two
forms this change is about.

Everything below the name block — the mode segmented control, the gender chips,
Born, Birthplace, Notes, the radio groups — inherits the 39rem width as a single
wide column. Pairing those too is deliberately out of scope: names are the group
that reads as pairs, and the "After saving" and gender lists are choices to read
down, not fields to fill across.

## 4. The rename

Label and hint only. `name="birthSurname"` is unchanged, so
`actions.ts`, `RESTORED_FIELDS`, `createPerson`, `maidenNameFor` and every test
are untouched by definition.

| Where | From | To |
|---|---|---|
| `NewPersonForm.tsx:42` | `Name at birth` | `Maiden name` |
| `RelativeForm.tsx:294` | `Name at birth` | `Maiden name` |
| both hints | `Only if their last name changed when they married. Leave blank if it stayed the same.` | `Their last name before marriage, if it changed.` |

`docs/GATE-maiden-name-on-create.md:9` quotes the old label and hint verbatim as
the record of what shipped. It gets a line saying the label was renamed on
2026-08-11 rather than being edited to pretend it always said "Maiden name" — a
gate doc that rewrites its own history stops being evidence.

No test asserts either string; both were verified absent from `tests/` before
this was written.

---

## Out of scope

- Pairing Born + Birthplace, or any field below the name block.
- The `married-name` guided flow and the profile's maiden-name prompt. They
  already say "maiden name" and are what this rename aligns the form *to*.
- Any change to how `birthSurname` is stored, derived or displayed.
- A width change to any form other than these two.

## Testing

`FieldRow` is a presentational wrapper with no logic; a unit test asserting a div
has a class would test React, not this change. Verification is therefore:

- **The suite stays green untouched.** `maiden-name`, `actions-person`,
  `profile-marital`, `person-labels` and `audit-regression` all exercise the path
  under this label. None may need editing — if one does, the rename reached
  further than intended and that is the finding.
- **Lint and typecheck**, both run before the work is called done.
- **A real browser, four screens:** `/person/new` and
  `/person/[id]/add/sibling`, each at a desktop width and at a phone width.
  Confirming: three paired rows above 900px; five stacked fields below it with the
  same spacing as today; every field the same width as its row; the button not
  full-width; and a save that round-trips a maiden name.
