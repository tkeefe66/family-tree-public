# QA — invite delivery and link sharing

**Last run:** 2026-08-17, all passing — re-run after rebasing onto `8c2b3ea`
("a link that genuinely needs no email address"), so the numbers below describe
the code with open invites in it, not the commit before them.
**Environment:** local `next dev` against the dev database, headless Chrome via
puppeteer-core. **Not** production — production holds the owner's real tree, and
every check below creates invite rows.

## Why this file exists

There is no component-test harness in this repo — vitest only, no jsdom, no
Testing Library, no Playwright (`AGENTS.md`). `ShareLink`, `NewLinkButton` and
`InviteForm` are client components and therefore have **zero automated
coverage**. Everything here is manual, and two of the four defects it records
were invisible to the 998-test suite because they were layout, not logic.

Read every line below as "was true on the date at the top", not as "is true".

## Running it

The driver is `.superpowers/invite-link-check/` (gitignored, so it exists on one
machine — same caveat as `docs/QA-contacts.md`):

```
npx tsx .superpowers/invite-link-check/qa-pick.ts          # mint a dev session
npx tsx .superpowers/invite-link-check/clear-invite-limit.ts   # see note below
PORT=3005 npm run dev
TOKEN=… PERSON=… BASE=http://localhost:3005 OUT=… node invite-viewport.mjs
```

`puppeteer-core` is deliberately NOT a dependency of this repo — install it in a
scratch directory and run the driver from there, or `npm i --no-save
puppeteer-core` in the worktree. It drives the Chrome already on the machine;
`npx playwright install` would download a browser for a one-off check.

Three traps, each hit for real during the run that produced this file:

- **The 20-per-hour invite cap is per user, and a QA sweep exhausts it.**
  `_sendInvite` calls `assertRateLimit('invite:user:<id>', 20, 3600)`. Once
  spent, the link step AND the reissue dialog both fail, and the failure surfaces
  as a puppeteer selector timeout with nothing on screen explaining it.
  `clear-invite-limit.ts` clears only the `invite:user:*` keys.
- **That cleanup needs the OWNER connection.** `app_rw` has no DELETE grant, and
  the same statement on the app pool fails with a bare "Failed query" that reads
  like a syntax error rather than a permission one.
- **Pick an unclaimed person.** Patrick Sullivan and Ellen Sullivan are linked to
  members in the dev tenant, so any invite naming them is correctly refused with
  "Someone has already joined as that person" — which looks like a broken form.

## Checks — sending and sharing

Widths are exact CSS pixels via `setViewport`, not a resized window.

| # | Check | 390 | 768 | 1280 |
|---|---|---|---|---|
| 1 | "Invite them to the tree" appears in the tree panel for a selected person | ✅ | ✅ | ✅ |
| 2 | Invite form offers both "Email them the invite" and "Just give me the link" | ✅ | ✅ | ✅ |
| 3 | Link mode returns a link and sends no email | ✅ | ✅ | ✅ |
| 4 | The link's token resolves to the invite just created | ✅ | ✅ | ✅ |
| 5 | Copy / Text it / Email it reachable, no clipping | ✅ | ✅ | ✅ |
| 6 | `sms:` and `mailto:` hrefs carry a body containing the accept URL | ✅ | ✅ | ✅ |
| 7 | The one-time warning is on screen with the link, not below the fold | ✅ | ✅ | ✅ |
| 8 | `/invites` row actions reachable without horizontal scrolling | ✅ | ✅ | ✅ |
| 9 | "New link" mints a replacement and the dialog opens | ✅ | ✅ | ✅ |
| 10 | Reissue dialog fits the viewport and is centred | ✅ | ✅ | ✅ |
| 11 | The link field shows the START of the URL, not a bare token | ✅ | ✅ | ✅ |
| 12 | Page itself never scrolls sideways (`documentElement.scrollWidth`) | ✅ | ✅ | ✅ |
| 13 | An OPEN invite's "Sent to" reads "Link — anyone who opens it", not blank | ✅ | ✅ | ✅ |
| 14 | On a tenant with `legacy_open_invites = false`, the email field stays required even for "Just give me the link" — no way to submit blank | ⬜ | ⬜ | ⬜ |

Evidence for 8, 10 and 12 is computed geometry, not eyeballing — the actions
cell's right edge against its scroller's, the dialog's rect against the
viewport, and `scrollWidth` against `innerWidth`. Screenshots alone would have
passed #8 at 390, because the visible part of the table looked fine.

## Checks — accepting

Run with `accept-setup.ts` → `accept-walk.mjs` → `accept-verify.ts`. This is the
half that creates accounts, memberships and sessions, so every row is asserted
against the DATABASE as well as the screen — a page can say "joined" while the
membership is missing, mislinked, or the invite left live.

Each actor gets its own browser context. Reusing one would carry the curator's
session cookie into the accept step and test the wrong thing entirely.

