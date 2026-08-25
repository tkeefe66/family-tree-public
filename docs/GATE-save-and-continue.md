# Save and continue — gate

Chaining moved from after the save to the button that performs it. Shipped as
`57dd5c3` on 2026-08-11.

## What shipped

The add-relative form's primary button reads **"Save {relation}"**, and above it
an **After saving** chooser decides where the save lands. The button says what
it will do: *Save child and add their spouse*.

Six choices, in two groups. The first two name the person the form is about —
"Nothing else — back to Ellen Sullivan", "Add another child for Ellen Sullivan".
The rest sit under "…or start on the new person:" and read "Their spouse",
"Their child".

The split exists because the first draft did not have it, and on the child form
"Add another child" and "Add their child" sat two rows apart reading as the same
option while attaching to different people. Naming one side and sub-heading the
other is what tells them apart — one radio group still, split only visually.

## The distinction that had to be right

Two follow-ups that look alike and are not:

- **"Add another"** repeats the form against the person it started from. A
  second child joins the same parent — not a child of the child.
- **Everything else** moves to the person just created.

Getting that backwards would file people into the wrong family, silently and
plausibly. `nextStepPath` is a pure function precisely so it can be tested
directly, and its five tests exist to pin exactly this.

## Feedback had to travel

Finishing lands on the person's page, where the "was added" banner already
confirms the save. Chaining skips that page — so saving someone and being handed
a blank form again would read as though nothing had happened. Every chained
redirect carries the new person's id, and the add form names them above the
next one: *"ChainA was added."*

The id is re-read through an RLS-scoped query rather than trusted from the URL,
the same treatment the person page gives its own `?added=`.

## Verified

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean. `npm test` — 682.
- 5 unit tests on `nextStepPath`: finishing, repeat-targets-the-original,
  repeat-keeps-its-relation, follow-ups-target-the-new-person, and that every
  step carries the id the confirmation needs.
- 9 browser checks: default label, six options, the label changing with the
  choice, "add another" returning to the same person's form with a
  confirmation, a follow-up moving to the new person with their name in the
  heading, and finishing still landing on the person page.

## A test that lied first

The browser run initially failed four checks. The cause was the test, not the
code: it chained `add/sibling` for a person whose parent union had been deleted
during an earlier experiment, so every save was refused with "Add a parent
first, then add siblings." The server log said so plainly. Switching to a
relation that needs no parent union passed 9/9.

Worth recording because the failure looked exactly like a broken feature.

## Known and accepted

- **Chaining skips the maiden-name prompt.** That prompt lives on the person
  page's banner and only appears for a marriage. Reachable afterwards from the
  person's Names section, which is where it has always also lived.
- **"Add another" after adding a spouse** records a second spouse, which is
  legitimate — a remarriage — but is unlikely to be what a slip of the finger
  intended.
