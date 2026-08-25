# Admin panel, Slice A — identity, fleet visibility, levers, and audit

**Date:** 2026-08-24
**Branch:** not yet cut
**Narrows:** `docs/superpowers/specs/2026-08-17-admin-panel-design.md` — that
document's §§4, 8, 10, 11, 12, corrected against the codebase as it stands
today and re-scoped to what two independent reviews (2026-08-24, one
security/mechanism-focused, one product/scope-focused) found buildable and
verifiable right now.
**Explicitly defers:** the original spec's §5 (elevation), §6 (break-glass),
§7 (read-only transaction enforcement), and §9 (impersonation) — see §8
below for why, and what has to be re-derived before that work starts.
**Depends on:** P1 (tenant-in-the-URL) — **already landed**, confirmed
against `src/lib/auth/current.ts` and `src/lib/actions/context.ts` as part of
writing this document, not assumed from the original spec's text.

**This document carries no status claims beyond what's in §2, which names
its own verification commands.**

## 1. Why this is a narrower document, not an edit to the original

The 2026-08-17 admin-panel spec was written before P1 shipped. Two of its
load-bearing sections — §2 ("the finding this design turns on") and §9
(impersonation) — describe a resolution path built on `soleMembership`,
which P1 deleted. §9 specifically cannot be implemented as written: it
rewrites a `userId` field that doesn't exist on the `Membership` type
`activeMembership` now returns. Patching those two sections in place would
leave the rest of the document's cross-references pointing at prose that no
longer matches the code, which is exactly the kind of staleness this repo's
own docs have been burned by before (`AGENTS.md`).

Rather than patch, this document takes the four sections both reviews found
genuinely safe to build now — identity, fleet visibility, operational
levers, and audit — corrects their few concrete bugs, and leaves everything
built on session elevation or cross-tenant write access (break-glass,
impersonation) untouched in the original document, to be re-derived against
post-P1 code as its own follow-on spec. The reason isn't caution for its own
sake: with one tenant (`keefe`) in production, break-glass explicitly
refuses to grant an admin into a tenant they already belong to, so that
entire mechanism would ship untestable against real data. It should wait
until there is a second tenant to test it against, per §8.

## 2. Prerequisite status, verified today

- **P1 (tenant-in-the-URL): done.** `activeMembership(userId, slug)`
  (`src/lib/auth/current.ts:70`) resolves `Membership` from exactly one row,
  keyed on `(userId, slug)` via `membership_pk`. No fallback, no
  `soleMembership`, no `AmbiguousTenantError` — that whole class of bug was
  deleted along with the function. Re-verify: `grep -n soleMembership
  src/lib -r` should return nothing.
- **P2 (open signup): backend done, routes unbuilt.** `email_verified_at`,
  the grant narrowing (`drizzle/0015`), `createTenantWithCurator`, and
  `createTenantAction` all exist and are gated correctly. `/signup` and
  `/app/new` do not exist under `src/app/`. Production holds one tenant.
  Re-verify: `find src/app -iname signup -o -iname new` under the `app`
  route group should find nothing meant for public tenant creation.
- **Member-authority cluster (D14/D22/D23/D24): partially resolved, dated
  2026-08-24 in `docs/DEFERRALS-single-user.md`.** D24 (open, addressless
  invite links) is closed for every tenant created from now on, via
  `tenant.legacy_open_invites`. D14, D22, and D23 were examined in the same
  pass and deliberately left unchanged. This is not "the single largest
  unexamined assumption" any more — it was examined, as one question, and a
  decision was recorded. It remains a real, open prerequisite for opening
  signup, just no longer an *unexamined* one.

## 3. Admin identity

Add `app_user.platform_admin boolean not null default false`. Because
`AppUser = typeof appUser.$inferSelect` (`src/lib/auth/sessions.ts:6`),
every existing caller of `requireUser()`/`getCurrentUser()` gets this field
for free with no signature change anywhere else.

**Grants: `platform_admin` goes in neither the `UPDATE` nor the `INSERT`
column list on `app_user`.** `drizzle/0015_app_user_column_grants.sql`
already anticipated this in its own header comment. No new migration touches
the grant — the existing `REVOKE UPDATE ... GRANT UPDATE (password_hash,
google_sub, email_verified_at)` pattern in `scripts/bootstrap-db.ts`
re-narrows the table-level grant `ALTER DEFAULT PRIVILEGES` re-opens on every
bootstrap, and simply not naming the column keeps it excluded automatically.
The only way to set it is a manual `UPDATE` run with the `postgres` role —
there is no app-reachable path, ever, on purpose. A test pins this:

