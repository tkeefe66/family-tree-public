# Adding a second spouse or partner — gate

Shipped as `a5d0323` on 2026-08-11.

## The question that prompted it

Whether to gate a second spouse until the first is marked deceased, separated or
divorced. The answer was no, and the reasoning is the point:

A genealogy tree records what sources say, not what is legal. Three cases break
a gate immediately — you often **find the second marriage first**; you may know
there were two and **not know how the first ended**; and **polygamy is real and
historical**. A gate would refuse a record the researcher has in front of them,
so they either lose it or invent an ending they do not have.

The underlying worry was still real: since the save-and-continue work, "Add
another" sits one row from "Nothing else", so a second spouse can be created
without noticing. The fix is to make it deliberate, not impossible.

## What shipped

Adding a spouse or partner to someone who already has a current one asks, per
existing relationship:

> **Ellen Sullivan is already recorded as married to Daniel Walsh. Did that end?**
> No — Daniel Walsh and this person are both current *(default)*
> Divorced · Widowed — Daniel Walsh died · Separated · It ended, but not known how

"Both are current" is the default, so nothing is forced and the pre-existing
behaviour is what happens if the question is ignored.

## What each answer can actually record

Only two of the endings are distinguishable in the model, and the options say so
rather than offering five outcomes that collapse into three:

| Answer | Written | Union reads |
|---|---|---|
| Both current | nothing | CURRENT |
| Divorced | `is_current` false + a dateless DIVORCE event | DIVORCED |
| Widowed | `is_current` false + a dateless DEATH on **the partner** | WIDOWED |
| Separated / not known | `is_current` false | ENDED |

A dateless event is still an assertion. Capture-first says a MARRIAGE with no
date and no place is no event at all, because nothing was claimed; here the
claim *is* "they divorced", and the date simply is not known.

Divorce is not offered for a partnership — it does not divorce, and "separated"
says the same thing without claiming a legal event that never happened.

## The side effect to be deliberate about

**"Widowed" records a death for somebody other than the person whose form this
is.** That is what the answer asserts, and it is what makes the chart say
Widowed rather than Former partner — but it is a write about a third party from
a form about someone else, so the option names them: "Widowed — Daniel Walsh
died". It is skipped entirely for anyone already recorded as dead, and it is
undoable from Activity like any other write.

## Ordering

The ending is applied **after** the new relationship is saved, never as a
condition of it. A record has to hold a second marriage found before the first
one's ending is known. If ending the old union then fails, the new one is
already safe and the error is surfaced rather than swallowed.

## Verified

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean. `npm test` — 692.
- 5 unit tests: separated writes only `is_current`; divorced produces DIVORCED;
  widowed records **the partner's** death and not the survivor's; someone
  already recorded as dead gets no second death event; and a union the person is
  not in is refused with nothing written.
- 6 browser checks: the question appears per current relationship and names who,
  "both are current" is the default, the options match what the record can hold,
  and choosing divorced leaves the new spouse recorded with the earlier
  relationship reading as divorced.

## Known and accepted

- **Two concurrent spouses remain recordable**, deliberately. The chart draws
  both as current, which is correct where it is true.
- **Separated and "not known" are indistinguishable afterwards.** Both are
  ENDED. Recording which would need a field the schema does not have.
- **The question is not asked when linking someone already in the tree**, only
  when the relationship is being created — the same submit either way, so the
  answer still applies.
