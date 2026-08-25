# QA — takedown (client surfaces)

**Status: partially run, 2026-08-19.** Checks 1 and 1b have been walked; check 1
passed and check 1b **failed and was fixed the same day** (see its row). Every
other row is still unexecuted — do not read any of them as "passing".

**Why written but not run:** Task 10 built the client surfaces for the
takedown feature (`DangerZone`, `TakedownDialog`, the details page's
CURATOR-only banner) on `takedown-branch-1`. There is no component-test
harness in this repo — vitest only, no jsdom, no Testing Library, no
Playwright (`AGENTS.md`). The only automated check that touches any of this
code at all is `npm run build`, which confirms the pages compile and
type-check — it proves nothing about what renders, what a click does, or
what a MEMBER can or cannot reach. Every check below needs a real browser
against a real (dev, never production) database.

**Environment, when this runs:** local `next dev` against the dev database,
headless Chrome via puppeteer-core — same tooling and same traps as
`docs/QA-invites.md` (the 20-per-hour rate limit is unrelated to takedown but
lives in the same test tenant; the owner-vs-app-role connection split applies
to any cleanup query a takedown run needs). Never production: every check
below creates a `takedown` row, soft-deletes a person, and in several cases
deletes a `membership` row outright.

## What this feature is, for whoever runs this later

A CURATOR can now take a person off the tree at that person's own request
(not just "remove as a duplicate/mistake", the pre-existing plain removal).
A takedown additionally suppresses the person's contacts, revokes any linked
account's sessions, blanks their name from the invites list and the members
list, and hides marriage/divorce facts and the empty-looking partner slot on
any union they were part of. It is reversible only by a CURATOR's explicit
Retract — never by the ordinary Undo, which Task 6 refuses server-side for a
revision under a live takedown.

## Checks

| # | Check | Why it cannot be automated | Result |
|---|---|---|---|
| 1 | Signed in as a MEMBER, "Remove this person" opens a dialog with **no** "They asked to be removed" option — only the plain removal copy | Client-side role gate (`DangerZone`'s `role` prop, `TakedownDialog`'s `role === 'CURATOR'` guard) | Not run |
| 1b | Signed in as a MEMBER, the plain-removal dialog's copy does **not** promise them an undo they cannot perform — it should say a **curator** can undo it from Activity, not that "this can be undone from Activity afterward" | Rendered copy, and role-dependent: the same component says the unqualified sentence to a CURATOR, which is true for them | **FAILED 2026-08-19, FIXED same day.** The sentence was unconditional. Undo became curator-only on 2026-08-18 (D2), and a MEMBER is blocked twice — `activity/page.tsx:57` `notFound()`s them off the page and `_undoRevision` (`undo.ts:664`) refuses them. `DangerZone.tsx:12-13` already carried the correct statement **as a code comment**; Task 10 corrected the comment and left the rendered copy stale, which is why every review passed it. Now role-aware in `TakedownDialog.tsx`. Re-run this check. |
| 2 | Signed in as a CURATOR, the same dialog offers both reasons, defaulting to "A duplicate, or a mistake" | Client component state | Not run |
| 3 | Choosing "They asked to be removed" reveals a date field, a verification-method select (all five enum values, labelled, none blank-selected by default), and an optional reference field | Client component rendering | Not run |
| 4 | Submitting with no date, or no verification method chosen, is refused client-side before any request goes out | Client-side validation (`TakedownDialog.handleTakedownSubmit`) | Not run |
| 5 | A `verificationRef` over 100 characters is refused before submit, with a message naming the 100-character limit — not merely truncated silently | Client-side validation mirroring the DB's `verification_ref` length constraint; the `maxLength={100}` attribute should also stop the 101st keystroke | Not run |
| 6 | The reference field's own label/hint reads as "a reference to where the request is recorded — a ticket number, a message id, a date. Not a description," not as a free-text explanation field | Rendered copy — the whole point of the field is that a curator should not be tempted to write down *how* they know, only *where that's recorded* | Not run |
| 7 | Nowhere in the dialog, the banner, or the retract control does the copy say "erased" or "deleted forever" | Rendered copy | Not run |
| 8 | Submitting a valid takedown from the **details page** lands back on the details page (same URL, no dead-end), showing the takedown banner and, when the cascade produced one, the result's `note` (e.g. "Your record is off the tree. You still have curator access." for a curator taking down their own linked person) | Server action result → client `router.push` with the note as a query param → server component read; nothing here has an automated equivalent | Not run |
| 9 | Submitting a valid takedown from the **person (tree/focus) page** — i.e. taking down the very person that page is about — lands on that person's **details** page afterward rather than on a broken or 404'd focus page | Same mechanism as #8, but from the mount site whose own data (`getFocusBundle`) is liveness-filtered and would 404 in place if the dialog just revalidated and stayed put; this is the reason `TakedownDialog` navigates explicitly instead of relying on the page it was opened from | Not run |
| 10 | Visiting a taken-down person's details URL as a MEMBER 404s — no name, no indication a record exists at that id at all | Route-level gate (`details/page.tsx`'s `if (takenDown) { if (membership.role !== 'CURATOR') notFound() }`) | Not run |
| 11 | Visiting the same URL as a CURATOR shows **only**: a generic page title ("Removed at their request" — no name), the suppression banner, and the Retract control. No facts, no tabs (Info/Personality/Stories/Contacts), no Danger Zone | Rendering — this is the widest leak the branch found (the page previously had no gate at all) | Not run |
| 12 | Retract restores the person: the details page returns to the full render (name, tabs, facts), and any contacts the cascade suppressed reappear on the Contacts tab | End-to-end through the UI — retraction un-suppresses contacts and clears `deleted_at`/`deleted_by`, none of which is visible from a vitest assertion | Not run |
| 13 | Retract does **not** restore a deleted membership row — a member whose account was removed by the cascade stays removed after retraction (matches Task 7: retraction never restores membership) | End-to-end, requires checking `/t/<slug>/members` before and after | Not run |
| 14 | A union page for a union the taken-down person was part of: the header/partner card for that person is gone, but the union itself and any surviving partner/children remain; the marriage/divorce fields are blank rather than prefilled | Rendering; `getUnionEditBundle`'s takedown gate is unit-tested, but the union edit **page**'s prop wiring (Task 8b, R3: passing the filtered card id rather than the raw `union.partnerAId`/`partnerBId` into the form's hidden inputs) has no automated coverage at all — this is the one gap Task 8b's own report flags explicitly | Not run |
| 15 | The `/t/[slug]/invites` list's "As" column is blank (not the person's name) for any invite tied to the taken-down person, and the email address is blank too | Rendering; the query (`invites/repo.ts listWhere`) is unit-tested, the page is not | Not run |
| 16 | `/t/[slug]/members`: a member whose linked person is under a live takedown shows as **"Unnamed member"** in the Name column, with role, joined date, and the row's own action buttons all otherwise intact and functional — the row is not hidden, only the name is masked (Task 8c) | Rendering; `tenantMembers`'s masking is unit-tested (`tests/current.test.ts`), the members page's own render of that value is not | Not run |
| 17 | Submitting the takedown dialog itself at 390px width: both reason options, all three takedown fields, and the action buttons stay reachable without horizontal scroll, and the panel doesn't clip the viewport top/bottom | No viewport testing exists in this repo | Not run |