```ts
// tests/admin-grant.test.ts (new), matching tests/app-user-grants.test.ts's
// existing pattern with appQuery/expectRejectsWith from tests/helpers/db.ts
it('app_rw cannot write platform_admin under any statement', async () => {
  await expectRejectsWith(
    appQuery(`UPDATE app_user SET platform_admin = true WHERE id = $1`, [someId]),
    /permission denied/i,
  )
})
```

**Route gate.** New `src/app/(admin)/admin/...` route group. `requirePlatformAdmin()`
in `src/lib/auth/current.ts` (same file as `requireUser`, same pattern):

```ts
export async function requirePlatformAdmin(): Promise<AppUser> {
  const user = await requireUser()
  if (!user.platformAdmin) notFound()
  return user
}
```

`notFound()`, not a 403 — a non-admin gets exactly the response they'd get
for a route that doesn't exist, so the panel's existence isn't disclosed by
its status code.

**Import boundary.** All admin data access lives in a new `src/lib/admin/`
directory. Add it to `tests/import-boundary.test.ts` the same way
`src/lib/auth/*` is already listed, and add a same-shaped test asserting
`src/app/(admin)/` imports only from `@/lib/admin/*`, `@/lib/auth/*`, and UI
components — never `@/lib/db/*` directly. This mirrors the exact defect the
member-authority-cluster work hit and fixed on 2026-08-23 (`page.tsx`
imported `@/lib/db/client` directly and broke this same test) — catching it
by construction here means it can't recur in the admin panel's own code.

## 4. Fleet visibility — a JS loop, not a new SQL function

The original spec's §10 proposed a `SECURITY INVOKER` plpgsql function
looping tenants and calling `set_config('app.tenant_id', ...)` per
iteration inside one Postgres session. The security review ran this against
a live PG16 and confirmed a real bug: `set_config(..., true)` (transaction-
scoped) persists for the remainder of the *calling* transaction once the
function returns, so whatever statement runs next in that same transaction
silently reads the last-iterated tenant. The original spec's own text
criticised the `SECURITY DEFINER` alternative for an unpinned `search_path`
without pinning anything on its own — the same category of care was owed
here and wasn't paid.

**This spec doesn't fix that function — it removes the need for one.**
`withTenant(tenantId, fn)` (`src/lib/db/tenant.ts:7`) already opens a fresh
transaction per call and sets the GUC `LOCAL` (transaction-scoped,
auto-reset on commit). Fleet stats are:

```ts
// src/lib/admin/fleet.ts (new)
export type TenantStat = { id: string; slug: string; name: string; people: number; unions: number }

export async function fleetStats(): Promise<TenantStat[]> {
  const tenants = await db.select({ id: tenant.id, slug: tenant.slug, name: tenant.name })
    .from(tenant).orderBy(asc(tenant.createdAt))
  return Promise.all(tenants.map(async (t) => {
    const counts = await withTenant(t.id, async (tx) => {
      const [{ people }] = await tx.select({ people: sql<number>`count(*)::int` }).from(person)
      const [{ unions }] = await tx.select({ unions: sql<number>`count(*)::int` }).from(familyUnion)
      return { people, unions }
    })
    return { ...t, ...counts }
  }))
}
```

(`person` and `familyUnion` — the `family_union` table, per `src/lib/db/schema.ts:179` — are the same table objects every repo already imports. `count(*)` inside a `withTenant` transaction is RLS-scoped exactly like every other read in this codebase, no new query pattern.)

No new SQL object, no `SECURITY INVOKER`/`DEFINER` distinction to get right,
no GUC-leak risk — each `withTenant` call is the same mechanism every other
tenant-scoped read in this codebase already uses and already trusts. At one
tenant this is one round-trip; at the scale this app is designed for
(family trees, not a SaaS with thousands of tenants), N sequential
transactions is not a performance concern worth a new failure mode to avoid.
If tenant count ever makes this slow, that is a `Promise.all` batching
question, not a reason to reintroduce a shared-session GUC.

Routes: `/admin`, `/admin/tenants/[id]`, `/admin/users/[id]` — read-only,
built directly on `fleetStats()` and equivalent per-tenant/per-user detail
queries in `src/lib/admin/`.

## 5. Audit log

`admin_audit`, append-only by trigger and by grant — same shape as
`revision`: `id`, `actor_id`, `action`, `target_tenant_id` (nullable — a
cross-tenant list action has no single target), `detail` (jsonb), `at`.

**Write before read, not after.** The original spec logs every tenant-scoped
read by instrumenting `withTenant` itself, on the plain `db` handle, with no
stated ordering. The security review flagged this as best-effort: if the
insert runs after the read and fails, the read already happened and is
unlogged. For this slice (read-only admin actions only — no break-glass
writes to log yet), the fix is straightforward: write the audit row first,
on its own connection, and let the read proceed only if the write succeeds.
An admin action that can't be logged doesn't get to happen.

