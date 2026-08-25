# Multi-tree, the small version — design

**Date:** 2026-08-14
**Branch:** `multi-tree-foundation`
**Supersedes:** `2026-08-13-multi-tenancy-foundation-design.md`, which specced the
foundation for a self-serve product. That destination is **not being built.** The
older document stays for its reasoning and its dated corrections; treat its Parts as
superseded by the Scope below.

**This document carries no status claims.** Every gate is a command you can re-run.
That rule exists because the superseded spec survived five reviews still describing a
fix that had been merged two days earlier, and the deferral register it shipped with
listed a "hard blocker" that had been closed six days before it was written. A status
sentence is a claim someone has to trust; a command is one they can check.

## The decision

Support a handful of trees for people the owner knows. **Not** a self-serve product.

| | |
|---|---|
| Trees | 3–8, created by the owner running a script |
| Signup | None. No public registration, no landing page, no terms, no privacy policy |
| Tenant in the URL | **No** — but see Decision 0, which this depends on |
| Break-glass / operator | None. The owner has the database |
| Billing | None, and no hooks |
| Cross-tree identity | Hard silos. No linking, merging, or sharing of people |

Steps 4–11 of the old sequence — URL scoping, abuse floor, onboarding UI, data rights,
break-glass, backup multi-tenancy, public surface, open signup — are **not a roadmap.**
They are a hypothesis to be tested by whether anyone actually uses this. If three
families are on it in three months, those steps will be better specified then than they
can be now. If nobody is, months were saved.

**Why this is the right size.** Everything in `docs/DEFERRALS-single-user.md` expires on
the **second user**, not the second tenant, and the invite flow already works — a
relative could accept tomorrow with zero engineering. The self-serve plan gated all of
that behind ten steps that fix none of it. Two items survive the cut on their own
merits and are in scope below: membership enforcement, and the contact-hash salt.

## Decision 0 — may one account belong to two trees?

**Decide this before sizing anything else.** Skipping URL scoping was justified as "one
tree per account, so `memberships[0]` is correct by construction." Nothing constructs
that. `membership_pk` is unique on `(tenant_id, user_id)` (`schema.ts:102`), which
permits many memberships per user, and both invite paths scope their already-a-member
check to the current tenant with comments stating outright that *"this user may hold
memberships in several trees"* (`invites.ts:44-49`, `:210-213`).

```
psql "$URL" -tAc 'select user_id, count(*) from membership group by 1 having count(*) > 1'
```

The likely first breach is the owner: create your own tree, then create one for a friend
and get invited in to set it up. Two memberships, `memberships[0]` silently returns the
older one on every page and every action, no switcher, and nothing indicates you are
looking at the wrong tree. That is the silent-wrong-tenant failure this whole design
exists to prevent, arriving through the front door.

| Option | Consequence |
|---|---|
| **Enforce one membership per user** — partial unique index on `membership(user_id)` | `memberships[0]` becomes correct by construction, for real. You genuinely cannot be in two trees. Step 4 drops to defence-in-depth |
| **Detect and refuse to guess** (recommended) | If `membershipsFor` returns >1, raise instead of picking. A few lines. Converts a silent wrong-tree bug into a visible error, and makes the day you need switching a deliberate decision rather than a discovery |
| **Build switching** | Reverses the largest cut and brings back most of the old step 4 |

**This decision sizes §4.** If a user can only ever hold one membership, the tenant is
never attacker-influenced in this version and §4 is belt-and-braces costing 706 test call
sites. If two are allowed, §4 is mandatory *and* so is switching. §4 below is written as
though settled; it is not, until this is.

## Scope

Five pieces, in order. Each is independently shippable; none shares a file, a migration,
or a deploy with another.

### 0. The two live defects

**0a — the backup credential leak.** `scripts/backup-nightly.ts:80` calls
`execFileSync('pg_dump', …)`; Node embeds the entire argv in the error it throws, and
`:134`'s `main().catch(e => console.error('backup failed:', e))` prints it. The argv
carries `postgresql://postgres:PASSWORD@host/db`, so any `pg_dump` failure writes the
production superuser password into the Railway log. The same commit refuses an empty
dump, which today would be encrypted and uploaded **over** the day's good
date-stamped backup while reporting success.

