# Platform admin panel — design

**Date:** 2026-08-17
**Branch:** not yet cut
**Scope:** the admin panel only. Prerequisites are named in §3 and specced elsewhere.
**Revision:** rewritten 2026-08-17 after two reviews. §14 records what changed and why.

**This document carries no status claims.** Every gate below is a command you can
re-run. That rule is inherited from `2026-08-14-multi-tree-small-version-design.md`
and exists because this repo has repeatedly shipped specs asserting fixes that had
already landed, or blockers that had already closed.

## 1. What this reverses

`2026-08-14-multi-tree-small-version-design.md` decided, deliberately:

| | 2026-08-14 | 2026-08-17 |
|---|---|---|
| Signup | None. No public registration | Open. Signup creates a tree **or** joins one by invite |
| Break-glass / operator | **None. The owner has the database** | Built, time-boxed, audited, read-only |
| Trees | 3–8, created by the owner running a script | Unbounded, created by registrants |

That older document is not wrong and is not deleted; it was right for its date, and
its reasoning about *why* self-serve is expensive still applies to every line below.
On **2026-08-17 the owner reversed the destination**. Read its Steps 4–11 as what
they were — a hypothesis — now partly answered.

## 2. The finding this design turns on

The RLS policy on every domain table is
`tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`
(`drizzle/0001_rls.sql:17-20`). It keys on a **transaction-local setting, not on
membership**. So `withTenant(anyTenantId)` on the ordinary app pool already reads
any tenant's rows today; `app_rw` is created `NOSUPERUSER NOBYPASSRLS`
(`scripts/bootstrap-db.ts:12`) and the policy still matches, because the policy
never asks who you are. Break-glass therefore needs **no privileged database role**.

The corollary is the constraint that shapes everything: what keeps tenants apart is
one *function* — `soleMembership` — called from `src/lib/actions/context.ts:34` and
from **fourteen** places in total, twelve of which are page components that each
re-resolve the tenant independently (`(authed)/tree/page.tsx:39`,
`app/page.tsx:20`, `app/activity/page.tsx:24`, `person/new/page.tsx:33`,
`person/[id]/page.tsx:39`, `.../details/page.tsx:47`, `.../married-name/page.tsx:27`,
`.../invite/page.tsx:20`, `.../add/[relation]/page.tsx:78`, `union/[id]/page.tsx:20`,
`members/page.tsx:14`, `invites/page.tsx:64`, plus `(authed)/layout.tsx:13`).

**There is one exception, and it is not admin-related.** `previewInvite` /
`loadUsableInvite` resolve the tenant from `row.tenantId` on an invite token with no
session at all (`src/lib/actions/invites.ts:205`). So "exactly one tenant-resolution
path" is false as stated; it is one path for *authenticated members* and a second for
*invite bearers*. §8 depends on knowing that.

