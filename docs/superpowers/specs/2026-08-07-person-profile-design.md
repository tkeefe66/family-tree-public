# Person profile — richer form, marital status, maiden names (design)

Written 2026-08-07, after phase 1c shipped. This is **Plan A** of a two-part
split; contacts (email / LinkedIn / Facebook / Instagram) are **Plan B** and are
deliberately not in this document.

## Context

The tree holds one real person. Before real family data goes in, the person form
needs to capture what people actually know, and adding a family needs to stop
being one-person-at-a-time. Two complaints drove this:

1. The form is thin — first/last name, a sex field, a date. No birthplace, no
   sense of who the person *is*.
2. Adding a parent redirects back to the **original** person, so giving that
   parent a spouse means finding them again. The buttons exist; the path back to
   them doesn't.

## Scope

**In:** field renames; a widened gender field; birthplace; a date picker that
assists rather than replaces free text; derived marital status with an optional
override; marriage and divorce dates and places; a guided maiden-name workflow;
a chaining banner after any add.

**Out:** contact and social fields (Plan B — they carry real personal data about
living relatives and deserve their own review cycle), per-field contact
visibility, member removal, role management.

## Decisions

**"Given name" → "First name", "Surname" → "Last name". Labels only** — the
columns stay `given` and `surname`.

**"Sex at birth" → "Gender", with more than three options.** One field, as
asked. The existing `sex_at_birth` enum is widened rather than replaced:

```
'M' | 'F' | 'U'  →  'M' | 'F' | 'NONBINARY' | 'OTHER' | 'UNDISCLOSED' | 'U'
```

Labelled Female · Male · Non-binary · Other · Prefer not to say · Unknown.

Two consequences, both accepted deliberately:

1. **GEDCOM export becomes lossy.** The `SEX` tag admits only M/F/U, so anything
   outside M/F exports as `U`. That is the honest mapping — writing a
   non-standard value would produce a file other genealogy tools misread. The
   export needs an explicit mapping function, not a raw passthrough as today
   (`src/lib/gedcom/export.ts:108`).
2. **The column keeps the name `sex_at_birth` while holding gender.** Renaming it
   would touch schema, repos, queries, actions, GEDCOM, fixtures and a wide
   spread of tests for a naming improvement alone. Recorded as debt below rather
   than done here; widening in place is the cheap, reversible half.

> Earlier in this design the change was scoped to a label only, keeping M/F/U.
> Adding richer options is what forces the enum change — a field called Gender
> offering three biological values was the thin part.

**Marriage and divorce get dates and places.** `event_subject_type` already
includes `UNION` and `event_type` already has `MARRIAGE` and `DIVORCE`, so
"married in 1962 at St Mary's" is expressible today and simply has no UI. Adding
it also strengthens marital-status derivation, which reads a `DIVORCE` event as
one of its signals.

**The date picker assists; free text stays authoritative.** This app is
capture-first: `"abt 1850"`, `"between 1850 and 1860"`, `"sometime in the war"`
all save verbatim and never block. A picker cannot express those, and most
ancestors past living memory have approximate dates. The picker writes an exact
date **into** the existing text field for the case where one is known. The field
remains the source of truth and `parseFreeDate` remains the only parser.

**Marital status is derived, with an optional override.** A stored status drifts:
add a spouse and a `marital_status` column still reads "single" until someone
remembers. Derivation cannot go stale. But it also cannot know that someone was
married to a person who isn't in the tree, and cannot distinguish "single" from
"no data" — so one nullable override column covers what derivation can't,
following the `person.privacy_override` idiom already in the schema.

**Maiden names are kept, not overwritten.** `name_type` already has `BIRTH` and
`MARRIED`, a person may hold many names, and `is_preferred` picks the display
name — `nameRepo.add` demotes the previous preferred name in the same
transaction. So this is a guided path through existing structure, not new
structure. Overwriting the surname would destroy the maiden name, which is
usually the more valuable one for tracing a line.

## Data model

One migration. Everything else already exists.

```sql
CREATE TYPE marital_status AS ENUM
  ('SINGLE','MARRIED','PARTNERED','WIDOWED','DIVORCED','UNKNOWN');
ALTER TABLE person ADD COLUMN marital_status_override marital_status;  -- nullable

ALTER TYPE sex_at_birth ADD VALUE IF NOT EXISTS 'NONBINARY';
ALTER TYPE sex_at_birth ADD VALUE IF NOT EXISTS 'OTHER';
ALTER TYPE sex_at_birth ADD VALUE IF NOT EXISTS 'UNDISCLOSED';
```

Nullable `marital_status_override` means "derive it". Non-null means a human
asserted it.

**Implementation trap:** `ALTER TYPE ... ADD VALUE` cannot have its new value
*used* in the same transaction, and drizzle wraps each migration in one. Adding
values without inserting rows that use them is fine, but the migration must not
also seed or backfill anything with the new values. Keep it to the three ALTERs
and the column add.

Birthplace, marriage dates and marriage places need **no** schema change: birth
is an `event` on a `PERSON`, marriage is an `event` on a `UNION`, events carry
`place_id` and the full fuzzy-date column set, and `placeRepo.findOrCreate`
de-duplicates by `(tenant_id, raw_text)`.

## Derivation

`deriveMaritalStatus(personId)` — pure over data the caller supplies, so it is
testable without a database.

Precedence, most specific first:

1. `marital_status_override` non-null → that value, verbatim.
2. A current, non-deleted `MARRIAGE` union whose partner has a `DEATH` event →
   `WIDOWED`.