| # | Check | Result |
|---|---|---|
| A1 | Addressed invite, opened with no session: preview names inviter, tree, person and the address it was sent to | ✅ |
| A2 | Accepting lands the new member in the tree, oriented around the person they joined as | ✅ |
| A3 | The account is created under the INVITED address (`invite.email == app_user.email`) | ✅ |
| A4 | `membership.linked_person_id` is the invited person, role MEMBER | ✅ |
| A5 | Re-opening a consumed link is refused: "That invite link is no longer valid" | ✅ |
| B1 | Open invite (`email IS NULL`), signed out: "sign in first — whichever account you use becomes <person>" | ✅ |
| B2 | Same link, signed in as an account with no membership here: "Joining will link this account to <person>" | ✅ |
| B3 | Joining links that existing account, and it carries its own real address | ✅ |
| B4 | The consumed open invite still has `email IS NULL` — no address is invented at accept time | ✅ |

B3/B4 together are the property the open-invite design rests on: **an invite may
carry no address, but an account never does.** The visitor signs in through the
existing doors first, so the address is proven rather than merely typed. If that
ever changes — an accept path that collects an address instead of requiring a
sign-in — this row is what should fail.

## What this run found

1. **`/invites` row actions were unreachable on a phone.** A ~1050px table
   inside a 342px scroller put "New link" and "Cancel" roughly 700px off-screen,
   with no affordance that the box scrolls. That is the recovery path for a lost
   invite link, on the device most likely to be sending one. Fixed by replacing
   the table with one card per invite below the app's existing 900px breakpoint.
2. **The desktop actions column was clipped at 1280.** "Invited by" became
   unconditional (it was curator-only), so the table needs ~1130px against a
   64rem cap. Cap raised to 76rem.
3. **The card layout silently did nothing when first written**, because the
   media query sat at the top of the stylesheet and the later base rules
   (`.table { min-width: max-content }`, `.email { max-width: 20rem }`) won on
   source order — media queries add no specificity. Caught by the geometry
   assertion, not by the screenshot.
4. **The link field opened scrolled to its end**, showing a bare token with no
   sign of what it belonged to, because a `<dialog>` focuses its first focusable
   child and focus selects the value. Now resets `scrollLeft`.

## Known, not fixed

- **The authed nav overflows at 390** — "Account" sits at x≈431 in a 390px
  viewport. Pre-existing, unrelated to invites, and it does not make the page
  scroll (the nav clips). Not touched here because it belongs to every authed
  page, not this feature.
- **No automated test covers the layout checks.** Adding one means adding a
  component-test harness, which `AGENTS.md` records as a deliberate omission.
  The accept checks do have vitest coverage underneath them (`invite-accept`,
  `invite-open`); what this walk adds is the browser half those cannot reach.
- **Production has never been walked in a browser.** Everything above is the dev
  database. Doing it for real would leave invite rows and a membership in the
  owner's tree, so it has not been done.

## What production IS known to be, 2026-08-17

Read-only checks, so these cost nothing to repeat and should be repeated rather
than believed. Scripts: `prod-migration-check.mjs`, `prod-invite-state.mjs`,
both SELECT-only, both reached through the host rewrite in
`docs/runbooks/production-migrations.md`.

| Fact | Value | Why it matters |
|---|---|---|
| `BASE_URL` | `https://family-tree.tomkeefe.ai`, serves 200 | Every invite link is built from it; wrong here means every link is wrong, and no test can catch that |
| Railway service domain | 307s to the above | So a link built from either host lands in the right place |
| Migration `0013_open_invites` | applied — `invite.email` nullable, `invite_live_email_unique` and `invite_live_open_person_unique` both present | Deploying does NOT migrate (`docs/runbooks/production-migrations.md`), so this is a real thing to check, not a formality |
| Mail config | `RESEND_API_KEY` and `EMAIL_FROM` set | Configured, but see below |

**Paths production has never run**, from the invite table's own shape:

- **Addressed invites: zero, ever.** No invite email has left this app in
  production. Resend is configured and unproven, and with no webhook or
  suppression list a bounce is silent. One addressed invite to an inbox you
  control, then cancelled, proves the mail path without adding a member.
- **Accepted invites: zero, ever.** Everything downstream of opening a link —
  account creation, membership, session, the already-joined guards — is
  unexercised in production.
- **The open-invite sign-in round trip has never run over HTTPS.** The pending
  cookie is `httpOnly`, `sameSite: 'lax'`, and `secure` only when
  `NODE_ENV === 'production'`, so the dev walk exercised the non-secure variant
  by definition. `lax` is what lets it survive the top-level return from Google;
  the design is right and untested on the real domain.

`prod-invite-state.mjs` reports counts and booleans only, never an address. The
production invite table holds real relatives' email addresses (D23), and a QA
script has no business printing one.

**One handling note, learned the hard way here.** The runbook says to print the
rewritten connection URL's host and role *alone*. It means it: printing the
whole string puts a production owner password into a terminal transcript, which
is what happened during these checks and cost a password rotation.
