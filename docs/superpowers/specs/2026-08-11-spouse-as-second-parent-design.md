# A spouse who is also a parent — design

Reported from the live tree, 2026-08-11: a parent was added to a person, then a
spouse was added to that parent, and the spouse never appeared in the tree.

Nothing was lost. The two actions wrote two unrelated records:

| Record | Partners | Children | Written by |
|---|---|---|---|
| A | Test Parent 1 + *nobody* | Deliverability Check | `_addParent`, no-union branch |
| B | Test Parent 1 + spouse | none | `_addSpouse` |

The focus page's Parents band draws the union the focus person is a **child of**,
which is A. The spouse is in B. The chart is correct; the model is what surprises
the user.

Two independent causes, both fixed here.

---

## Cause 1: `_addSpouse` never fills an open slot

`_addSpouse` calls `unionRepo.create` unconditionally (`family.ts:177`). It has no
branch that reuses an existing union, so a person with a single-parent union
always ends up with a second, disconnected record when a partner is added.

`_addParent` does the opposite — it looks for an open slot on the child's parent
unions and fills it (`family.ts:684`). The two builders disagree about the same
situation, and which one you happen to use decides whether your tree connects up.

## Cause 2: nothing stops a couple being recorded twice

`findUnionBetween` exists and is used by exactly one caller,
`_addChildToPerson` (`family.ts:608`). Neither `_addSpouse` nor `_addParent`
consults it, so adding the same person as a spouse twice silently produces two
live unions for one couple. Every downstream reader then has to guess which one
carries the marriage.

---

## Decisions taken

| Question | Decision |
|---|---|
| Where the "also a parent?" question is asked | On the add-spouse form, before saving |
| The child's relationship to the new parent | Asked on the same form, not assumed |
| Adding a spouse who is already a partner | Refused, with a message naming the existing relationship |

The relationship is asked rather than defaulted because a new spouse is precisely
the case most likely to be a **step**-parent. Assuming `BIOLOGICAL` would assert
parentage the app was never told, and `UNKNOWN` would throw away something the
user knows at the exact moment they know it.

---

## 1. One couple, one union

The heart of the fix: when the user says the spouse is also a parent of an
existing union's children, that union **becomes** the relationship. No second
record is written.

This is what makes the fix a fix rather than a patch. Filling the parent slot but
still creating a separate union for the marriage would leave the couple recorded
twice — the very thing Cause 2 is about.

Consequently **at most one** union can be adopted per save: a marriage is one
relationship and can only live on one row. Where a person has several unions with
an open slot, the form offers them as a mutually exclusive choice rather than a
set of checkboxes.

### `_addSpouse` gains one optional field

```ts
export type AddSpouseInput = {
  personId: string
  spouse: NewOrExisting
  unionType?: FamilyUnion['type']
  marriedOn?: DateInput
  marriedAtText?: string
  /** Adopt an existing single-parent union as THIS relationship rather than
   *  creating a new one: the spouse fills its empty partner slot and becomes a
   *  parent of its children. Omitted — the overwhelmingly common case — the
   *  behaviour is exactly what it was. */
  alsoParentOf?: { unionId: string; relationship: ParentRel }
}
```

### Order of operations

Guards refuse before anything is written, and the tenant graph lock is taken
before the first guard read — the standing rule in this file.

1. `assertMarriageAllowedOn` on the input, as today: refuses before taking a lock
   or creating a person.
2. `lockTenantGraph`, `requireLivePerson`, self-spouse guard, as today.
3. `resolvePerson` → `spouseId`.
4. **Duplicate guard.** `findUnionBetween(personId, spouseId)`; if a live union
   exists, refuse naming both people.
5. If `alsoParentOf` is absent → `unionRepo.create`, exactly as today.
6. If present → validate, then adopt:
   - the union is live and holds `personId` in one slot;
   - its **other slot is null** — a full union cannot be adopted;
   - it has at least one child — otherwise there is no parenthood to assert and
     nothing to distinguish it from a plain new union;
   - `assertNoCycleForUnionPartner(tx, unionId, spouseId)` — filling the slot
     makes the spouse a parent of every child on that union, which is exactly the
     edge `_addParent` guards before its own slot fill;
   - `unionRepo.update` sets the empty slot to `spouseId` **and** the union's
     `type` to `unionType`;
   - `unionRepo.updateChild` sets each child link's `relationshipToParentA/B` —
     whichever slot was filled — to the chosen relationship.