3. A current, non-deleted `MARRIAGE` union → `MARRIED`.
4. A current, non-deleted `PARTNERSHIP` union → `PARTNERED`.
5. Any union with `is_current = false`, or a `DIVORCE` event on a union →
   `DIVORCED`.
6. Otherwise → `UNKNOWN`.

**No unions means `UNKNOWN`, never `SINGLE`.** Absence of data is not evidence of
singleness, and a family tree that guesses will be wrong about people who simply
haven't been filled in yet. `SINGLE` is reachable only through the override.

Where an override disagrees with the tree, the override wins but the UI says so
— "Married" vs "Single (set manually)" — and the details page can clear it back
to derived. Silently preferring one over the other is how the drift this design
avoids creeps back in.

## Flows

### The form (`/person/new` and `/person/[id]/add/[relation]`, shared)

First name · Last name · Gender · Born (free text + calendar button) ·
Birthplace · Relationship status (optional; writes the override only when set to
something other than "Unknown").

Only the first name stays required. Everything else remains optional —
capture-first applies to the whole form, not just dates.

### Chaining

After **any** successful add, land on a banner naming the person just created,
with **Add their spouse / children / parents / siblings** pointing at the *new*
person's add routes. This is the actual fix for the reported friction: the
add-relative flow currently redirects to the original person, stranding the new
one.

### Marriage details

The add-spouse form gains **Married on** (free text + calendar assist, same
component as Born) and **Married at**. Both optional. When either is filled, a
`MARRIAGE` event is created with `subject_type = 'UNION'` against the new union,
its place resolved through `placeRepo.findOrCreate`.

An empty date and empty place create **no event at all** — not an event with
`UNKNOWN` values. Same capture-first rule birth already follows: absent is
absent.

A union's details also allow recording a `DIVORCE` event the same way, which is
what moves derived status to `DIVORCED` without needing `is_current` toggled by
hand.

Focus view shows the union line as **⚭ Married 1962 · St Mary's, Boston** when
the data exists, falling back to today's bare **⚭ With Anna Rossi** when it
doesn't.

### Maiden name

When a `MARRIAGE` union is created through add-spouse, the banner additionally
offers *"Did Mary's last name change?"* → a short form adding a `MARRIED` name as
preferred. The `BIRTH` name is untouched and becomes the maiden name.

Offered for **either** partner, not only the wife — the assumption that the woman
changes her name is exactly the kind of default a family app should not bake in.

Skipping is a no-op, and the same result is reachable any time from the person's
Names section.

### Display

A person with a preferred `MARRIED` name **and** a `BIRTH` name with a different
surname displays as **Mary Keefe (née Sullivan)**. Derived, never stored.

## Guards and invariants

Inherited: zero `any`; soft delete only; `revision` append-only; every
client-supplied id verified through a tenant-scoped read before any write; no
direct db access from `src/app/**`; no `Promise.all` sharing one `tx`;
`withTenant` stays READ COMMITTED.

Specific to this work:

- Birthplace goes through `placeRepo.findOrCreate` on the tenant-scoped `tx` —
  never a raw insert, or the place table fills with duplicates.
- Adding a `MARRIED` preferred name must not orphan the `BIRTH` name's
  preference silently; `nameRepo.add`'s demotion already records revisions, and
  that must keep happening so the change is undoable.
- The override is a person column, so it is RLS-protected like the rest of
  `person`. Setting it goes through a server action, not the page.

## Testing

- Derivation: one case per precedence branch, plus the two that are easy to get
  wrong — no unions is `UNKNOWN` not `SINGLE`, and a soft-deleted union does not
  count. Pure function, no database needed.
- Override: wins over a contradicting tree; clearing it returns to derived.
- Birthplace: creates a place, reuses an existing one with the same text rather
  than duplicating, and an empty value creates no place at all.
- Date picker: the free-text field still accepts and stores `"abt 1850"`
  unchanged when the picker is never opened.
- Maiden name: adding a `MARRIED` preferred name leaves the `BIRTH` name intact
  and demotes its preference; display derives "née" correctly; skipping changes
  nothing.
- Chaining: after adding a relative, the banner's links target the **new**
  person, not the original — the bug being fixed.
- Gender: every new enum value round-trips through create and read; GEDCOM
  export maps `NONBINARY`/`OTHER`/`UNDISCLOSED` → `U` and leaves `M`/`F`
  untouched. The mapping is where this can silently go wrong, so it gets a case
  per value rather than one representative.
- Marriage details: date and place both save against the union, not either
  partner; an empty date and place create no event; a `DIVORCE` event moves
  derived status to `DIVORCED` without touching `is_current`; the focus-view
  union line falls back cleanly when there is no marriage event.

Value shapes matter as much as sequences here: the phase-1b jsonb Critical hid
behind fixtures that were all non-JSON-parseable. Any test asserting on stored
date values should include a bare year.

## Deferred

- **Contacts and social profiles (Plan B)** and per-field contact visibility.
- **Renaming `sex_at_birth` → `gender`.** The column now holds gender while
  named for sex at birth. Recorded as debt: a rename touches schema, repos,
  queries, actions, GEDCOM, fixtures and many tests, and buys naming clarity
  only. Worth doing on a quiet day, not in the middle of this.
- **A round-trip-safe gender export.** GEDCOM `SEX` cannot carry non-binary
  values, so exporting and re-importing collapses them to `U`. GEDCOM 7 adds
  `X`, and a custom `_GENDER` tag is the usual escape hatch; neither is in scope
  here.
- **"Single" as a derived state.** It remains assertion-only, because no
  arrangement of tree data distinguishes "single" from "not filled in yet".
- Member removal and role management.
