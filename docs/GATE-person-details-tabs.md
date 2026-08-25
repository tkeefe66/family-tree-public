# Gate report — person details tabs (2026-08-11)

Plan: `docs/superpowers/plans/2026-08-11-person-details-tabs.md`, against
`docs/superpowers/specs/2026-08-11-person-details-tabs-design.md`.

Verified on branch **`person-details-tabs`** at commit **`cccdc3d`**
("fix: a saved Marriage no longer disappears, and Info stops being two open
forms") — the final whole-branch review's fix wave, sitting on top of the nine
feature commits from `bd80719` through `ab7977c`.

Verified against the **local test database** (`familytree_test`, bootstrapped
and migrated by `npm test`) and the **local dev database** (`localhost:5433/
familytree`) for the browser check. **Not verified against production in any
way.** Nothing in this document is a claim about production, before or after
this branch reaches it.

**Verdict: automated checks pass; the Info tab was re-walked headlessly after
the fix wave; the Personality and Stories tabs were NOT re-walked and are
listed below as an open gap.**

---

## What shipped

`/person/<id>/details` was one long scroll — Names, Facts, History, danger
zone — and is now three tabs behind a `?tab=` query parameter, so each panel
fetches only its own data and every tab is linkable.

- **Info** — labelled rows over the person's existing events and names.
  Born / Died / Lived / Worked / School always show, marked "Not recorded yet
  — add it" when empty; every other category appears only once it has a
  record. Clicking a row's value opens its edit form in place; there is no
  permanent per-row "Edit" control, which is what made the old page read as
  administrative. Competing assertions still both survive, the preferred one
  in the row and the rest as "Also recorded" lines.
- **Personality** and **Stories** — prompted, attributed memories over the
  `story` table, which had existed since phase 1 and which nothing had ever
  written to. Four prompts (`What were they like?`, `What did they do for
  fun?`, `Things they always said`, `A story about them`), each asking its
  question even when nobody has answered it. Editing is author-or-curator.
- **Migration `0010`**, purely additive: one enum (`story_prompt`) and five
  columns — `event.is_uncertain`, `story.prompt`, `story.is_uncertain`,
  `story.deleted_at`, `story.deleted_by`.
- **The History section is gone** (`03dc3ad`). `/app/activity` is now the only
  revision renderer and the only undo surface in the app. It is curator-only,
  which turned out to matter — see defect 4.

Marriage and Naturalization left the add-fact picker; Divorce had already
left. In all three cases the input goes and the data stays.

---

## Automated checks

| Check | Command | Result |
|---|---|---|
| Full suite | `npm test` | **73 files, 743 tests, 0 failing** |
| Typecheck | `npx tsc --noEmit` | clean, exit 0 |
| Lint | `npx eslint .` | **0 errors**, 1 warning (`tests/rls-isolation.test.ts:4:30`, `'tenant' is defined but never used` — pre-existing, expected, not a failure) |

```
 Test Files  73 passed (73)
      Tests  743 passed (743)
   Duration  48.92s (transform 479ms, setup 0ms, import 11.12s, tests 33.53s, environment 3ms)
```

743 is up from 708 on `main`. Nothing was removed. One assertion was
*replaced* rather than added to — see defect 1, which explains why the old one
had stopped meaning anything and what the new one pins instead.

---

## Defects found during the work

Four are worth recording. Two shipped and were fixed on the branch; one was a
near-miss caught in review before it shipped; one is the class of thing a
green suite is structurally blind to.

### 1. Marriage was a black hole (found by the final whole-branch review)

`buildInfoRows` groups event types into `VITALS` and `LIFE`. Neither list
named `MARRIAGE` or `DIVORCE` — the Info tab's "Married" row is the *derived*
marital status, not an event — but `ADD_FACT_TYPE_ORDER` filtered out only
`DIVORCE` and `NATURALIZATION`, and `_addEvent` applies no type guard on its
`subjectType === 'PERSON'` branch.

So: a user picks Marriage, fills in a date and a place, saves. The action
succeeds. The form clears itself, which is the success signature. And nothing
appears anywhere on the page, ever — the row is in the database, invisible,
and un-editable through the UI, because the only edit form is the one attached
to a row. Separately, any person-subject `MARRIAGE` or `DIVORCE` already on
record **stopped rendering** the moment this branch replaced `FactsList`
(which mapped `EVENT_TYPE_ORDER`, containing both) with `buildInfoRows`.

**Why nothing caught it.** The guard existed and had gone vacuous.
`tests/add-fact-options.test.ts` asserted that `EVENT_TYPE_ORDER` covered
every key in `EVENT_TYPE_LABEL`, under the heading "no fact type can go
unrendered" — a true statement about a list that, after `03dc3ad`, nothing
rendered from any more. It passed on every commit of this branch while the
guarantee it named was being broken. Two hand-written lists agreeing with each
other is not coverage.

**Fixed in `cccdc3d`.** Marriage leaves the picker; `buildInfoRows` grows a
catch-all so any type on record that neither list names still gets a row; the
vacuous assertion is replaced with two that pin the real display path, and the
new exhaustiveness test is behavioural — it seeds one event of every
`event_type` against a live database and requires a row back for each.

### 2. The edit form wiped saved descriptions (shipped, fixed in `ab7977c`)

The plan's `InfoRow` sketch had a single `detail` field that fell back to the
event's description, and `value` that did the same. `InfoPanel` had no other
source for the description, so `EditFactForm`'s Details textarea defaulted to
`""` — and saving a row *unchanged* wrote that empty string over whatever was
there. For an event with no date, the same fallback put prose into `date_text`
and created a Place row out of a description.

`InfoRow` now carries `value`, `place` and `description` as three separate
fields, each seeding exactly one input, and `tests/info-rows.test.ts` pins
that they never bleed into each other. The plan's sketch has been corrected
in place, with an Amendments section at its top saying it was corrected under
fire — the original text instructed this defect.

### 3. Near-miss: name and marital-status editing lost their only mount point

Task 6 unmounted `NamesList` and `FactsList`. `AddNameForm` and
`MakePreferredButton` had no other caller — so `submitAddName` and
`submitMakePreferred` would have become server actions reachable from nowhere,
with no compile error and no failing test to say so. Caught in review before
it shipped (`f129c76`, "docs: Info must re-mount name and marital-status
editing") and mounted into `InfoPanel`.

The general shape is worth keeping in mind on this codebase: deleting a
renderer silently orphans every action only that renderer reached, and neither
`tsc` nor the suite has an opinion about it.

### 4. Removing a memory had no confirm, and a member cannot undo it

`MemoryForm`'s remove button sits inside the Edit disclosure directly under
"Save changes" — an easy stray tap. It was left without the `window.confirm`
speed bump `DangerZone` uses, on the reasoning that the removal is a soft
delete and therefore undoable.

That reasoning was wrong, and it was wrong *because of this branch*: deleting
the History section made `/app/activity` the only undo surface, and
`/app/activity` is curator-only. A member who mis-tapped had no route back to
their own memory. Fixed in `cccdc3d`; the confirm now names who can restore it.

### 5. Also fixed in the same wave, less interesting individually

- `event.is_uncertain` was missing from undo's column whitelist, so ticking
  "Not certain about this" on any fact produced an Activity row whose Undo
  hard-errored. Exactly the failure `tests/undo.test.ts` already memorializes
  for `marital_status_override`, one branch later. A test now asserts every
  whitelisted column also has a human label, so the next new column is caught
  rather than silently degraded to snake_case.
- `.groupHeading:first-of-type` matched every group heading, not the first, so
  all three lost their top margin.
- `.row:last-of-type` matched by element type, so the Names group kept a
  trailing rule its neighbours dropped.
- `listPersonHistory` ran an unbounded revision scan plus an `app_user` join on
  every load and threw the result away for every live person.
- A removed person's fact rows rendered a disclosure that opened onto nothing.

---

## Browser check — Info tab only, headless, after the fix wave

Run against `npm run dev` on `localhost:3000` backed by the local dev database,
driven by `puppeteer-core` against installed Chrome (the same method
`scripts/qa-viewport.js` documents). Person: Patrick Sullivan, the same person
the pre-fix evidence screenshot was taken of, so the two are comparable.

| Check | Result |
|---|---|
| Info tab height at 1280px | **2466px → 1439px.** Same person, same data |
| Add forms mounted open | **0.** `document.querySelectorAll('details[open]').length === 0` on load |
| Disclosure summaries present | `+ Add a name`, `+ Add information` |
| Empty-row invitations are links | 3 × `Not recorded yet — add it -> #add-information` |
| Clicking an invitation opens the add disclosure | **yes** — `#add-information`'s closest `<details>` reports `open === true` after the click |
| Group headings spaced | Vitals and Life both carry their top margin |
| Last row of each group loses its rule | Names, Vitals and Life all correct |

The anchor mechanism is fragment navigation into an element *inside* the
`<details>`, which is what makes a browser auto-expand it. Verified in Chrome
only. Where a browser does not auto-expand, the link still lands the reader on
the "+ Add information" summary, one click from the same place — so the
degradation is graceful, but it is a degradation and it has not been tested.

---

## NOT VERIFIED

Stated plainly so a green suite is not mistaken for coverage.

- **Personality and Stories were never walked in a browser after the fix
  wave.** The only change touching them is `MemoryForm`'s confirm dialog,
  which is client-side and which no test in this repo can reach — there is
  still no component-test harness here (`docs/GATE-person-profile.md` and
  `docs/GATE-union-editing.md` both record the same gap, and it remains open).
  Whether the confirm actually appears, and whether cancelling it really
  prevents the submit, is unverified. The same `onSubmit`/`preventDefault`
  shape is in use in `DangerZone` and was walked there.
- **Mobile.** Nothing was checked at 390px on this branch after the fix wave —
  not the tab row's scrolling, not the disclosure summaries, not the
  labelled-row layout below the 900px breakpoint.
- **The removed-person path.** `isRemoved` now changes what `InfoPanel`
  renders in four places (both add disclosures hidden, fact rows plain instead
  of disclosures, marital row plain, empty rows stating the gap rather than
  inviting). None of it was loaded in a browser.
- **`npm run build`** was not run as part of this gate. `tsc` and the suite
  pass, but a value export crossing the `'use client'` boundary is invisible to
  both — the failure mode `docs/HANDOFF-phase-1b-gate.md` describes.
- **The catch-all row's appearance.** The exhaustiveness test proves a
  person-subject `MARRIAGE` now produces a row. Nobody has looked at one. It
  will render in the Life group labelled "Married", directly below the derived
  marital-status row, which also renders labelled "Married". That is honest
  but duplicative-looking, and it is legacy-data-only, so it was left alone
  rather than given a distinct label on speculation.

---

## State left behind

Local test DB was bootstrapped and migrated by the test run itself, as on every
`npm test`. Local dev DB: the browser check only read, and one throwaway
session token was minted for it via `scripts/qa-session.ts`. The dev server was
stopped afterwards. A temporary listing script was written to `scripts/` and
deleted in the same command. No production system was touched.
