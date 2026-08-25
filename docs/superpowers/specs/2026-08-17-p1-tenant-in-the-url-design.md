# P1 — the tenant in the URL, and the switcher that follows

**Date:** 2026-08-17
**Branch:** not yet cut
**Prerequisite for:** `2026-08-17-p2-open-signup-design.md`, then
`2026-08-17-admin-panel-design.md`
**Supersedes:** the "Tenant in the URL | **No**" row of
`2026-08-14-multi-tree-small-version-design.md`, and answers its Decision 0 with
the third option — *build switching* — which that document listed and did not take.

**This document carries no status claims.** Every gate is a re-runnable command.

## 1. The decision, and why it is smaller than it looks

Every authed route moves under `/t/[slug]/…`. The tenant stops being *inferred from
who you are* and becomes *stated in the request*.

The reason to prefer this over a cookie or a `session.active_tenant_id` column is
not ergonomics. It is that **URL scoping deletes the failure mode instead of
managing it.** `AmbiguousTenantError` exists (`current.ts:76-83`) because
`memberships[0]` silently picked the oldest membership; every alternative mechanism
keeps a fallback, and a fallback is exactly where the silent-wrong-tenant bug lives.
With the slug in the path there is nothing to fall back *to*: the row is selected by
`(userId, slug)`, which `membership_pk` makes unique, so the question "which tree is
this?" has one answer or none.

That also discharges, for free, the hard requirement the admin spec placed on this
one (`2026-08-17-admin-panel-design.md` §3): `MemberCtx` must come from exactly one
`membership` row. Selecting by `(userId, slug)` *is* that guarantee — not a rule
someone has to remember.

**The repo already anticipated this.** `RESERVED_SLUGS` reserves `'t'` and every
top-level route name, with a drift guard in `tests/tenant-slug.test.ts` asserting the
list cannot fall behind `src/app` — and its own comment says `tenant.slug` "is the
obvious segment if they ever are" in the URL.

## 2. Resolution

`soleMembership(userId)` is replaced by `activeMembership(userId, slug)`:

```
membership ⋈ tenant  WHERE membership.user_id = $1 AND tenant.slug = $2
                       AND (membership.expires_at IS NULL OR expires_at > now())
```

One row or none. None → `notFound()`, **not** a redirect to some other tree: a user
who mistypes a slug, or follows a link to a tree they left, must get a 404 rather
than be silently rehomed. That is the whole point.

`AmbiguousTenantError` and `soleMembership` are **deleted**, not deprecated. Leaving
them exported leaves the fallback reachable.

The expiry predicate is included here because the admin spec's break-glass grants
land in this same table; it costs nothing now and is one of the seven readers that
spec says must not lack it.

## 3. What does *not* move

| Stays put | Why |
|---|---|
| `/login`, `/api/auth/*` | No tenant yet |
| `/invite/accept` | **Pre-membership by construction.** It resolves the tenant from `row.tenantId` on the token (`invites.ts:205`) — the second resolution path the admin spec §2 names. It must not gain a slug segment, or the invite link would leak the tree's slug to anyone who receives it, and an unauthenticated recipient has no membership to select by |
| `/app` | Becomes the tenant chooser and the zero-membership empty state — the one authed page that is deliberately tenant-less |

**`/app/activity` is the exception inside that exception** and must not be missed: it is
the tree's audit log, curator-gated on `first.role`, and wholly tenant-scoped. It moves
to `/t/[slug]/activity`. Leaving it under a tenant-less `/app` would strand the one page
whose whole content is one tenant's history — and it is reached from the removal banner
at `details/page.tsx:92`, so the link has to move with it.
| `(admin)` | Cross-tenant by nature |

## 4. Bare routes keep working

`/tree`, `/person/[id]` and friends are live URLs in people's history and in sent
email. Each keeps a thin redirect:

- exactly one membership → `307` to `/t/<slug>/<same path>`
- zero → `/app` empty state
- more than one → `/app` chooser, carrying the intended path so the choice lands
  where the user was going

These are a **migration affordance with an expiry**, not permanent API. Note in the
route file when they may be deleted, or they become a second URL space forever.

## 5. The 105 link sites, and the one that fails silently

| Pattern | Count | Failure if missed |
|---|---|---|
| `redirect(` | 40 | 404 — loud |
| `href=` | 39 | 404 — loud |
| `revalidatePath(` | **26** | **Silent** |
| `router.push(` | 1 | 404 — loud |

