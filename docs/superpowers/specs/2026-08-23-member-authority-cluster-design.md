# Reopening the member-authority cluster (D14/D22/D23/D24)

**Date:** 2026-08-23
**Branch:** not yet cut
**Resolves:** `docs/DEFERRALS-single-user.md`, `## Decision, 2026-08-17 — the
member-authority cluster is accepted, not open`, and its 2026-08-18 correction
that the recorded trigger is a **second tenant**, not a second user.
**Depends on:** `2026-08-17-p2-open-signup-design.md` (the tenant-creation
machinery this policy attaches to) and `2026-08-17-p1-tenant-in-the-url-design.md`
(tenant identity is already resolved per-request, which is what lets a per-tenant
flag exist at all).

**This document carries no status claims.** Every gate is a re-runnable command.

## 1. What this resolves, and what it does not

D14, D22, D23 and D24 were accepted on 2026-08-17 as one deliberate posture —
any member may invite, invites may be hand-delivered outside the system, every
member sees every pending invite, and an open (addressless) link is a pure
bearer token — because the tenant at the time was one family who already knew
each other. The acceptance was explicit that this stops being reasonable "at
another [scale]," and named the trigger as **a second tenant, or a tenant whose
members are not all trusted equally**, with the instruction that whoever ships
public signup "owns... reopening the cluster as one coupled question."

Reopening it here does **not** mean tightening all four. Three of the four are
reconfirmed unchanged, for every tenant, present and future:

- **D14 (any member may invite)** — unchanged. No cap, no curator approval,
  no per-tenant policy. A stranger's own tenant is theirs to grow however they
  choose; second-guessing that is out of scope.
- **D22 (link delivery is unverified)** — unchanged. `deliver: 'link'` with a
  named address remains available on every tenant. The residual risk is
  unchanged in kind or size by anything in this document.
- **D23 (every member reads every pending invite)** — unchanged. Every member
  of every tenant continues to see the tenant's full pending-invite list. A
  member who can already invite anyone into the tree (D14, unchanged) and can
  already read every existing person's data once inside it is not meaningfully
  more dangerous for also seeing a pending invitee's address — the disclosure
  is small relative to what membership already grants, and narrowing it would
  mean a new authorization dimension (sender-only visibility) on top of the
  simple any-member model this document otherwise leaves alone. This is an
  accepted tradeoff, not an oversight: it keeps the invite model identical
  across legacy and new tenants for every item except D24, rather than
  introducing a second axis of variation.

**D24 (open, addressless bearer-token links) is the only item that changes,**
and only for tenants that do not yet exist.

## 2. Why closing D24 alone is coherent, not a partial fix

`docs/DEFERRALS-single-user.md` warns against exactly this shape of change:
"tightening any one of them without the others produces an inconsistent story
— e.g. verifying the recipient of a link (D22) while any member can still mint
an unverified open one (D24) buys nothing." That warning is about tightening
D22 while leaving D24 open, which would be true — a verified address is
worthless if an unverified bypass sits next to it.

This document does the reverse: it closes D24 while leaving D22 open. That is
not symmetric with the warned-against case, because D24 and D22 differ in
kind, not just degree — though less than an earlier draft of this section
claimed. **Correction:** `acceptInvite` does not verify that whoever opens a
D22 link controls the named address at the moment of acceptance —
`email_verified_at` is set only by the Google and magic-link *login* paths
(`google.ts:183`, `magic.ts:68`), never by invite acceptance itself. So D22
does not "prove control of the address" on accept; it requires only that the
opener knows a specific string the sender chose. The real distinction is
narrower than "verified vs. bearer token": D22's link is bound to a sender's
guess at one particular person, so misdelivery affects whoever the sender
intended and typed correctly for; D24's link is bound to nobody, so
misdelivery (forward, screenshot, wrong number) hands the identity to whoever
receives it, unconstrained by any decision the sender made. Closing the
unconstrained path while leaving the sender's-own-targeting-error path open
still removes a distinct category of harm, but on this narrower and more
accurate basis, not the "proven control" basis the earlier draft asserted.

## 3. Mechanism

Add `tenant.legacy_open_invites boolean not null default false`.