The fix exists on `fix-backup-hardening` (`1ee84ff`, `ab397cb`), with tests.

```
git merge fix-backup-hardening
railway up --service backup     # backup does NOT autodeploy; merging alone changes nothing
```

**Gate:** after deploying, confirm the running code contains the scrubber, not just that
the merge landed.

**0b — undo's role boundary. Open question, see below.** Not "gate it" — the product
decision recorded on 2026-08-14 was that members may do anything in the tree, which
points the opposite way.

### 1. Second-user safety

The subset of `DEFERRALS-single-user.md` that a second account holder makes live, minus
the ones the open-editing decision resolves.

- **D3 — `/api/auth/password/set` takes a session and nothing else.** No
  current-password proof, no rate limit, no session revocation. A borrowed session
  becomes permanent independent credentials and the owner is never signed out. Add all
  three.
- **D17 — victim-keyed auth rate limits.** `magic.ts:22` keys on
  `magic:email:${normalized}`, so an attacker locks a known user out of the magic-link
  door. `current.ts:112-113` already pairs its email key with an IP key; the magic-link
  path needs the same treatment. Also: `rate-limit.ts` inserts before it counts, so the
  window never drains under load.
- **D12 — `previewInvite` has no rate limit.** `invites.ts:157` takes a bare token and
  calls no `assertRateLimit`, while `_sendInvite` does at `:66`. Unauthenticated,
  unthrottled, public.
- **D1 — resolved as documentation, not a gate** (decision, 2026-08-14). Open editing
  stands. The defect is that the rule is **unstated**: `members/page.tsx` renders the
  raw `{m.role}` enum with no explanation, and the "Curators administer the tree; a
  member reads it" line is a *source comment*, not user-facing copy — it describes
  behaviour the code does not implement. Say what a role actually permits, in the UI.

Not in scope, deliberately: D4, D5, D6, D9, D10, D11, D13, D16. Real, none of them
data-loss or takeover with a handful of known relatives.

### 2. Contact-hash salting

`contact-crypto.ts:29-31` derives with an empty salt and no tenant in the info string,
so `hashContactValue` is a **global HMAC** — the same value in two trees produces an
identical `value_hash`, and `schema.ts:286` indexes `(tenant_id, value_hash)`. An
adversary with database read plus ordinary app write in any one tree can add a number,
read its hash, and test every other tree for it.

**Fix: tenant id in HKDF `info`.**

```ts
hkdfSync('sha256', masterKey(), Buffer.alloc(0), Buffer.from(`contact-hash|${tenantId}`), 32)
```

No new column, no backfill, no key material that can be lost. Domain separation needs
the differentiator to be *distinct*, not secret — RFC 5869 puts public context in `info`
for exactly this. Call sites: `repos/contacts.ts:48` and `:92`.

The signature change (`hashContactValue(normalized)` → `(tenantId, normalized)`) also
lands in `tests/crypto.test.ts`, which was itself rewritten on 2026-08-13 by `c2b3722` —
read it before editing rather than assuming its shape.

**Crypto-shredding is not adopted**, here or later: the salt would sit in the same
nightly `pg_dump` as the ciphertext for 30 days, it is not additive-only so a code
revert cannot decrypt anything, and it would put an unaudited one-row kill switch on the
web role.

**The re-hash script.** `contact_method` currently holds zero rows in production, so
verify that before deciding this needs a script at all:

```
psql "$URL" -tAc 'select count(*) from contact_method'
```

If it is still zero, salting is a code change with nothing to migrate — the cheapest
this will ever be. If it is not, the script must run as superuser (`FORCE ROW LEVEL
SECURITY` means the app role scans nothing and passes vacuously), bypass
`contactRepo.update` (which would write one redacted `revision` row per contact,
rendered forever in Activity as "contact updated" with Undo disabled), never log
plaintext, and assert a **non-zero row count** alongside its predicate. Do not keep it
in `scripts/` — precedent is `docs/OPS-tenant-reset-2026-08-11.md`: temporary file, run,
delete, record.

### 3. Tenant creation by script

