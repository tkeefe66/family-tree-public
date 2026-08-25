# QA — tenant in the URL (`/t/<slug>/…`)

**Last run:** 2026-08-18, all checks passing.
**Against:** local production build (`npm run build && PORT=3111 npm start`) at commit `48dbf63`,
local `familytree` database, headless Chrome via `puppeteer-core` from the scratchpad.

**Before running the suite, pull `main`.** `.env.test` is committed, so every checkout used to
share one `familytree_test` on localhost:5433 — and two suites at once is a *data* problem, not
a locking one: each one's `TRUNCATE` in `resetDomainTables` deletes the other's fixtures
mid-test. It surfaces as `Key is not present in table "tenant"`, `Please sign in again` from
`getSessionUser`, and 10001ms timeouts, all of which read like auth or logic bugs and are none
of them. `13c7f31` gives each checkout its own `familytree_test_<hash>` (override with
`TEST_DB_SUFFIX`). A red suite here is environmental until proven otherwise — check
`ps aux | grep worktrees` first.

**Why a production build and not `next dev`.** Checks 1–3 test *caching* behaviour. In dev,
App Router re-renders essentially every request, so a wrong or missing `revalidatePath`
target still looks fresh — `next dev` gives a false pass on exactly the class these checks
exist to catch. Run them against `npm run build && npm start`, never `next dev`.

**Why not against production.** Checks 1–3 and 9 are writes on real relatives' records, and
`revision` and `contact_access` are append-only by trigger and grant — every test action
leaves a permanent audit row. Run the write checks locally; run 4–8 (read-only) anywhere.

**Known post-merge step.** A checkout that ran `next dev` before the route move keeps stale
`.next/dev/types/validator.ts` referencing the old paths, and it fails `next build` — not
just `tsc --noEmit`. Railway is unaffected (it builds in a fresh container). Fix: `rm -rf .next`.

## Getting a session

Magic links and OAuth consent are not drivable headlessly. Verify the real sign-in path by
hand once, then for scripted runs insert a `session` row directly and set its cookie:
cookie name `ft_session`, token `randomBytes(32).toString('base64url')`, stored as
`sha256(token)` hex in `session.token_hash`. Revoke with
`update session set revoked_at = now()` when done. **Guard the script on the connection
string being localhost** — it must refuse to run against anything else.

**Driving React controlled inputs:** assigning `element.value` directly is ignored by React,
and the form submits its stale state. One run silently wrote `""` this way and read as
"the write did not persist". Assign through the prototype's native setter and dispatch
`input`, or the check lies.

**Submitting a form:** never `form button[type=submit]` — form 0 on the details page is
**sign out**. Submit the button inside the form that owns a field you know.

## Checks

| # | Check | Expected | 2026-08-18 |
|---|---|---|---|
| 1 | Edit a person's notes, then read the DOM **without reloading** | New value present — proves the `revalidatePath` target resolves | ✅ |
| 2 | Reload after check 1 | Value still present — proves it persisted, distinguishing a stale cache from a failed write | ✅ |
| 3 | Undo from `/t/<slug>/activity`, then open the person's details | Details reflect the undone value | ✅ |
| 4 | `/t/<slug>/tree`, `/members`, `/invites`, `/activity` | 200, canonical URL | ✅ |
| 5 | **`/t/not-a-real-tree/tree`** | **404 — never a redirect to a tree you are in** | ✅ |
| 6 | A second tenant's `/t/<other-slug>/tree` for a member of both | 200 | ✅ |
| 7 | Bare `/tree` and `/` with 2 memberships | Forward to `/app` chooser | ✅ |
| 8 | Bare `/app/activity` | Forwards (to `/app?next=activity` with 2 memberships) | ✅ |
| 9 | Switcher with 2+ memberships | Renders; current tree is non-link text, others are links | ✅ |
| 10 | Header geometry | Header spans the viewport with its bottom border; `main` clamped to 42rem; header **not** inside `main` | ✅ |

Measured for check 10: `headerWidth 1280`, `mainWidth 672`, `headerInsideMain false`,
`borderBottomWidth 1px` at a 1280px viewport.

## Not covered

- ~~**The open-invite accept flow.** … No automated test …~~ ⚠ **FALSE WHEN WRITTEN —
  corrected 2026-08-18.** `tests/invite-open.test.ts` has covered this flow all along (15
  cases, including binding the signed-in account to the invited person and consuming the
  invite). I asserted "no automated test" without looking, in a document whose whole purpose
  is recording what was actually checked — the exact defect `AGENTS.md` warns this repo keeps
  shipping.
  What genuinely had no assertion was narrower and real: the **slug in `acceptOpenInvite`'s
  return**, which is the only thing deciding where a fresh joiner lands, since
  `completeOpenAccept` redirects straight to `treePath(slug)`. That guard was added in
  `c0ce6c1` ("returns the slug of the tenant the membership was actually created in",
  mutation-checked), and the flow was exercised end to end in a browser against a local
  production build. No bug found; the slug plumbing is correct.
- `back` buttons on Activity / Invites / New Person / Union / Members. They now build
  `treePath(slug)`; verified by reading, not by clicking.
- Mobile widths and touch. `setViewport` with `hasTouch: true` and `page.tap` if wanted —
  `page.click` is a false pass for tap-vs-hover behaviour.
- Anything against the deployed production instance beyond confirming it serves `48dbf63`
  and that `/` and `/tree` redirect to `/login` when signed out.

## Reproducing

Scripts live in the session scratchpad, not the repo (`.superpowers/` is gitignored and the
scratchpad is disposable). They are ~40 lines each: launch `puppeteer-core` against the
installed Chrome, set the `ft_session` cookie, navigate, and assert. Rewrite rather than
hunt for them — the contract above is what matters.
