# A name that changed on marriage — gate

Captured when the person is created, rather than prompted for afterwards.

Shipped as `a3a4274` on 2026-08-11.

## What shipped

A **Name at birth** field under Last name on both create forms, hinted "Only if
their last name changed when they married." Filling it records the birth surname
as a `BIRTH` name and the one you typed as a `MARRIED` one, so the profile reads
*Diana Keefe (née Sullivan)*.

**Amended 2026-08-11 in `0820b4d`.** The field was renamed **Maiden name**, with the shorter
hint "Their last name before marriage, if it changed." The label above is what
originally shipped and is left as written; "Name at birth" was the only place in
the app that called it something other than a maiden name, and it read as "their
full original name" rather than the surname they were born with. Nothing under
the label changed — the form field is still `birthSurname`. See
`docs/superpowers/specs/2026-08-11-name-fields-two-column-design.md`.

**Amended again 2026-08-11.** The hint under Maiden name was dropped, along with
the one under Preferred name. Both labels say what the field is, and a create
form that explains every box in a paragraph of grey text is slower to fill than
one that does not. The field is unchanged; only the guidance under it is gone.

## Why not trigger it from gender

The suggestion was to reveal it when Female is chosen on a spouse. The prompt it
replaces was already deliberately gender-neutral — the person page's comment says
the schema has no opinion about who in a marriage changes their name.

Inferring from gender is wrong for a man taking his wife's name, for same-sex
couples, and for the many cultures where the surname does not change at all —
Spain, Iceland, Korea, Québec. In a genealogy app those are branches, not edge
cases.

Asking the question outright is also simply better: it captures the fact while
you are typing the name, instead of on a banner after the save that the new
save-and-continue chaining makes easy to skip. That skipping was the real
problem.

## The interaction that would have silently lost data

`maidenNameFor` required the **displayed** name to be the married one. With the
preferred-name feature, someone with both a married name and a nickname displays
the nickname — so the née vanished with no error anywhere.

The rule is now: a `MARRIED` name must **exist**, but need not be the one on
display. Existence is still required, and is what separates a maiden name from
any other reason two rows disagree about a surname — an anglicisation, a
religious name, a spelling correction.

Found by reasoning about the two features together before writing the field, not
by a failing test — nothing would have failed.

## Verified

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean. `npm test` — 687.
- 5 unit tests: birth and married rows written with the right preference; the
  maiden name surfacing on the profile; **the nickname combination keeping it**;
  an unchanged surname writing no married name at all; and the whole thing
  behaving identically for a man who took his wife's name.
- Existing maiden-name and marital-status tests pass untouched, which is what
  says the generalised rule did not change what it used to do.
- 5 browser checks: the field present and hinted, the hint wired to the input
  rather than merely displayed, the field **not** appearing or disappearing with
  gender, and a full round trip ending in a profile that reads
  "Diana Keefe (née Sullivan)".

## Known and accepted

- **Offered on every relation, not just spouse.** It is optional and labelled;
  a mother added through "Add parent" is as likely to have changed her name as
  one added through "Add spouse", and a rule that lists which relations may ask
  is a rule that will be wrong.
- **Only one married name at creation.** Further names, and changing which is
  preferred, are on the person's details page as before.
- **The other partner's name change still needs the banner.** This form asks
  about the person being added; the person you started from is handled by the
  existing prompt on their page.