```ts
// src/lib/admin/audit.ts (new)
export async function auditedRead<T>(
  actorId: string, action: string, targetTenantId: string | null,
  detail: unknown, fn: () => Promise<T>,
): Promise<T> {
  await db.insert(adminAudit).values({ actorId, action, targetTenantId, detail })
  return fn()
}
```

Every function in `src/lib/admin/` that reads tenant data wraps its body in
`auditedRead`. This is the enforcement mechanism — there is no attempt to
instrument `withTenant` globally for this slice, since every admin read in
this slice already goes through `src/lib/admin/*` (per §3's import
boundary), so wrapping at that one layer is complete, not partial.

## 6. Levers and suspension

Add `tenant.status`, backed by a new `tenantStatusEnum = pgEnum('tenant_status',
['ACTIVE', 'SUSPENDED'])`, `not null default 'ACTIVE'` — matching the exact
naming convention `membershipRoleEnum = pgEnum('membership_role', [...])`
already uses, rather than a bare text column.

**Enforcement: two points, not three — P1 collapsed one of them.** The
original spec called for three enforcement points because pre-P1 resolution
had more than one path to a live membership. Post-P1, `activeMembership`
is the single resolver both pages (which call it directly, e.g.
`src/app/(authed)/t/[slug]/person/[id]/invite/page.tsx`) and server actions
(via `requireMemberAction` → `_requireMemberForToken` →
`activeMembership`) go through. Checking suspension inside
`activeMembership` itself covers both call shapes with one change:

```ts
export async function activeMembership(userId: string, slug: string): Promise<Membership | null> {
  const rows = await db
    .select({
      tenantId: membership.tenantId, tenantName: tenant.name, slug: tenant.slug,
      role: membership.role, linkedPersonId: membership.linkedPersonId,
      status: tenant.status,
    })
    .from(membership)
    .innerJoin(tenant, eq(membership.tenantId, tenant.id))
    .where(and(eq(membership.userId, userId), eq(tenant.slug, slug)))
  const row = rows[0]
  if (!row || row.status === 'SUSPENDED') return null
  const { status, ...rest } = row
  return rest
}
```

**Deliberately returns `null`, the same as "not a member," rather than a
distinguishable error.** A suspended tenant's own members lose exactly the
access a non-member has — no separate "your tree was suspended" messaging
in this slice. That's a real UX tradeoff, made in favor of not inventing a
second error-handling path this slice doesn't strictly need: collapsing
"suspended" into the existing "no access" outcome means there is nothing new
for every caller of `activeMembership` to remember to handle, which is the
same reasoning `notFound()` (not 403) uses in §3. A friendlier message is a
follow-up, not a blocker — flagged here as a call the human should confirm
rather than assumed correct by default.

**The second enforcement point: `loadUsableInvite`**
(`src/lib/actions/invites.ts:221`). This path creates a *new* membership, so
it never calls `activeMembership` — a suspended tenant must not keep
recruiting via a still-live invite link for the link's full TTL. Add the
same tenant-status check inside `loadUsableInvite`, refusing with the same
"That invite is no longer valid" message the function already uses for
other closed paths, so a probing caller can't distinguish "suspended" from
"expired" or "already consumed."

