# Manual QA — contacts

The contacts feature shipped 2026-08-13 (`b6e8264`). **This repo has no
component-test harness** — vitest only, no jsdom, no Testing Library, no
Playwright — so `RevealButton` and `ContactForm` have no automated tests and
cannot get any under the current tooling. This walk is the only verification
they will ever receive. `docs/GATE-contacts.md` records the same gap.

## Run log

**2026-08-14 — all 32 checks passed.** First full run. Against the local dev database at
`dc30002` (plus the merged Google fix), driven headlessly rather than by hand:
Tiers C and F through the real action internals, Tiers A/B/D/E through
puppeteer-core against installed Chrome.

- Tier A 8/8 · Tier B 6/6 · Tier C 6/6 · Tier D 5/5 · Tier E 3/3 · Tier F 4/4
- Drivers, kept: `.superpowers/contacts-check/walk.js` (Task 8's, covering what
  existed then) and `walk-post-task8.js` (everything that changed after it —
  phone, address, blank, editable visibility, the Remove copy, the Undo gate).
  Both are gitignored; they exist on the machine that ran them.

**Three assertions in the harness were wrong before the app ever was**, all
producing false results, all worth knowing before writing more checks here:

1. `contact_access` and `contact_method` carry RLS. A count taken on the app
   pool **outside `withTenant` returns 0 always** — F1 first "passed" by
   comparing 0 to 0, in the check whose entire purpose is proving the audit log
   is not polluted. Read inside `withTenant`, or as the superuser.
2. A restore-after-suppress ran `db.update` outside `withTenant` too, so RLS
   updated zero rows and a `SELF` contact stayed suppressed into the next run —
   which then failed three unrelated checks with "no longer exists".
3. Rows must be found from their **label span outward**, never by scanning
   `div`s for text: every ancestor up to `<body>` matches, so a "row" comes back
   holding the whole panel. And a closed `<details>` keeps its body in the DOM,
   so every row's text contains `Curators only` — that string is a `<select>`
   option, not a pill. The pill is a leaf `<span>`; distinguish them
   structurally.

Re-running: `npm run dev`, then mint tokens with
`.superpowers/contacts-check/mint-tokens.ts`, then run each driver's phases.
`walk.js` phases: `add refusal reveal self-visibility remove mobile tabcount
mutation-broken mutation-fixed`. `walk-post-task8.js` phases: `phone address
blank edit-visibility remove-copy undo-gate all`.

---

Tiers are ordered by what evidence already exists, not by how the UI is laid
out. Tier A has never been observed by anyone; Tier D was walked once, before
four waves of changes landed on top of it. **If you stop early, stop late in the
alphabet.**

Walk it locally. Production runs the same code but holds one person and almost
no data; the read-only production section at the end is deliberate.

---

## Setup

The dev database already holds a tenant with all three viewer roles and a person
carrying **12 live contacts across six types** — plus 10 previously removed
ones, which is why the tab shows 12 and a raw `contact_method` count shows 22.
Nothing to seed. Three accounts were
given a shared password on 2026-08-13 so the walk uses the real sign-in form —
the session cookie is `httpOnly`, so hand-editing it means DevTools, and
switching roles twenty times that way is how a walk gets abandoned halfway.

```
npm run dev     # localhost:3000

# sign in at /login — same password for all three
qa-contacts-2026

pending@example.test                       OWNER      of the subject person
smoke-curator-1786126845346@example.test   CURATOR    linked elsewhere
revoked-1786127535959@example.test         UNRELATED  linked to nobody

# subject: 12 live contacts across ADDRESS, EMAIL, FACEBOOK,
# INSTAGRAM, LINKEDIN and PHONE_MOBILE (10 more are suppressed)
/person/c5cdea3d-795b-4f1f-a578-065422dda66e/details?tab=contacts
```

Those accounts and that password exist only in the local dev database.

