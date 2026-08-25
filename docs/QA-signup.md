# QA — open signup and tenant creation

**Last run:** 2026-08-18, PARTIAL — run against commit `21fb04c`. Only check 12
was actually walked in a browser; every other check is marked
`⬜ route not built (Task 9 held)` below. Verify the deployed commit before
reading any row of this as true of production, and re-read the "Why every
other check is unmarked" section before trusting a `⬜` you didn't expect.

**Environment:** for check 12 — production build (`npm run build` + `npm
start` on port 3100) against the dev database, session minted directly into
the `session` table by a localhost-guarded script per
`docs/QA-tenant-urls.md`'s recipe, `puppeteer-core` driving the already-
installed Chrome at exact CSS widths. Tenant `sullivan-adf90ac7` (1 curator, 2
members). Session revoked afterwards. For every other check: not applicable —
there is no environment to run them against yet.

## Why this file exists

There is no component-test harness in this repo — vitest only, node env, no
jsdom, no Testing Library, no Playwright (`AGENTS.md`). The plan that
specced this feature (`.superpowers/sdd/2026-08-17-p2-open-signup/`) called
for `SignupForm` and `NewTreeForm` as client components with a manual sweep
here, mirroring `docs/QA-invites.md`'s house format.

**That front door was deliberately not built on this branch.** The owner held
`/signup` and `/app/new` out, pending three unowned prerequisites:
consent/takedown/DSAR as a product, the member-authority cluster
(D14/D22/D23/D24 in `docs/DEFERRALS-single-user.md`) whose stated revisit
trigger this work would pull, and email deliverability (one global sandbox
sender, no bounce or complaint webhook — one tenant's bad invites would
poison delivery for every other tenant). See
`docs/DEFERRALS-single-user.md`'s "Decision, 2026-08-17" section for the
full record.

Everything else in the plan shipped: verification-as-a-stored-fact, the
`createTenantWithCurator` extraction, slug derivation, the consent record,
quotas, the `/members` role wording. `createTenantAction` exists in
`src/lib/actions/tenants.ts`, is fully unit-tested, and is called by nothing
— an exported Server Action with no client-component caller registers no
action id, so it is not reachable over the wire. Confirmed by
`grep -rln createTenantAction src/`, which returns only the file that
defines it.

**This file's value is that it is the ready-to-run sweep for the day the
front door opens** — not a record of a walkthrough that happened. Read every
`⬜ route not built` as "cannot be true yet," not as "not yet gotten to."

## Running it

Not runnable end-to-end today; there is no `/signup` or `/app/new` route to
drive. When Task 9 (or its equivalent) ships:

```
npx tsx .superpowers/<signup-check-dir>/qa-pick.ts     # mint a dev session, if needed
PORT=3005 npm run dev
# drive /signup, /app, /app/new with puppeteer-core at 390 / 768 / 1280,
# same pattern as docs/QA-invites.md's invite-viewport.mjs
```

For the single check that WAS run (12), the method was a production build
plus a session minted directly into the `session` table — see
`docs/QA-tenant-urls.md` for the localhost-guarded script. `puppeteer-core`
is deliberately not a repo dependency; install it in a scratch directory or
`npm i --no-save puppeteer-core` in the worktree.

## Traps

Carried forward from the plan even though most checks below are unrun, so
whoever runs this sweep for real does not lose an hour to them:

- **Nothing here can be undone.** There is no DELETE grant on `app_user` or
  `tenant`, and no self-serve deletion. A QA sweep leaves rows behind
  permanently. Use the OWNER connection and `MIGRATIONS_DATABASE_URL` to
  clean up, or use throwaway names you can live with.
- **The per-IP quota is 5 trees a day and a sweep exhausts it.** Clear it
  with `DELETE FROM rate_limit_hit WHERE key LIKE 'tenant:create:ip:%'` on the
  OWNER connection.
- **The magic-link limiter is 5 per address per hour.** Same cleanup, keys
  `magic:email:%`.