## Known limitations, not yet fixed

- **The `note` query param has no expiry and is never scrubbed.** `details/page.tsx`
  reads `note` straight from `searchParams` and renders it in the takedown banner
  with no check on who put it there or when (`page.tsx:47,51,129`) — it exists only
  to carry the cascade's result string (e.g. "Your record is off the tree. You still
  have curator access.") from `TakedownDialog`'s `router.push` to the next render.
  Because it lives in the URL rather than component or server state, it survives a
  reload, a bookmark, or a share. A second curator who reloads or is sent a link that
  still carries `?note=...` from someone else's takedown would read that note as if
  it described their own action. The note carries no personal data — it never names
  the removed person or the curator who ran the cascade — and the scenario needs two
  curator accounts plus the URL being reloaded or shared, so it is narrow, but a
  walker running this document should know to look: after check 8 or 9, reload the
  details URL as a *different* curator (or without the query param stripped) and
  confirm the note is not shown to someone it was never meant for.

## Notes for whoever runs this

- Checks 1–7 and 17 are pure `TakedownDialog` behavior and can be driven from
  either mount site (`person/[id]/page.tsx` or the details page) — pick
  whichever is more convenient to reach in the seeded dev tenant.
- Checks 8 and 9 are the ones worth doing carefully and in this order: #8
  first (the easy case), then #9 (the case Task 10's design had to route
  around explicitly — see the comment in `TakedownDialog.tsx`'s success
  handler). If #9 regresses to a 404 or a stale focus page, the client-side
  `router.push` after a successful `submitTakedown` is the first place to
  look.
- Check 5's 100-character DB limit is `verification_ref`'s column
  constraint in `schema.ts` (the `takedown` table's comment explains why it
  is a length-checked pointer rather than free text) — the client-side
  `maxLength` and the manual length check in `TakedownDialog.tsx` are meant
  to mirror it, not to be its enforcement; a request that somehow skips the
  client (a hand-crafted POST) is still refused by the database, but that
  refusal is out of scope for this document.
- Check 16's placeholder string ("Unnamed member") should be re-confirmed
  against `src/lib/auth/current.ts` before relying on this document's exact
  wording — it is quoted here for convenience, not as the source of truth.
- None of this has been run against production, and it never should be with
  real relatives' data — every check here soft-deletes a real-looking person
  and, in several cases, deletes a real-looking membership row.