**Sanity check before anything else.** That one URL must show a different number
of contact rows to each viewer: **12** to the owner, **10** to the curator, **9**
to the unrelated member. The curator loses the two `Only this person` rows; the
unrelated member loses those and the `Curators only` row too. If all three agree,
the SQL visibility filter is not running and nothing in Tier C can mean anything.
Count rows on screen, not `•••` runs — the mask renders twice per row in the
markup.

**What is on that person**, so you can find the row a check wants: 9 ×
`Everyone in the family` (3 email, 3 address, 2 Instagram, 1 LinkedIn) · 1 ×
`Curators only` (an **Address** — B1's row) · 2 × `Only this person` (both
**Mobile** — Tier C's rows).

**Where the controls are.** `Edit` is a small link *below* each row's value, not
beside it; it expands the form inline. `+ Add a contact detail` sits below the
list. Both render only for a viewer who may write — the owner or a curator.

---

## Tier A · Never observed

Phone and address reached the UI *after* the browser walk had already run.
Nobody has added either through the form.

| # | Do | Expect |
|---|---|---|
| A1 | As the owner, add a **Mobile**: `+353 87 123 4567` | Saves. Row reads `Mobile`, value masked as `•••` |
| A2 | Add a **Mobile** with no country code: `087 123 4567` | **Saves, stored as typed.** Since 2026-08-13 nothing is refused; unrecognised numbers are kept verbatim |
| A3 | Add a **Home phone** with an extension: `+1 212 555 0142 x123` | Saves with the extension intact |
| A4 | Add an **Address**: `47 Harbour Road, Bantry` | Saves, masked as a bare `•••` |
| A5 | Add a second, different **Address** | Both rows read `Address · •••` and are visually identical. Known cost — judge whether it is livable |
| A6 | Press **Show address** on one | Plaintext appears, button becomes `Hide`, **and the URL does not change** |
| A7 | Open the type picker | All seven: `Email · Mobile · Home phone · Address · LinkedIn · Facebook · Instagram` |
| A8 | Submit a blank value (a single space) | Refused — a blank is not a contact |

---

## Tier B · Changed after the last walk

Editable visibility, the rewritten Remove dialog and the Undo gate all landed
after the only browser walk this feature has had.

| # | Do | Expect |
|---|---|---|
| B1 | Open **Edit** on the `Curators only` Address | A `Who can see this` select, already showing `Curators only` — not `Everyone in the family`. Opening on the wrong value would silently widen the row on the next save |
| B2 | Narrow a contact to `Curators only`, leaving the value blank | Saves; pill appears; revealing shows the value unchanged |
| B3 | Open Edit, submit with nothing changed | `Nothing to save — enter a new value, or change who can see this.` Must not report success |
| B4 | Press **Remove** and read the dialog | "The record is kept and hidden, not deleted — but it **cannot** be restored from Activity." The old copy promised a restore that does not exist for contacts |
| B5 | Cancel the dialog | Row still present, nothing submitted |
| B6 | Remove one for real, open `/app/activity` | The entry appears with a **disabled button reading `Gone`**, not `Undo` — `UndoButton` renders that label when `unavailable`. Undo refuses every contact revision (`isUndoOffered` excludes `contact_method` *and* anything `redacted`), so a live button would always fail. Measured 2026-08-14: 9 contact revisions → 9 disabled `Gone`; the single enabled `Undo` belongs to a `person_name` revision that genuinely can be undone |

---

## Tier C · Security asymmetries

Each is pinned by a test and none has been seen in a browser. These are the
claims the feature rests on.

| # | Do | Expect |
|---|---|---|
| C1 | Set a contact to `Only this person` as the owner; reload as the **curator** | Row absent; tab count lower than the owner sees |
| C2 | As the curator, attempt to reveal it (you need its id — no control renders) | `You do not have access to that contact detail.` A curator does not read a private contact |
| C3 | As the curator, attempt to change its visibility to `Everyone in the family` | Same refusal. Widening a row you cannot read, then reading it, would defeat the point of private contacts |
| C4 | As the curator, **suppress** that same private contact | **Succeeds.** Removing is destructive and tells them nothing; widening would hand them the value. If this refuses, C3's fix over-reached |
| C5 | As the **owner**, change your own private contact to `Everyone in the family` and back | Both directions succeed |
| C6 | As the **unrelated member**, add a contact on someone else | `Only a curator can change contact details for someone else.` |

---

## Tier D · Re-confirm after four waves

These passed a walk on 2026-08-12. The mask function, the actions layer and the
form have all been rewritten since.

| # | Do | Expect |
|---|---|---|
| D1 | Add an **Email**: `ada.lovelace@example.com` | Masked `a•••@example.com` |
| D2 | Add an **Instagram** as `@adalovelace` | Masked `instagram.com/ad•••`; revealing shows the canonical `https://www.instagram.com/adalovelace` |
| D3 | Select **Instagram**, paste `https://www.linkedin.com/in/ada` | Refusal naming both platforms. Then, **without touching the dropdown**, correct the value to `@ada` and resubmit |
| D4 | Check what D3's second submit saved | Saved as **Instagram**. If it saved as Email, the React 19 form-reset repair has regressed — the exact bug `useAfterActionSettles` exists to prevent |
| D5 | Reveal, press **Hide**, reveal again | Works both times, and writes **two** access rows — Hide drops the value rather than caching it |

---

## Tier E · 390px

Chrome will not resize a window below roughly 500px. Use device emulation or
`scripts/qa-viewport.js`; a resized window is not a 390px test.

| # | Do | Expect |
|---|---|---|
| E1 | Load the tab at 390px | The four-tab row scrolls horizontally; the page body does not scroll sideways |
| E2 | Add an address using **taps**, including both dropdowns | Both selects open and commit on touch |
| E3 | Tap **Show address**, then **Remove** and cancel | Reveal works by touch; the confirm appears; cancelling leaves the row |

---

## Tier F · Audit log integrity

The log is why the masking exists. If rendering wrote rows it would be useless
within a day.

```
psql "$DATABASE_URL" -c "
  SELECT contact_id, viewer_id, revealed_at
    FROM contact_access ORDER BY revealed_at DESC LIMIT 10"
```

| # | Do | Expect |
|---|---|---|
| F1 | Note the count. Reload the tab several times without revealing. Re-count | **Unchanged.** Rendering masked rows decrypts values but must never log an access |
| F2 | Reveal one contact once. Re-count | Exactly one new row, carrying the revealing user's id |
| F3 | Attempt a refused reveal (C2). Re-count | No new row |
| F4 | As the database owner, try `UPDATE contact_access SET viewer_id = NULL;` and `DELETE FROM contact_access;` | Both fail: `contact_access table is append-only` |

---

## Production · read-only

Do not create test contacts here. The tenant holds one real person and every row
added is real data.

| # | Do | Expect |
|---|---|---|
| P1 | `railway deployment list --service web --json` | Deployed commit matches `origin/main`, status `SUCCESS` |
| P2 | Load a person's Contacts tab as a real signed-in user | Tab renders fourth with a count; empty state reads `No contact details yet. The first one added will show up here.` |
| P3 | Re-run the append-only grant check against production | `revision` and `contact_access` both at `[INSERT, SELECT]`. Verified once at deploy; repeat after any restore |

---

## Open regardless of what this walk finds

- **Address visibility default** is `Everyone in the family`. Confirmed as
  intended 2026-08-13, but revisit if the tree gains members.
- **Addresses are not normalized.** `12 Elm St` and `12 Elm Street` are two
  rows. Nothing breaks today — nothing reads `value_hash` — but a hash cannot be
  recomputed without decrypting the row, so any dedupe added later is
  permanently wrong for everything stored before a fix.
- **`contact_access` is written and never read.** No query, no page, no export.
  The reveal log is the primary privacy control once a second person exists, and
  nobody has specified who reads it or when (`DEFERRALS-single-user.md` D7).