`scripts/seed-keefe.ts` is 50 lines, and smaller work than it looks: the owner email is
**already** parameterised at `:13` (`process.env.SEED_OWNER_EMAIL` with a fallback).
Only `TENANT_NAME`, `TENANT_SLUG` and `OWNER_DISPLAY_NAME` are hardcoded (`:4-6`).
Parameterise those three. That is the entire onboarding story for this version.

**Slug validation is required, and not for tidiness.** The weekly backup object key is
`backups/weekly/${stamp}/${t.slug}.ged`, so an unvalidated slug is a path-traversal
primitive into the backup bucket. Lowercase, `[a-z0-9-]`, 3–40, no leading/trailing/
doubled hyphens. **Slugs are immutable** — renaming re-keys future backups and orphans
prior ones under a name nothing maps back to a tenant.

`tenant.created_by` has never been written by anything. Write it here.

**Two hazards, both verified, both cheap to avoid:**
- `person.ts:147-156` has a read-before-write guard that throws if you are already
  linked — so the gap is narrower than "no guard", and exactly this: **when no membership
  row exists at all**, the select returns undefined, the guard's optional chain is falsy,
  and the update matches zero rows with nothing raised. Create the tenant and the CURATOR
  membership *before* the first person, or person #1 links to nobody, silently.
- `person/new/gate.ts` refuses standalone creation when a tenant holds a live person,
  with an empty-tenant carve-out. Do not lean on the carve-out — it re-opens whenever a
  tree's people are all soft-deleted. The script should call `_createPerson` directly
  inside its own transaction, the same bypass `resolvePerson` already uses.

### 4. Membership enforcement

**HELD 2026-08-14 — see `docs/FOLLOWUPS-held-decisions.md`.**
Decision 0 shipped, which moved this from essential to defence-in-depth; the
open question is whether that is worth 706 test call sites now.

**Sized by Decision 0. Do not start this until that is answered.**

**Prerequisite — the migration path has never actually been exercised.** This is the only
piece here that needs a migration (`0013`, `CREATE FUNCTION`). The runbook's false
`proxy.rlwy.net` claim was corrected on 2026-08-13 and a working form found — graft the
host and port from `DATABASE_URL` onto `MIGRATIONS_DATABASE_URL` — but the only
production connection to date was a **read-only** check that read
`drizzle.__drizzle_migrations`. `scripts/migrate.ts` itself has not been run against
production. Migrations are manual, deploying does not migrate, and the last ordering
mistake took the site down.

```
npx tsx scripts/migrate.ts      # then run it a second time; a no-op proves it recorded itself
```

Today the RLS policy is `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`
with **no membership predicate** (`drizzle/0001_rls.sql:19`), and `withTenant`
(`tenant.ts:10`) sets that GUC from whatever its caller passes. Nothing verifies the
caller may have that tenant. It is safe today only because every account has exactly one
membership.

**What this is not.** It is *not* "the database refuses." `app.tenant_id` is a
placeholder GUC, therefore `USERSET`, so `app_rw` can bypass any function with
`SET LOCAL app.tenant_id = '…'` — demonstrated, along with three failed mitigations.
`app_rw` also holds write access to `membership` (required by `invites.ts:218`), so it
could mint its own row and pass the check legitimately. This is **weaker than the two
precedents usually cited for it** — `membership_linked_person_unique` and the
`family_union` CHECK are constraints the app role cannot drop. Say so plainly; a control
described as stronger than it is will be trusted further than it deserves.

**What it is:** three layers, each accurate about its own reach.

1. **A SQL function taking a reason**, each with its own verifiable proof —
   `membership` (a row for this user and tenant) and `invite` (the row is unconsumed,
   unrevoked, unexpired). `SECURITY INVOKER` — `DEFINER` buys nothing here, since
   `membership` has no RLS and `app_rw` already reads it, while costing a
   superuser-owned RLS-bypassing entry point. Body **schema-qualified** *and* declared
   `SET search_path = pg_catalog, public`; an unqualified body is defeated by a temp
   table, demonstrated live. `set_config(…, true)` — `is_local` is load-bearing on a
   shared pool. Raise a custom SQLSTATE so the app maps every failure to one canonical
   message; "not a member" and "no such tenant" must be indistinguishable.

   The invite path stops being an exception under this shape: `loadUsableInvite` already
   holds the row, so the database re-checks the same three conditions independently and
   `invites.ts:136-137`'s asserted comment becomes a verified one.