- **Cleanup needs the OWNER connection.** `app_rw` has no DELETE grant, and
  the same statement on the app pool fails with a bare "Failed query" that
  reads like a syntax error rather than a permission one — this has cost
  time before (`docs/QA-invites.md`'s equivalent trap).

## Checks — signup

| # | Check | 390 | 768 | 1280 |
|---|---|---|---|---|
| 1 | `/signup` renders, and `/login` links to it | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 2 | Submitting a NEW address shows "check your email" and sends a link | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 3 | Submitting an EXISTING address shows the identical screen — no hint that the account exists | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 4 | Following the link signs in and lands on `/app` | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 5 | A `consent` row exists for both documents after that first sign-in | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 6 | The terms sentence is legible and not clipped | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |

## Checks — creating a tree

| # | Check | 390 | 768 | 1280 |
|---|---|---|---|---|
| 7 | `/app` with no memberships offers "Start a family tree" | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 8 | `/app` with two or more memberships offers it below the chooser | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 9 | With exactly ONE membership, `/app` redirects to that tree — the link is reachable only by typing `/app/new`. **Known gap, recorded rather than fixed** (plan Task 9 Step 8) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 10 | An unverified account sees the "Confirm your email first" block, not the form | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 11 | Naming a tree lands the creator inside it at the derived slug | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) | ⬜ route not built (Task 9 held) |
| 12 | The members table shows "Curator" with its one-line explanation, unclipped | ✅ PASS | ✅ PASS | ✅ PASS |

**Check 12 detail — actually run, 2026-08-18.** Tenant `sullivan-adf90ac7` (1
curator, 2 members) so both role labels render. 3 rows, roles `Curator` /
`Member` / `Member`; the blurb renders `display:block` at 13px in
`rgb(107, 96, 85)` against the role name's `rgb(42, 36, 32)` — visibly
distinct — and is **not clipped** at any width (`scrollWidth === clientWidth`
held at all three). Role cell width: 98px at 390, 155px at 768 and 1280.

**Honest finding, not caused by this change:** at 390px the page overflows
horizontally — `document.scrollWidth` was 533 against a 390 viewport.
Mutation-tested in the live DOM rather than reasoned about: hiding every
`roleBlurb` element left `scrollWidth` at 533 unchanged (zero contribution
from the new copy); hiding the row-action cell dropped it to exactly 390.
The row-action column is the sole driver — column widths at 390 were Name
160, Role 98, Joined 115, actions 152. This matches `docs/QA-invites.md`'s
existing note that row-action layout at narrow widths has bitten this repo
before ("The authed nav overflows at 390"). **Pre-existing defect, unrelated
to P2, observed and not fixed here.**

Also true and worth recording: in a 98px column the curator blurb wraps to
about ten lines, making that row visibly tall at 390px. Legible and correct,
but that is the narrow-width cost of putting the explanation inside the cell
rather than, say, a tooltip.

## Checks — the two-memberships case P1 exists for

Spec §9 calls for this explicitly: it is the state the whole `/t/<slug>`
move was built to make representable, and until the front door ships no user
has ever been in it via self-serve signup (invite accept already reaches a
form of it — see `docs/QA-invites.md` checks B1–B4 — but not by two
independent signups).

| # | Check | Result |
|---|---|---|
| 13 | Register, create a tree, then accept an invite to someone ELSE's tree | ⬜ route not built (Task 9 held) |
| 14 | The tree switcher in the header lists both, with the current one marked | ⬜ route not built (Task 9 held) |
| 15 | Switching lands on the other tree's `/tree` and the header name changes | ⬜ route not built (Task 9 held) |
| 16 | `/t/<other-slug>/members` shows only that tree's members — no leak either way | ⬜ route not built (Task 9 held) |
| 17 | An id from tree A pasted into a tree B URL 404s rather than resolving | ⬜ route not built (Task 9 held) |

## Checks — the gates, exercised from the outside

| # | Check | Result |
|---|---|---|
| 18 | The 4th tree on one account is refused with the cap message | ⬜ route not built (Task 9 held) |
| 19 | The 6th tree from one IP in a day is refused | ⬜ route not built (Task 9 held) |
| 20 | Two trees named identically get distinct slugs, the second suffixed `-2` | ⬜ route not built (Task 9 held) |
| 21 | A tree named "Admin" gets `admin-2`, and `/t/admin` still 404s | ⬜ route not built (Task 9 held) |
| 22 | A unicode-only name (e.g. 李) yields a `family-…` slug and a working tree | ⬜ route not built (Task 9 held) |

Checks 18–22 exercise gate *logic* that IS built and unit-tested today —
`tests/tenant-create-action.test.ts` and the slug/quota tests cited in the plan's
Task 5 and Task 8 — the `⬜` here means only "not exercised through the HTTP
route," because that route does not exist. Do not read an unrun row here as
doubt about the underlying logic; check the test suite for that, not this
file.

## What this file is not

It is not evidence that open signup works end to end. Only the render of an
existing, already-covered page (`/members`, check 12) was walked. Every
check that requires `/signup` or `/app/new` is unrun by construction, not by
omission — those routes are not in this branch. Whoever ships them owns
running this sweep for real and replacing the `⬜ route not built` markers
with genuine ✅/❌ results, the same way `docs/QA-invites.md` records what its
sweep actually found.