**Note, 2026-08-24.** This section (and §9, which depends on it) describes
a resolution path built on `soleMembership`, which P1 deleted before this
slice was implemented. `activeMembership(userId, slug)` replaced it and has
different properties — no `userId` field on the type it returns, among
other differences. See
`docs/superpowers/specs/2026-08-24-admin-visibility-design.md` for what
shipped instead (identity, fleet visibility, levers, audit — none of which
needed this section's finding to be re-derived) and its §8 for what §9
specifically needs before anyone builds it.

## 3. Prerequisites — not in this spec

| # | Prerequisite | Why it blocks | Where |
|---|---|---|---|
| P1 | **Tree switcher** | `soleMembership` *raises* on a second membership (`current.ts:76-83`). Break-glass creates one by construction; "create or join at signup" creates them for ordinary users on day one | `2026-08-17-p1-tenant-in-the-url-design.md`, which answers Decision 0 with the option it declined. Note it makes §3's one-row invariant structural rather than a rule, by selecting on `(userId, slug)` |
| P2 | **Open signup + tenant-on-signup** | Nothing to administer until it exists | `2026-08-17-p2-open-signup-design.md`. See §13 for what it does *not* carry |

```
grep -rn "AmbiguousTenantError" src/lib/auth/current.ts    # P1 still unbuilt
ls src/app/signup 2>/dev/null || echo "no signup route"    # P2 still unbuilt
```

**A hard requirement this spec places on P1.** `MemberCtx` must be constructed from
**exactly one** `membership` row: `tenantId`, `role`, `linkedPersonId` and
`breakGlass` all originate from that row. `breakGlass` must never be computed as
"does this user hold any break-glass membership anywhere."

Both obvious implementations fail without that rule. A per-*user* flag makes the
admin's own tree read-only while any grant is live. A per-membership flag with a
cookie selector that falls back to `rows[0]` picks the **oldest** membership
(`membershipsFor` orders by `joinedAt ASC`), which is never the break-glass row — so
a stale or tampered cookie silently lands the admin in their own writable tenant
while the banner says otherwise. P1 needs a test asserting all four fields come from
one row. This hazard is not admin-specific: P2 gives ordinary users two memberships,
so the same fallback is a cross-tenant bug for everyone.

## 4. Admin identity

**Schema.** `app_user.platform_admin boolean not null default false`.

**The guarantee is a grant, and it must cover INSERT as well as UPDATE.** `app_rw`
holds table-level `SELECT, INSERT, UPDATE` on every table
(`scripts/bootstrap-db.ts:19,31`). A table-level grant authorises every column,
including future ones, and a column-level `REVOKE UPDATE (col)` **cannot** subtract
from it — the check succeeds on the table ACL before column ACLs are consulted. The
only correct sequence is revoke-then-regrant, on **both** verbs:

```sql
REVOKE UPDATE ON app_user FROM app_rw;
GRANT UPDATE (password_hash, google_sub) ON app_user TO app_rw;
REVOKE INSERT ON app_user FROM app_rw;
GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
-- P2 adds email_verified_at to the UPDATE list and deliberately NOT to the INSERT
-- list; see 2026-08-17-p2-open-signup-design.md §2. Whichever spec lands second
-- carries the combined statement.
```

> ⚠ **Corrected 2026-08-18, after P2 landed.** Two things in this section are now stale.
>
> **P2 landed first, so P2 carries the combined statement**, not this spec. The four
> statements above (with `email_verified_at` in the UPDATE list and deliberately not in the
> INSERT list) shipped as `drizzle/0015_app_user_column_grants.sql`, together with the
> `scripts/bootstrap-db.ts` re-close and the `docs/runbooks/restore-drill.md` post-restore
> step this section correctly calls a required part of the change. What remains for the admin
> panel is `platform_admin` — which belongs in **neither** grant list — and `admin_audit`'s
> own re-close. Verify with `npx vitest run tests/app-user-grants.test.ts`, which asserts both
> column sets exactly.
>
> **"Verified exhaustively across `src/` … the narrowing does not break production" was false
> for two call sites** — the ⚠ note below already says so — and both are now *fixed*, by P2
> rather than by this spec:
> - `magic.ts:65` ran `ON CONFLICT (email) DO UPDATE SET email = excluded.email`. Postgres
>   requires UPDATE privilege on every column an `ON CONFLICT DO UPDATE` assigns, so the
>   narrowing would have broken magic-link sign-in. Now `ON CONFLICT DO NOTHING` plus a
>   read-back.
> - `invites.ts:301` used drizzle's insert builder, which emits **every** column of the table
>   in its column list with `default` placeholders — verified against drizzle 0.45's generated
>   SQL — and Postgres checks INSERT privilege on every column named. Now raw SQL naming two
>   columns, with a permanent grep guard in `tests/app-user-grants.test.ts` against the builder
>   form returning.
>
> The lesson generalises to this spec's own remaining work: a call-site audit that reads source
> rather than generated SQL will miss an ORM that names columns the source does not.

Those are exactly the columns the app writes. UPDATE: `password_hash`
(`current.ts:149`), `google_sub` (`google.ts:181,199` — the `ON CONFLICT DO UPDATE`
counts). INSERT: `invites.ts:300`, `google.ts:197`, `magic.ts:65`,
`scripts/create-tree.ts:56`.

⚠ **FALSE AS WRITTEN — corrected 2026-08-18.** This said *"Verified exhaustively across
`src/`, `scripts/`, `tests/`, `drizzle/`; the narrowing does not break production."* It
does break production, and the verification that "confirmed" it answered the wrong
question. The search enumerated every column the app writes a **value** to. Postgres
checks INSERT privilege on every column **named in the statement**, and drizzle names all
of them:

```
db.insert(appUser).values({ email, displayName })
-- emits:
insert into "app_user" ("id","email","google_sub","password_hash","display_name","created_at")
values (default, $1, default, default, $2, default)
```

So `invites.ts:301` fails under the narrowing on `id` and `created_at` — and would fail on
`email_verified_at` once P2 adds it. Two consequences, both owned by
`2026-08-17-p2-open-signup-design.md` Task 3, which lands first and therefore carries the
combined grant statement in full:

1. The insert must become raw SQL naming only the columns it means, with a permanent grep
   ban on `db.insert(appUser)` so the ORM cannot silently re-widen it.
2. `magic.ts:65`'s `ON CONFLICT (email) DO UPDATE SET email = excluded.email` requires
   UPDATE privilege on every column the DO UPDATE assigns, so the UPDATE narrowing breaks
   magic-link sign-in — the app's front door — until that conflict clause is removed.

Also corrected: `information_schema.column_privileges` **expands a table-level grant to one
row per column** (six rows before narrowing, two after, verified against the live database).
A test asserting `[]` pre-narrowing would pass for the wrong reason. A future "change
your display name" feature needs a grant added here and will fail loudly if it is
not.

**Covering UPDATE alone would be worse than nothing.** `acceptInvite` inserts
`app_user` rows on a live path and P2 adds another; a row created with
`platform_admin = true` never needs an UPDATE. A test asserting only that `UPDATE
app_user SET platform_admin = true` raises would **pass** with that hole open, and
its passing is what stops anyone looking again.

**One-shot REVOKEs do not survive bootstrap or restore.** `bootstrap-db.ts:31` runs
a blanket `GRANT SELECT, INSERT, UPDATE ON ALL TABLES`, then hand-re-closes **only**
`revision` and `contact_access` (`:32-42`); `ALTER DEFAULT PRIVILEGES` (`:19`) does
the same for new tables. The file's own comment names this class: *"their REVOKEs
are one-shot statements that never re-fire."* So this migration is not self-
sufficient. It must be accompanied by edits to `scripts/bootstrap-db.ts` **and** to
`docs/runbooks/restore-drill.md`'s post-restore step, re-closing `app_user` and
`admin_audit` the same way. **This is a required part of the change, not a
follow-up** — without it the guarantee holds until the next bootstrap or
`pg_restore`.

**Surface.** Route group `src/app/(admin)/admin/…`, its own layout, outside
`(authed)` — the authed layout resolves a tenant and admin pages have none.

**Gate.** `requirePlatformAdmin()` in `src/lib/admin/auth.ts`. A non-admin gets
**404, not 403**; a 403 confirms the route exists.

**Data access lives in `src/lib/admin/*`.** `tests/import-boundary.test.ts` forbids
importing `@/lib/db/client` from `src/app/`, by literal regex *and* by a real
import-graph BFS (`:322-325`), with two positive controls against vacuous passes.
Note `:312-315` asserts the importer list equals `DB_CLIENT_ALLOWLIST` **exactly**,
so a new `src/lib/admin/*` module must be added to it consciously. Do not exempt
`(admin)` from this test.

## 5. Elevation

`session.elevated_until timestamptz null`, set at `/admin/elevate` by a fresh
password or magic-link challenge. Metadata pages need `platform_admin` only;
break-glass and impersonation need a live `elevated_until`.

Five things the naive version gets wrong:

1. **Rate-limit key.** `passwordLogin` limits on `pw:${email}` and `magic.ts:23` on
   the address — both **victim-keyed** (D17). Anyone who knows the admin's email can
   jam the elevation door from anywhere, which promotes D17 from self-inflicted to
   *an attacker can prevent the operator from responding to an incident*. Key the
   elevation challenge on **session id + IP**; the caller is already authenticated,
   so there is no enumeration to protect against.
2. **Rotate the token.** Nothing rotates session tokens today, and `getSessionUser`
   rolls `expiresAt` forward on use, so a captured cookie is effectively immortal.
   Without rotation, a cookie stolen last week inherits the elevation the admin
   performs today. Elevating mints a new token and revokes the old row.
3. **Separate magic-link purpose.** `magic.ts:52` consumes with `purpose = 'LOGIN'`
   hardcoded. Elevation needs its own purpose and the two consume paths must refuse
   each other's tokens, or a stale login link becomes an elevation.
4. **POST only.** Elevation is ambient for its whole TTL. Opening a grant must be a
   Server Action behind an explicit POST carrying the reason; anything reachable by
   GET can be minted by Next's link prefetch on hover.
5. **One clock.** Elevation TTL **equals** the grant TTL — 30 minutes, fixed, not
   sliding. Two different numbers with only one displayed means access dies at
   minute 16 with the banner promising fourteen more.

## 6. Break-glass

**Mechanism: a time-boxed real membership.** Opening a tenant inserts a `membership`
row for the admin's own account in the target tenant. Every existing path then works
untouched — `soleMembership` → `MemberCtx` → `withTenant` → every permission
predicate and RLS test. No second tenant-resolution function is written.

**Schema** — on `membership`: `break_glass boolean not null default false`,
`expires_at timestamptz`, `granted_reason text`, plus a CHECK that a `break_glass`
row carries both. The invariant belongs at the storage layer for the reason
`drizzle/0003_graph_integrity.sql:1-3` already gives — an application guard is
bypassable by any future writer.

**Refuse a grant into a tenant the admin already belongs to.** `membership_pk` is
unique on `(tenant_id, user_id)` (`schema.ts:102`). The owner's own production
tenant is the most likely first target, and an upsert there would convert a genuine
permanent writable membership into an expiring read-only one. You do not need
break-glass for a tree you are in; the panel refuses and says so.

**Expiry is filter *and* reaper.** `membershipsFor` (`current.ts:39-52`) gains
`AND (expires_at IS NULL OR expires_at > now())`, and *End now* / expiry **deletes
the row** (`app_rw` holds `DELETE ON membership`,
`drizzle/0009_membership_delete_grant.sql:18`). The filter alone is not enough,
because every other reader of `membership` lacks it:

- `tenantMembers` (`current.ts:94`) — an expired admin would stay on the family's
  `/members` page forever, turning the accountability surface into a lie
- `acceptInvite`'s already-a-member check — a stale row makes accept skip creating
  the real membership while still consuming the invite
- `_sendInvite`'s equivalent, `inviteRepo.linkedMemberFor`, `listMembers` /
  `removeMember` (`actions/members.ts:48`), and the fleet member count
- and the stale row blocks the next grant on `membership_pk`

Guard test: walk `src/` for `.from(membership)` and assert each occurrence either
carries the expiry predicate or sits on a justified allowlist.

**Expiry does not un-render.** A page the admin already loaded stays on screen, in
bfcache, and in the RSC payload after the window closes. The grant controls new
reads, not pixels already delivered.

**Flow.** `/admin/tenants/[id]` → *Open tenant* (POST) → elevation challenge →
required free-text reason → 30-minute grant → the tenant appears in the switcher
(P1) → a persistent banner names the tenant, the expiry, and *End now*.

**The tenant sees you, and cannot use that to fight you.** The grant renders on
their `/members` with a distinct label and expiry, and writes a `revision` row.
Two corrections to the naive version:

- **Activity is curator-only** (`app/activity/page.tsx` refuses non-curators), so
  ordinary MEMBERs do not see the grant entry. Claim visibility for curators, not
  for everyone. `summarize()` needs a case for the new columns or the entry renders
  as noise; `loadMissingRecordIds` already handles tables outside `REVISION_TABLES`
  correctly, so the Activity feed will not swallow it.
- **The grant's own `revision` row is a tenant-scoped write** — `revision` is
  FORCE-RLS'd with a `WITH CHECK`, so it must be written inside `withTenant(target)`
  *before* the read-only flag of §7 applies. Say this, or an implementer will hit
  the RLS wall and "fix" it by widening a grant.

**Break-glass rows are not removable by the tenant.** `/members` renders
`RemoveMemberButton` for every member who is not you when you are a curator, and
`removeMember` hard-DELETEs the row and calls `revokeAllSessions(input.userId)` —
which ends that user's sessions **everywhere, across every tenant**, because
sessions carry no tenant (`actions/members.ts:83-85`, D16). So a curator under
investigation could see you appear, click Remove, and sign your admin account out of
everything mid-incident, repeatedly. Exclude break-glass rows from `removeMember`'s
eligible set **server-side**, and render them without row actions. (D16 deserves
fixing on its own merits under public registration; that is P2's problem, not this
spec's.)

## 7. Read-only, enforced by Postgres

**`runInTenant` is not the choke point.** Ten pages call `withTenant` directly;
`_runInTenantForToken` is exported and used by `_createPersonForToken`
(`person.ts:226`) and `_revealContactForToken` (`contacts.ts:271`), which are
commented test-only with nothing enforcing it; and `revokeInviteAction`
(`invites.ts:500-507`) takes a `ctx` and writes on the plain `db` handle with no
tenant transaction at all, because `invite` is outside RLS. A JavaScript `throw`
inside `runInTenant` would leave every one of those open — D2's exact shape, a guard
on one path while another stays independently reachable.

**So the guarantee goes into the database.** `withTenant` gains an optional
read-only mode; when the resolved ctx is break-glass it issues, alongside the
existing `set_config`:

```sql
SET LOCAL transaction_read_only = on
```

Then no page, action, token wrapper, route handler, or future refactor can write
inside a break-glass transaction, and the failure is a loud Postgres error rather
than a missing check. The JS refusal at `runInTenant` stays, as a better error
message — not as the guarantee.

Two consequences to write down rather than discover:

- **`admin_audit` rows are written outside the tenant transaction**, on the plain
  `db` handle, so they are unaffected by the read-only flag.
- **`revokeInviteAction` is still reachable** during a grant and touches no tenant
  transaction. Refuse it explicitly on `ctx.breakGlass`; the Postgres flag cannot
  see it.

**The enumeration test is an allowlist, and should say so.** Walking `'use server'`
files to assert every exported action routes through `runInTenant` fails on day one:
`submitAccept` / `startOpenAccept` are pre-membership by construction and must not,
and the real bodies live in `src/lib/actions/*.ts`, which are not `'use server'`
files — so the walk must follow one hop or it inspects wrappers. Ship it with a
required justification comment per entry, and do not describe it as the invariant.
`SET LOCAL transaction_read_only` is the invariant.

## 8. Suspension

`tenant.status ACTIVE | SUSPENDED` plus `suspended_at`, `suspended_by`,
`suspended_reason`. Three enforcement points, not two:

1. `_requireMemberForToken` — server actions
2. `(authed)/layout.tsx` — pages
3. **`loadUsableInvite`** — the single funnel for `previewInvite`, `acceptInvite`
   and `acceptOpenInvite`, which live at `src/app/invite/accept/`, **outside
   `(authed)`**, touch neither of the first two, and require no membership

Without (3), a tenant suspended for abuse keeps recruiting: its live invites still
work for their full 7-day TTL, open links are pure bearer tokens (D24), and
`previewInvite` keeps returning the suspended tenant's name and a real person's name
to unauthenticated callers. Decide explicitly whether suspension **revokes** live
invites or merely blocks acceptance.

Members of a suspended tenant see a notice. Break-glass still opens it — you need to
see why you suspended it.

## 9. Impersonation

Layered **inside** an active grant, never reachable alone.

**It must be applied where pages resolve identity, not on `MemberCtx`.** Every
tenant-content page resolves independently through `soleMembership` / `requireUser`
(§2) and never sees a `MemberCtx` — and under break-glass every mutation action is
refused anyway. Rewriting `MemberCtx` alone would change what actions that never run
would have decided, and nothing about what the admin sees. So impersonation is a
property of the resolution path: `soleMembership` returns the impersonated member's
`role`, `linkedPersonId` **and** `userId` when the elevated session carries
`view_as_user_id` inside a live grant.

**Rewriting `userId` is safe *because* of §7, and would not be otherwise.**
`mayEditStory` (`story-permissions.ts`) keys on `viewer.userId`, so leaving it as the
admin's reports "cannot edit" for stories the member wrote — a confidently wrong
support answer. The reason to keep it as the admin's would be write attribution
(`contact_access.viewer_id`, `revision.changed_by`), and under
`SET LOCAL transaction_read_only = on` **there are no writes to attribute.** The
conflict dissolves; it does not need an `actorUserId` split. If §7 is ever relaxed,
this decision must be revisited in the same change — noted here so it cannot be
relaxed quietly.

Add a test per predicate asserting which identity it reads, and re-verify every
consumer of `viewer.userId`, not only the two named here.

**Contact reveal is refused under break-glass.** `revealContactAction` →
`_revealContact` → `contactRepo.reveal` inserts into `contact_access`
(`repos/contacts.ts:160`) inside `runInTenant` (`contacts.ts:254`). It is a write, so
Postgres refuses it. **The admin sees masked contact values and cannot unmask them.**
That is a real capability loss on the most common support subject, and it is stated
here rather than quietly carved around — the same discipline that drops invite
resend. The alternative, if it proves necessary, is to redirect the reveal log to
`admin_audit` so no tenant-scoped write occurs; that is a deliberate follow-up
decision, not a loosening.

## 10. Fleet views

**Aggregates without opening anything, and without a privileged role.**

The obvious `SECURITY DEFINER` function is wrong twice over. `drizzle/0001_rls.sql:11`
applies **`FORCE ROW LEVEL SECURITY`**, which subjects the table *owner* to RLS — so
a definer function sees rows only if its owner is superuser or holds `BYPASSRLS`.
Today `MIGRATIONS_DATABASE_URL` is the `postgres` superuser
(`docs/runbooks/production-migrations.md:43`), so it would work **by accident of
which credential is in that variable**; the day someone creates a non-superuser
migrations role it returns **zero for every tenant, with no error** — "RLS is not an
error, it is silence," rendering an empty fleet that reads as a conversion problem.
And granting `app_rw` EXECUTE on superuser-owned code with no pinned `search_path`
reintroduces exactly the privileged role §2 is proud of avoiding.

**So: `SECURITY INVOKER`, in plpgsql, looping the tenants.**

```sql
CREATE FUNCTION admin_tenant_stats()
  RETURNS TABLE (tenant_id uuid, people int, unions int, stories int,
                 contacts int, members int, live_invites int, last_revision_at timestamptz)
  LANGUAGE plpgsql SECURITY INVOKER AS $$
  /* FOR each row in tenant: PERFORM set_config('app.tenant_id', id, true),
     then accumulate per-table counts with soft-deleted rows excluded.
     RLS applies per iteration exactly as it does for the app. Body written
     in the plan. */
  $$;
```

`app_rw` needs no new privilege, RLS applies correctly per tenant, and "counts, never
rows" remains the function's return type. Test it against **seeded data asserting
non-zero counts** — a test that merely asserts the call succeeds passes on the silent
failure it exists to catch.

| Route | Contents |
|---|---|
| `/admin` | Tenants, users, signups over time, 7-day activity, live invite counts |
| `/admin/tenants/[id]` | Stats, members, invites, suspension controls, *Open tenant* |
| `/admin/users/[id]` | Memberships, login methods, active sessions, rate-limit state |
| `/admin/audit` | Every admin action, newest first |

## 11. Levers

**Infra-table levers need no tenant transaction:** invite revoke, force sign-out-all,
clearing a `rate_limit_hit` lockout. `invite`, `session` and `rate_limit_hit` are all
outside RLS (`schema.ts:361-362`; the only `ENABLE ROW LEVEL SECURITY` statements in
`drizzle/` are `0001_rls.sql:10`'s twelve-table array and `0012_contact_access.sql:16`).

**Two levers do need one, and the earlier draft was wrong to claim otherwise.**
`_promoteToCurator` and `_removeMember` run inside `runInTenant` *specifically* so
they write a `revision` row the family can see (`actions/members.ts:71`; D10 exists
because promotion is otherwise invisible). Run on the plain `db` handle they cannot
write it — `revision`'s `WITH CHECK` rejects the insert. So admin-performed member
changes open a normal writable tenant transaction, **outside** break-glass, and stay
visible in the family's Activity. The alternative is that admin edits to a family's
membership vanish from their own audit log, which is not acceptable.

**Invite resend is not offered.** `_sendInvite` reads the person's name inside
`runInTenant` to compose the email (`invites.ts:55,116-118`) and writes. Under §7 it
is refused, and it is excluded rather than excepted.

**Deletion is soft.** `tenant.deleted_at` plus session revocation. The hard purge
stays an owner-role script: `app_rw` holds `DELETE` on `membership` only
(`0009_membership_delete_grant.sql:18`), so the panel *cannot* purge and must not
pretend to. It prints the invocation and links
`docs/OPS-account-deletion-2026-08-17.md`.

**Revoking a platform admin's sessions must also delete their live grants.**
Elevation dies with the session; the `membership` row does not. Otherwise the
containment story for a compromised admin account leaves up to 30 minutes of live
cross-tenant access to whoever holds the password.

## 12. Audit

`admin_audit`: `id`, `actor_user_id`, `action`, `tenant_id` (nullable), `target_id`
(nullable), `reason`, `ip`, `created_at`. Append-only by **trigger and by grant**,
mirroring `revision` (`drizzle/0001_rls.sql:25-34`): a `BEFORE UPDATE OR DELETE`
trigger that raises, plus `REVOKE UPDATE ON admin_audit FROM app_rw` — re-applied in
`bootstrap-db.ts` per §4. No RLS; it is cross-tenant by nature and a tenant-keyed
policy could not express "rows about all tenants."

**Log every tenant-scoped read, not "every page view."** There is no
`src/middleware.ts` in this repo and App Router has no per-request hook covering
every rendered segment, so a page-level logger silently misses Router Cache hits on
back/forward, segments served without a server round-trip, and pages fed by a cached
parent layout, while over-logging prefetches. Instead instrument **`withTenant`** —
the same place §7 sets the read-only flag: every tenant-scoped transaction opened
under a break-glass ctx writes an `admin_audit` row. That covers all ten
direct-`withTenant` pages and every action, cannot be routed around, and is honest
about what it records.

Also logged: every elevation, every grant and its reason, every impersonation start,
every suspension, every deletion, every ops lever.

## 13. Not in this spec — required before P2 ships

The panel administers a fleet that does not exist yet. These are what actually breaks
the day public registration opens, in priority order. **None is solved by this
document, and items 1–4 are larger than it.**

1. **Consent, takedown, and DSAR.** A family tree is a database of *third parties who
   never signed up* — names, birthdates, addresses, phone numbers of living people.
   Public registration makes you a controller for that at scale. There is no ToS or
   privacy acceptance record, no per-person "remove me" path, no takedown workflow,
   no export-on-request, no retention policy. The only lever here is suspend-or-
   delete a whole tenant, which is a sledgehammer for *"my ex put my address in his
   family tree."* Needs its own spec before signup opens.
2. **The member-authority cluster (D14, D22, D23, D24).** Accepted on 2026-08-17 as
   an intended posture — with the stated revisit trigger being *"a second tenant, or
   a tenant whose members are not all trusted equally."* **P2 pulls that trigger.**
   Reversing the destination without revisiting the cluster is the single largest
   unexamined assumption in this document. At minimum the MEMBER wording change
   DEFERRALS already asked for.

   **Note, 2026-08-24.** D24 (open, addressless invite links) closed for every
   tenant created after 2026-08-23 — see `docs/DEFERRALS-single-user.md`'s
   "the second-tenant cluster reopened" and "merged, deployed, and verified"
   notes. D14, D22, and D23 were examined in the same pass and deliberately
   left unchanged. This item is real and still open, but it was examined as
   one coupled question, not left as an unexamined assumption.
3. **Email deliverability.** One global `EMAIL_FROM` on Resend's shared sandbox
   sender, no per-tenant sender, no bounce or complaint webhook, no suppression list,
   no unsubscribe — so one tenant's bad invites silently destroy deliverability for
   every other tenant, with no signal anywhere. `mailer.ts:43,47` also logs recipient
   addresses in plaintext.
4. **Email verification at signup.** Unverified addresses must not mint tenants,
   especially combined with D22/D24.
5. **Abuse quotas.** Nothing caps tenants per account or IP, people per tenant,
   invites per tenant. `rate_limit_hit` has no tenant dimension, stores raw email
   addresses, `count(*)`s on every call, and is pruned only by the nightly backup
   job. Adding `tenant_id` is additive and cheap *now*.

   **Note, 2026-08-24.** `rate_limit_hit.tenant_id` exists since P2 (migration
   `0017`) — this line is stale on that specific point. The rest of the item
   (no per-account/IP quota, raw email addresses stored, pruned only nightly)
   remains true.
6. **Self-serve deletion.** "Delete my account" is a legal obligation. An owner-run
   script does not scale past a handful.
7. **Session and magic-link pruning.** Neither table is ever pruned; both hold email,
   IP and user-agent forever, outside RLS, and sessions roll to 30 days on every use.
8. **Media/R2 tenant keying.** `media`, `media_tag`, `story.audio_r2_key` exist with
   RLS and zero application code; `backup/r2.ts:27` reads one bucket with no tenant
   check. Choosing a `t/<tenantId>/…` key layout is a paragraph now and an
   object-copy migration later.
9. **Per-tenant restore.** The drill is whole-database; "I deleted half my tree" has
   no answer that does not roll back every other tenant.

## 14. Verification

No component-test harness exists (vitest only, node environment, no jsdom/Testing
Library/Playwright), so `(admin)` client components get no automated tests.

| Layer | Test | Note |
|---|---|---|
| Grants | `app_rw` cannot UPDATE **or INSERT** `platform_admin`; cannot UPDATE/DELETE `admin_audit` | Technique lives in `tests/contact-access-table.test.ts:59-70`, **not** `append-only-grants.test.ts` (a pure unit test of a string helper). Column grants appear in `information_schema.column_privileges`, not `table_privileges` — copying that query shape verbatim reports the wrong thing |
| Grants | Grants survive a `bootstrap-db.ts` re-run and a restore-drill restore | The one-shot-REVOKE trap, §4 |
| Read-only | A break-glass transaction refuses a write **at the database**, via a page path and an action path | The guarantee is `SET LOCAL transaction_read_only`, §7 |
| Read-only | `revokeInviteAction` refuses on `ctx.breakGlass` | Postgres cannot see it, §7 |
| Isolation | A grant reads exactly one tenant; an expired grant reads none | extends `rls-isolation.test.ts` |
| Expiry | Row is deleted, not merely filtered; no `.from(membership)` reader lacks the predicate | §6 |
| Grants | A grant into a tenant the admin already belongs to is refused | §6 |
| Suspension | Refused at all three points, including `loadUsableInvite` | §8 |
| Members | A tenant curator cannot remove a break-glass row | §6 |
| Predicates | Impersonated ctx reproduces the member's view, predicate by predicate, including `mayEditStory` | §9 |
| Fleet | `admin_tenant_stats()` returns **non-zero** counts against seeded data | §10 — a success-only assertion passes on the silent failure |

Manual browser QA in `docs/QA-admin.md`, in the format of `docs/QA-contacts.md` —
numbered, independently re-runnable, run date recorded.

## 15. Sequencing

1. **P1 tree switcher** — prerequisite, own spec, with the one-row ctx invariant (§3)
2. **P2 open signup** — prerequisite, own spec, carrying §13 items 1–5
3. `platform_admin` + grant narrowing + `bootstrap-db.ts`/restore-drill edits;
   `(admin)` route group; `admin_tenant_stats()`; `/admin`
4. `admin_audit` + suspension (all three points)
5. Elevation + break-glass + the read-only transaction flag
6. Impersonation
7. Deletion and ops levers

Steps 3–4 are independent of P1 and can ship first if signup slips. Steps 5–7 cannot:
a grant is a second membership.

## 16. What changed in the 2026-08-17 rewrite

Recorded rather than silently corrected, per this repo's convention.

| Was | Now | Why |
|---|---|---|
| Read-only enforced by a `throw` in `runInTenant` | `SET LOCAL transaction_read_only = on` in `withTenant` | Ten pages call `withTenant` directly; `_runInTenantForToken` is exported; `revokeInviteAction` uses no tenant tx at all. The throw covered none of them |
| "Exactly one tenant-resolution path" | One for members, a second for invite bearers | `loadUsableInvite` resolves from `row.tenantId` with no session |
| Impersonation rewrites `role` + `linkedPersonId` on `MemberCtx` | Rewrites `userId` too, in the resolution path | Pages never see `MemberCtx`, so the original was a no-op on reads; and `mayEditStory` keys on `userId`. Safe only because §7 removes every write to attribute |
| "An impersonated reveal must log the admin's id" | Reveal is refused under break-glass | It is a write; the old text described an unreachable path |
| `REVOKE UPDATE` on `app_user` | UPDATE **and INSERT**, plus `bootstrap-db.ts` and restore-drill edits | `app_rw` inserts `app_user` rows; one-shot REVOKEs never re-fire |
| `SECURITY DEFINER` stats function | `SECURITY INVOKER` plpgsql loop | `FORCE ROW LEVEL SECURITY` makes the definer see zero rows unless superuser — silent, not an error |
| Ops levers "never need a tenant transaction" | Promotion and removal do | They write a `revision` row the family can see |
| Suspension enforced at two points | Three | `invite/accept/` is outside `(authed)` and needs no membership |
| "Every page view is logged" | Every tenant-scoped read is logged, in `withTenant` | App Router has no hook that sees every segment; no middleware in this repo |
| Grant expiry is a WHERE clause | Filter **and** row deletion | Seven other `membership` readers lack the filter, and a stale row blocks re-grant |
| Citations `context.ts:38`, `contacts.ts:156`, `current.ts:34-50` | `:34`, `:160`, `:39-52` | Drift; `:156` was inherited from D7, which is stale too and should be corrected there |