- The migration backfills this column to `true` for the one tenant that
  predates this change (`keefe`), and leaves the column default (`false`) for
  every other row, including every tenant created after this ships — public
  signup's `createTenantWithCurator` needs no change, since the default
  already gives new tenants the closed posture.
- This is **not** a curator-facing setting. There is no UI to toggle it, in
  either direction, on any tenant. It is fixed at creation. Surfacing it as a
  choice would reopen exactly the "per-tenant configurable" scope this
  document's brainstorming explicitly declined, and would turn one flag into a
  support surface (a curator who flips it on without understanding D24, then
  forwards a link).
- `_sendInvite`'s `isOpen` branch (`deliver === 'link' && email === ''`,
  `src/lib/actions/invites.ts`) checks the calling tenant's
  `legacy_open_invites` before minting an addressless invite, and refuses with
  a user-facing `ActionError` when it is `false`. Every other branch of
  `_sendInvite` is untouched.
- `InviteForm.tsx` (`person/[id]/invite/_components/`) hides the "no address"
  option when the tenant is not legacy, rather than showing it and refusing
  on submit — the current on-screen warning copy for open links stays exactly
  as-is for tenants where the option remains available.

No other table, action, or query changes. `acceptOpenInvite`,
`invite_live_open_person_unique`, the 7-day TTL, and the one-live-link-per-
person constraint are all unchanged — they still govern the open-link path on
`keefe` exactly as they do today.

## 4. Testing

- `tests/invite-open.test.ts` gains a case seeding a non-legacy tenant and
  asserting `_sendInvite` refuses an addressless invite for it.
- The existing open-link tests in that file are re-pointed at a seeded
  `legacy_open_invites = true` tenant (standing in for `keefe`) rather than
  relying on there being only one tenant in the fixture, so the suite proves
  the flag — not tenant identity — is what gates the behavior.
- A migration test (or an extension of the existing migration test pattern)
  asserts `keefe` reads `legacy_open_invites = true` post-migration and that a
  freshly inserted tenant reads `false` with no explicit value supplied.
- `InviteForm.tsx` has no component-test harness (per `AGENTS.md`); the option
  being hidden on non-legacy tenants is a manual QA check, added to
  `docs/QA-invites.md`.

## 5. Out of scope

Everything in `docs/superpowers/specs/2026-08-17-admin-panel-design.md` §13
items 1 and 3 (consent/takedown/DSAR, email deliverability) is left as that
document leaves it — neither item is touched by this change. Item 1
specifically was checked, not merely assumed moot, on 2026-08-23: no
unauthenticated or cross-tenant route exposes person/contact/union data
(confirmed by reading every route outside `(authed)` and the one narrow,
intentional exception — `previewInvite` reveals only a tree name and one
named person to a token holder, `src/lib/actions/invites.ts:278`), and
`tests/rls-isolation.test.ts` plus `tests/invite-rls.test.ts` assert two-tenant
isolation with real seeded tenants rather than leaving it assumed. That
finding is what makes a third-party takedown flow a non-issue for now — a
stranger cannot discover they're in a tenant they don't belong to through the
app, so there is no self-serve request to build a path for. It does not cover
the out-of-app case (a member tells someone, or shows them a screenshot),
which is not a software gap and is not addressed here. Item 3 was not
assessed and remains fully open, independent of this spec in either
direction. D14/D22/D23 are reconfirmed, not redesigned. Per-tenant
configurability of any of the four items was considered and declined during
brainstorming, on the grounds in §3 above.

## 6. Closing the loop in DEFERRALS

`docs/DEFERRALS-single-user.md`'s "second tenant" row for D14/D22/D23/D24 is
updated in place, as a dated note alongside this spec rather than deferred
until implementation ships — that file has its own documented history of
staying stale between a decision and the record catching up, which is the
exact failure this section exists to avoid repeating. The note records:
reopened 2026-08-23 (this spec), D24 to change for new tenants via
`tenant.legacy_open_invites` once implemented, D14/D22/D23 reconfirmed
unchanged. A second dated note is added when the migration and code actually
ship, recording that the flag is live — "specced" and "shipped" are different
facts and get separate notes, per the file's own standing rule that a row can
carry more than one trigger and closing one does not retroactively imply the
others were reconsidered.