7. The MARRIAGE event, if any, is written against whichever union step 5 or 6
   produced.

Both repo methods already record revisions, so undo covers this with no new work.

### Why "must have a child"

An open-slot union with no children is an empty record; the tree already hides it
(see the connected-tree-view spec). Adopting one would be harmless but the form
would be asking a question with no content — "is this spouse also a parent of
nobody?" — so those unions are simply not offered.

## 2. Refusing a duplicate couple

Before any write, in `_addSpouse`:

> **Jane Doe is already recorded as Test Parent 1's partner.** Open that
> relationship to change its details.

Refusing rather than reusing-and-updating is the safer default: a second save
would otherwise overwrite a wedding date recorded earlier, and an accidental
double-add is indistinguishable from a deliberate edit. The union page is where
details get changed, and the message says so.

`_addParent`'s open-slot branch already refuses filling a slot with the person
already in the other one (`family.ts:697`), so its own duplicate case is covered.
This is the matching guard on the spouse side.

## 3. The form

`add/[relation]/page.tsx` computes, for `relation === 'spouse'` only, the target
person's **adoptable** unions from the bundle it already loads: other slot null,
at least one child. No new query.

```ts
export type ParentableUnion = {
  id: string
  /** Display names of that union's children, for the question's wording. */
  childNames: string[]
}
```

`RelativeForm` renders, when that list is non-empty, one radio group:

- **No — partner only, not their parent**
- **Yes — also a parent of Deliverability Check** — one option per adoptable union

**Neither is preselected, and the radios are `required`.**

Selecting an adoptable union reveals a single relationship `<select>` reusing the
existing `RELATIONSHIP_OPTIONS` — the same control the child flow already uses.
One selection covers all of that union's children: they share the same new second
parent, and a spouse who is biological parent to one and step to another is rare
enough to belong on the details page rather than in this form.

**Amended after shipping.** This originally specified "new relationship" as the
preselected default, reasoning that ignoring the question should preserve the
form's old behaviour. That was backwards — the old behaviour is the defect this
exists to remove, so the default WAS the bug, and filling the form top to bottom
and pressing the button reproduced the original report. It was reported a second
time from the live site before the mistake was understood.

The app cannot infer the answer; only the person entering it knows. So nothing is
preselected and the form will not submit until one option is chosen.

The wording was wrong too. A draft told the reader a "No" answer meant the spouse
"will not appear on X's tree", which is false — they appear on their partner's
page, joined. Both answers add the person to the tree. The only thing at stake is
whether the children already recorded gain a second parent, and the options say
that and nothing more.

### The form-reset trap

Both new controls are **controlled**, which on this form has a history: React 19
resets a form after a Server Action settles, restoring controls to their
`checked`/`selected` attributes — the server's first render — while `useState`
keeps the user's choice. On this exact form that previously filed a child under
the wrong parents. See `docs/FOLLOWUPS-union-editing.md`.

Both new controls are therefore re-asserted in the existing `useAfterActionSettles`
callback alongside `mode`, `unionId` and `unionType`. This is not optional
polish: a radio that silently reverts here would adopt the wrong union, or adopt
one the user deselected.

---

## Out of scope

- Repairing relationships already recorded the old way. This prevents new
  occurrences; the existing pair still needs the manual fix (add the spouse as a
  parent from the child's page). A migration or an on-tree prompt is a separate
  piece of work.
- `_addParent` reusing an existing couple's union. It has its own open-slot path
  and its own duplicate guard; the asymmetry that caused this report is on the
  spouse side.
- Per-child relationships within one adopted union.

## Testing

- **Adopting a union:** the spouse fills the empty slot; no second union is
  created; the union's type is set; each child link records the chosen
  relationship on the correct side; a marriage event lands on that union.
- **The reported case end to end:** add parent → add spouse with adoption → the
  child's `getFocusBundle` returns one parent union holding both parents.
- **Refusals, each leaving nothing written:** a full union; a union with no
  children; a union not belonging to the person; a cycle; a duplicate couple.
- **Unchanged behaviour:** omitting `alsoParentOf` creates a new union exactly as
  before, including the marriage event and the capture-first blank handling.