2. **A typed grant at the TypeScript boundary** — `withTenant(grant, fn)`, with exactly
   one producer per variant. This union *does* hold, unlike the role-branching one the
   old spec proposed: there is no boolean to get wrong, you either have a grant object
   or you cannot call the function. This is the layer that reaches the nine pages, at
   compile time.

3. **The grep as data**, in `tests/import-boundary.test.ts` beside `DB_CLIENT_ALLOWLIST`
   (which already enforces its list by exact array equality): no file outside
   `src/lib/db/tenant.ts` may contain `app.tenant_id`, and `withTenantUnchecked`'s caller
   set is an exact-equality array.

**Exceptions, enumerated.** `exportTenantGedcom` (`export.ts:186`) is called by the
Sunday cron on the app pool with no user — a **permanent** second entry point, not
something a later step closes. `fixtures/sullivan.ts:45` creates its own tenant.
`invites/repo.ts:138` `listWhere` drops the user id its callers hold.

**The test cost is the real cost:** 17 `withTenant` call sites in `src/` and `scripts/`,
and **706 in `tests/`**. Do not keep a `(tenantId, fn)` overload "for tests" — that ships
the documented bypass inside the module implementing the control. Export
`withTenantUnchecked(tenantId, fn, reason)` and allowlist it.

**Instrumentation goes in `withTenant`, not in the resolver** — it is the one place all
seventeen sites pass through, and none of the nine pages call the resolver.

## Explicitly cut

- **The operator/break-glass type layer.** It served tenants that will not exist. It
  would have added two tables, a grant list hand-maintained across four places where
  missing one silently re-opens UPDATE on an audit log, and a new principal handed to
  every existing permission check — structurally the same shape as the one defect this
  repo's own fixing wave introduced.
- **URL scoping to `/t/<slug>`.** Cut **conditionally on Decision 0** — it is only safe
  while an account cannot hold two memberships, which nothing currently guarantees. This
  also removes the `error.tsx` prerequisite, the typed-route cutover, the reserved-word
  denylist, and the client-transport question across 19 components. If Decision 0 goes
  the third way, this cut is void.
- **`app_user.email_verified_at`.** Its first consumer was an invite gate in a signup
  flow that is not being built. Its stated urgency evaporated when `9269ff0` closed the
  Google hole.
- **Public/legal surface, deletion, export, billing hooks, per-tenant backups.**

## Open questions

1. **Undo's role boundary (0b).** `undoRevisionAction` has no role check and
   `submitUndo` is independently reachable, while `/app/activity` is curator-only and
   `details/page.tsx` hands members a live `revisionId`. Under "members may do anything
   in the tree," the consistent reading is that undo is a **member capability and the
   page gate is wrong** — which also closes D8 (a member cannot currently undo their own
   mistake). The alternative is that reading the whole tree's audit log is a curator
   thing even where undoing your own recent edit is not. **Needs a decision; the answer
   determines whether this is a fix or a relaxation.**
2. **Phone `defaultCountry`.** Still hardcoded `'US'` (`contact-crypto.ts:90`). No longer
   urgent — `c2b3722` made unparseable numbers save as-is rather than be refused, so it
   is decoupled from the hash. An untimed product question.
3. **Does anything need the contact re-hash script at all?** Depends on the row count at
   the time — run the command in §2.

## Verification

Commands, not claims.

```
npm test                                    # currently 936 across 85 files
npx tsc --noEmit
npm run lint                                # 1 known warning in tests/rls-isolation.test.ts; 0 errors is the bar
git rev-list --count main..<each branch>    # catches unmerged work no doc records
railway deployment list --service web --limit 1 --json    # deployed SHA vs origin/main
```

**The failure mode to defend against**, catalogued six times on a single branch in
`docs/GATE-contacts.md` and four more times on 2026-08-13: *an assertion that cannot see
the violation it claims to catch.* Every verification script must assert a **positive
control** — a row it knows exists must come back — before believing any negative result.
RLS returns silence, not an error: a query on the app pool outside `withTenant` matches
nothing and throws nothing.