**Levers**, all in `src/lib/admin/levers.ts`: suspend/reactivate a tenant
(writes `tenant.status`, no tenant transaction needed since `tenant` carries
no RLS); revoke an invite; force sign-out (delete a user's sessions); clear
a rate-limit lockout (delete matching `rate_limit_hit` rows — the column
already exists via `rate_limit_hit.tenant_id`, shipped with P2, so the
original spec's §13 claim that this column doesn't exist yet is stale and
should be corrected there too). Every lever call goes through
`auditedRead`'s write-audit-first discipline from §5, even though these are
writes, not reads — rename the helper `audited` if this spec is implemented,
since "read" stops being accurate once levers are added.

**Not in this slice:** promotion/removal of members (needs a tenant
transaction to write a `revision` row — no cross-tenant risk, but also not
requested by either review as urgent, and easy to add once §3-§6 exist and
have shipped). Invite resend and hard deletion remain out of the panel
entirely, per the original spec's own reasoning in its §11, which still
holds.

## 7. Testing

- `tests/admin-grant.test.ts` — the app pool cannot write `platform_admin`
  under any statement shape (§3).
- `tests/import-boundary.test.ts` — extended with the `(admin)` → `@/lib/admin/*`
  boundary (§3).
- `tests/admin-fleet.test.ts` — `fleetStats()` against two seeded tenants
  (not one — a single-tenant test cannot catch a cross-tenant leak) asserts
  each tenant's counts reflect only its own data.
- `tests/admin-audit.test.ts` — a failed audit insert (simulate via a bad
  connection or a constraint violation) prevents the wrapped read from
  running at all; a successful one logs before the read's result is
  returned.
- `tests/tenant-suspension.test.ts` — a suspended tenant's `activeMembership`
  returns `null` for an existing member; `loadUsableInvite` refuses an
  otherwise-valid invite token for a suspended tenant with the same message
  as an expired one.

## 8. What's deferred, and what has to be re-derived first

Elevation (§5), break-glass (§6), read-only transaction enforcement (§7),
and impersonation (§9) from the original spec are not built in this slice.
Before anyone specs that work:

- **§9 needs a full rewrite**, not a patch. It targets a `userId` field that
  doesn't exist on `Membership` and a resolution path
  (`soleMembership`) that's been deleted. Impersonation has to be re-derived
  against `requireUser()`/`getSessionUser()`, which serve `/login`, logout,
  and account pages outside any tenant — a bigger surface than the original
  spec accounted for.
- **§7's read-only mechanism needs to become mandatory, not optional.**
  `withTenant(tenantId, fn)` takes no context today, and roughly a dozen
  call sites pass a bare tenant id directly. An "optional" read-only mode
  is opt-in at every one of those sites, which defeats the point. Either
  make the mode a required parameter (so every call site becomes a
  type error until updated) or resolve break-glass state automatically
  inside `withTenant` via `AsyncLocalStorage`.
- **§6's expiry-filter reader list is short by at least four call sites**
  found during this review: `src/lib/auth/sessions.ts:98`
  (`countMembershipsFor`), `src/lib/actions/takedown.ts:125,166`, and two
  sites in `src/lib/actions/invites.ts` / `src/lib/invites/repo.ts`. The
  grep-based guard test the original spec proposes in its §14 is the right
  shape and should be kept; its target list needs updating against current
  code, not the 2026-08-17 snapshot.
- **§8's third-enforcement-point count is now two**, per §6 above — the
  original spec's numbering was correct for pre-P1 code and needs updating,
  not because the requirement changed but because P1 collapsed one of the
  paths it was written to cover.
- **Untestable until a second tenant exists.** Break-glass explicitly
  refuses to grant an admin into a tenant they already belong to
  (`keefe`, today, is the only one). This work should wait for that
  precondition rather than ship speculatively against fixtures alone.

## 9. Follow-up: correcting the original document

Once this slice ships, `docs/superpowers/specs/2026-08-17-admin-panel-design.md`
should get a dated note (not a silent edit, per this repo's convention) at
§13's member-authority-cluster entry, reflecting §2 above, and a second
dated note at §2/§9 pointing here and flagging the `soleMembership`
staleness for whoever picks up elevation/break-glass/impersonation next.

### Note, 2026-08-24 — shipped, plus follow-on UI work beyond this document

§§3–7 shipped as specced (6 tasks, one fix round, a final-review fix wave
that caught and closed a real gap — `admin_audit`'s UPDATE grant was being
silently reopened by `scripts/bootstrap-db.ts`'s blanket re-grant). Deployed
to production at commit `6dc2243`; migrations applied and verified against
`familytree` directly, not assumed. `tkeefe66@gmail.com` is the sole
`platform_admin`.

Two rounds of follow-on UI work landed after that deploy, neither specced
here — this document only ever said "no design work was requested" for the
four bare pages, and once a human actually looked at them, some was:

- **A real entry point and internal nav.** This document never designed how
  a platform admin reaches `/admin` in the first place — there was no link
  anywhere in the product. Added: a platform-admin-only card on `/account`,
  and a shared Tenants | Users | Audit nav across the admin route group.
- **An actual Users list.** `/admin/users` did not exist — a user was only
  reachable by drilling into a tenant's member list. Added `userList()` in
  `src/lib/admin/fleet.ts` (same `withAudit`-wrapped shape as `fleetStats`),
  showing every user's email, name, `platform_admin`, email-verified status,
  tenant memberships, and created date — the one place an operator can
  confirm nobody else has been granted admin access.
- **Fleet list columns widened.** `fleetStats`'s `TenantStat` gained
  `status`, `legacyOpenInvites`, `createdAt`, and `memberCount` — all
  previously visible only on a tenant's own detail page.
- **Actual table styling.** The bare, borderless tables this document
  explicitly signed off on ("no styling beyond what `PageHeader` already
  provides") were unreadable in practice — cramped text, no row separation.
  A small `admin.module.css` now mirrors `authed.module.css`'s existing
  `.memberTable` design tokens.

None of this changes §§3–8's mechanisms (identity, audit, suspension,
levers, or what's still deferred) — it's presentation and reachability on
top of them. Deployed to production separately, at commit `b177823`
(`ff3d402` nav/users/columns + `b177823` table styling), no new migrations —
neither touched `src/lib/db/schema.ts`.
