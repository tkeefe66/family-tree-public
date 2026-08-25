# A spouse who is also a parent — gate

What was and was not verified. Design:
`docs/superpowers/specs/2026-08-11-spouse-as-second-parent-design.md`.

Deployed as `9c0a0fb` (the fix) and `986ea6a` (the correction below) on
2026-08-11.

---

## What it fixes

Reported twice from the live site: add a parent to someone, then give that
parent a spouse, and the spouse never appears. Two unrelated unions were being
written — `(parent + nobody)` holding the child, and `(parent + spouse)` holding
nothing — and the Parents band draws the one the focus person is a child of.

`_addSpouse` can now adopt an existing single-parent union: the spouse fills its
empty slot and becomes a parent of its children. The adopted union **becomes**
the relationship rather than gaining a sibling row, which is what stops the
couple being recorded twice.

## Automated

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean.
- `npm test` — 621 passing at the time of this branch.
- 12 new tests in `tests/actions-family.test.ts`: adoption fills the empty slot
  and creates no second union; the relationship lands on the filled side only;
  the wedding attaches to the adopted union; the child reads back with both
  parents in one union; and five refusals that each leave nothing written — a
  full union, a childless union, a union the person is not in, a cycle, and a
  duplicate couple.

## In a browser

10/10 on the form, including the one that matters most on this form: React 19
resets it after a Server Action, and a silent revert here would adopt a family
the user deselected or drop the one they chose. Both new controls survive a
refused save.

End to end through the real form: one union, spouse in the empty slot, `STEP`
recorded on that side only, and the child's tree drawing both parents joined.

## The defect this gate exists to record

**The question shipped preselected to "No", and "No" is the old behaviour.**
Filling the form top to bottom and pressing the button silently reproduced the
original bug — which is exactly what happened, and it was reported a second time
from the live site before the mistake was understood.

The reasoning was that ignoring the question should preserve the form's old
behaviour. That is backwards when the old behaviour is the defect: it made the
default the bug. Nothing is preselected now, the radios are `required`, and the
form will not submit until one is chosen.

Reproduced before and after with the same steps — spouse missing, then present.

## Known and accepted

- **Existing split pairs are not repaired.** This prevents new ones. A pass that
  finds and merges records already written the old way is separate work.
- **One relationship covers all of a union's children.** A spouse who is
  biological parent to one child and step to another belongs on the details
  page, not on an add form.
- **Adding a partner already recorded as one is refused**, not merged. A second
  save would otherwise overwrite a wedding date recorded earlier, and an
  accidental double-add is indistinguishable from a deliberate edit.
