# Names, gender, and relationship intent — gate

Four changes to the create-a-person forms, from direct feedback on the live
app. Shipped as `6603a43` on 2026-08-11.

---

## What shipped

**Middle name and preferred name** on both create forms. The `person_name`
table has carried `middle` since the schema was written; nothing wrote to it
until now. A preferred name becomes a second `NICKNAME` row marked preferred,
so the tree shows "Tom Keefe" while the birth record keeps "Thomas Michael
Keefe" — a genealogy record wants the name on the certificate as well as the
one people used.

**Gender offers four answers, none preselected.** Female, Male, Non-binary,
Other. Leaving the group blank records "not recorded", which the profile
already renders that way.

**The relation decides the union type.** "Add spouse" records a MARRIAGE and
offers wedding fields; the new "Add partner" records a PARTNERSHIP and does
not. The "Relationship type" select is gone.

## Why the type select had to go

It sat below the name fields as a question people reasonably skipped, and its
default was UNKNOWN — so a marriage entered without noticing it was stored as
an unknown relationship, which the profile then reads as no marriage at all.

Two actions two words apart cannot be skipped in the same way. The intent is
carried by the thing you clicked.

## Why "Unknown" left the gender picker but not the database

Asking someone to click "Unknown" turns an absence into a decision. In genealogy
that absence is constant — a name in a census with no sex written down — and it
is not the same act as choosing an answer.

`parseGender` maps anything absent to `'U'`, so leaving the group blank records
exactly that with no backend change. `GENDER_OPTIONS` remains the full enum, as
the parse whitelist; `GENDER_CHOICES` is the shorter list the forms render. Rows
already holding `UNDISCLOSED` still render, because `GENDER_LABEL` stays total.

"Prefer not to say" left for a different reason: it is a living person's privacy
preference rather than a fact about them, and nothing in the app treated it
differently from Unknown.

## Automated

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean.
- `npm test` — 677 passing.
- 4 tests on names: a middle name lands on the birth row; a preferred name
  creates a second preferred NICKNAME row **carrying the surname** and becomes
  the displayed name; a preferred name equal to the given name writes no second
  row; no preferred name leaves the birth name preferred as before.
- 4 tests on relations: spouse records MARRIAGE, partner records PARTNERSHIP, a
  wedding date on a partnership is still refused, and a new partner's middle and
  preferred names carry through.

## In a browser

10/10 across the three forms: both name fields present on each, four genders
with none preselected, no type select on either spouse or partner, wedding
fields on spouse only, and Add partner offered on both the person page and the
tree panel.

End to end through the partner form, checked in the database rather than
inferred: `BIRTH "Siobhan Bridget Doherty"` not preferred, `NICKNAME "Shiv
Doherty"` preferred, sex `F`, union type `PARTNERSHIP`.

## Known and accepted

- **UNKNOWN is no longer reachable when creating a relationship.** Unions
  already holding it are untouched, and the union page can still set it. If a
  relationship's nature is genuinely unknown, record it and change the type
  there.
- **`UNDISCLOSED` can no longer be chosen.** Existing rows render normally.
- **A preferred name is not offered when linking someone already in the tree.**
  Those forms record a relationship, not a person; names are edited on the
  person's own details page.
- **Only one preferred name at creation.** Further names, and changing which is
  preferred, are already supported on the details page.

## NOT verified

- **Screen reader on the new hint text.** `Field` gained a `hint` prop wired
  through `aria-describedby`, alongside any error — asserted structurally, not
  listened to.
- **A preferred name with no surname.** The NICKNAME row copies whatever surname
  was given; if none was, it holds only the given name, same as the birth row
  would.