`revalidatePath('/tree')` under URL scoping names a route that no longer exists. It
does not throw. The write commits, the cache is not invalidated, and the user sees
stale data — indistinguishable from "the save didn't work." This is the same class
AGENTS.md already names: *RLS is not an error, it is silence.* Twenty-six chances to
introduce it by omission.

**So no route string is written by hand after this change.** `src/lib/paths.ts`
exports slug-first builders — `treePath(slug)`, `personPath(slug, id)`,
`detailsPath(slug, id)`, … — and every `redirect`, `href` and `revalidatePath` calls
one. There is precedent: `detailsPath(personId)` already exists in
`details/_components/actions.ts`; this generalises it rather than inventing a
pattern.

**Ship the guard green, in the same commit, using the shrinking-baseline shape**
(`~/.claude/skills/shrinking-lint-baseline`). A test scans `src/` for bare route
literals — `/tree`, `/person/`, `/union/`, `/members`, `/invites`, `/account` — in
`redirect`/`href`/`revalidatePath` position, with two separate maps:

- `ALLOWED` — permanent, cited: `src/app/login/*`, `src/app/invite/accept/*`, the
  §4 redirect stubs, `paths.ts` itself
- `BASELINE` — `path -> [rule ids]`, **generated not hand-typed**, shrinks only

Plus the stale-entry test (clean a file, forget its entry, suite fails) and an
armed-floor assertion so renaming `src/app` cannot silently make the scan pass on
zero files. When `BASELINE` empties, delete the constant, its filter, and the stale
test in one commit; the rules become absolute.

Without this the migration lands over many commits and new bare literals keep
arriving in files already cleaned.

## 6. The switcher

Header control listing the user's memberships by tenant name, linking to
`/t/<slug>/tree`. It is a **list of links, not a state change** — no cookie, no
session column, nothing to go stale. Two tabs on two trees is fine and always was;
that is what URL scoping buys.

Break-glass grants (admin spec §6) appear as ordinary entries with their expiry
shown. Nothing in the switcher is admin-aware.

Zero memberships → no switcher, `/app` empty state. Exactly one → render the tenant
name unlinked, as today; a switcher offering one choice is noise.

## 7. Sequencing within P1

1. `paths.ts` + the guard, baselined at today's violations — **green on day one**
2. `activeMembership`; route tree moves to `(authed)/t/[slug]/`; the fourteen
   resolution sites convert
3. The 105 link sites, in whatever order, each commit deleting its baseline entries
4. Bare-route redirects (§4)
5. Switcher (§6)
6. Delete `soleMembership`, `AmbiguousTenantError`, and the emptied baseline

Steps 1 and 2 are one commit or the guard has nothing to point at.

## 8. Verification

| Check | Assertion |
|---|---|
| Resolution | `activeMembership` returns one row or none; a slug the user is not in yields `notFound()`, never another tenant |
| Isolation | A member of tree A requesting `/t/<B-slug>/tree` gets 404, and no query runs against B |
| One row | The resolved ctx's `tenantId`, `role`, `linkedPersonId`, `breakGlass` all originate from the single selected row |
| Cache | Every `revalidatePath` argument is produced by `paths.ts` — the guard, not a manual audit |
| Redirects | Each bare route redirects for one membership, chooses for many, empty-states for none |
| Expiry | An expired break-glass membership resolves to `notFound()`, not to a readable tree |
| Guard | Armed-floor holds; a hand-written bare literal in a clean file fails the suite |
| Drift | `tests/tenant-slug.test.ts` still passes — the route move must not orphan its `src/app` walk |

Manual QA appended to `docs/QA-*.md` in the existing numbered format: switch trees,
deep-link into the wrong tree, follow a stale bare URL, and save an edit to confirm
the page actually refreshes (the silent `revalidatePath` class).

## 9. What this spec deliberately does not do

- **No tenant renaming.** The slug is a permanent backup object key
  (`backups/weekly/<stamp>/<slug>.ged`, `tenant-slug.ts` header). Renaming means
  moving objects and is P2's problem at the earliest.
- **No cross-tree identity.** Hard silos, unchanged from 2026-08-14.
- **No per-tenant theming, domains, or anything else the slug makes tempting.**
