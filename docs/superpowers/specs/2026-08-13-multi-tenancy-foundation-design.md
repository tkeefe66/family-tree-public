# Multi-tenancy foundation — design

> **SUPERSEDED 2026-08-14** by `2026-08-14-multi-tree-small-version-design.md`.
> The self-serve product this specced is not being built. Kept for its reasoning
> and its dated corrections, both of which the successor relies on; its Parts are
> no longer the plan. Four findings from the reviews that followed it are recorded
> in the successor rather than here: "the database refuses" is false (`app.tenant_id`
> is a placeholder GUC, so `SET LOCAL` bypasses any function); Release 0's gate 4 is
> unreachable while `contact_method` holds zero rows; the operator type layer is cut;
> and `exportTenantGedcom` is a permanent second entry point, not a temporary
> exception.

**Date:** 2026-08-13
**Status:** Draft for review. No implementation until approved.
**Branch:** `multi-tenancy`
**Covers:** Steps 1–3 of the multi-tenancy sequence, plus Release 0 (unblocking the
migration path). Steps 4–11 are named only to fix their boundaries.
**Revision:** Second draft. Rewritten after five independent reviews, three of which
falsified load-bearing claims in the first draft. Corrections are marked ⚠ where the
first draft said something untrue, so reviewers who read it are not misled twice.

## Why this exists

The app is multi-tenant in its database and single-tenant in its product. Nothing
reachable from a browser creates a tenant, and every page and action resolves the tenant
as `memberships[0]` — the user's oldest membership.

The goal is a self-serve product: anyone signed in can create a tree at `/t/<slug>`,
invite relatives into it, and never see another family's data. This spec covers only the
part where **delay is expensive** — changes that are cheap while one tenant exists and
harder or impossible afterwards.

## Production facts

Verified 2026-08-13 against the live database. These change several conclusions and are
recorded so nobody re-derives them.

| Fact | Value |
|---|---|
| Deployed commit | `b6e8264`, migrations applied through `0012` |
| `tenant` rows | 1 (`Keefe Family` / `keefe`) |
| `app_user` rows | 2 — one with **1** membership, one with **0** |
| `contact_method` rows | **0** |
| `revision` rows | 60 — **0 redacted, 0 for `contact_method`** |
| Installed extensions | `plpgsql` only — **`pgcrypto` is absent** |
| `MIGRATIONS_DATABASE_URL` | `postgres@postgres.railway.internal:5432` — **internal-only** |

## Decisions already fixed

| Decision | Choice |
|---|---|
| Product shape | Self-serve. Anyone signed in may create a tree. |
| Cross-tree identity | Hard silos for v1. |
| Tenant in the URL | `/t/<slug>/…`, user-picked, globally unique. |
| Operator access | Break-glass: time-limited, reason required, logged. Log is operator-only. |
| Onboarding | Name the tree, then "tell us about you" → person #1, linked membership. |
| Abuse controls | Per-tenant caps and email verification before sending invites. |
| Public/legal surface | Launch blocker. |
| Billing | Out of scope; leave hooks. |

---

## Release 0 — unblock the migration path

**Nothing in this spec can ship until this is done.** `docs/runbooks/production-migrations.md`
used to state that the migration credential "points at `postgres@…proxy.rlwy.net`: the
superuser role, over Railway's **public TCP proxy**, which is reachable from a laptop." It
does not — it points at `postgres.railway.internal:5432`, which resolves nowhere
off-platform, so the documented procedure died at step 3 on `ENOTFOUND`. **The runbook was
corrected on 2026-08-13** (items 1 and 2 below are now closed); the remaining gates are 3
and 4.

1. ✅ **Done 2026-08-13.** A working path exists and needs no new variable: graft the host
   and port from `DATABASE_URL` (public TCP proxy) onto `MIGRATIONS_DATABASE_URL` (owner
   credentials), which is what `docs/runbooks/restore-drill.md:57-71` already does for the
   drill. Verified from a laptop — connects as `postgres`, reads
   `drizzle.__drizzle_migrations` = 13 rows (`0000`–`0012`), i.e. **zero pending against the
   current schema**. `railway ssh --service backup` remains unreliable: the container shows
   `Completed` between cron fires. Note `railway run` executes **locally** with the
   service's variables injected, so it does not sidestep the internal hostname.
2. ✅ **Done 2026-08-13.** `docs/runbooks/production-migrations.md` corrected — the false
   `proxy.rlwy.net` claim, the "Getting the URL" recipe, and step 3 of the procedure all
   replaced with the rewriting form. `README.md`'s copy of the same snippet too.
3. **Gate:** `scripts/migrate.ts` runs against production and reports zero pending. *Not yet
   run — step 1's verification was a read-only connectivity check, not the migrator.*
4. Run a **real-data restore drill** with a seeded contact under
   `DRILL_OBJECT_PREFIX=backups/drill-scratch/`. Check 3 (contact decrypt) has passed
   vacuously on every run since 2026-08-05 — it has never proven `CONTACT_ENCRYPTION_KEY`
   round-trips against production-shaped data, and it is the only check that would catch
   a crypto regression. **Gate:** Check 3 passes non-vacuously.

---

## Part 0 — Fix the Google account-creation hole

**New in this draft. This is a live defect in shipped code, and Part 2 depends on it.**

`src/lib/auth/google.ts:150-156` documents the rule: *"An unverified email must never
silently take over an existing account — that's an account-takeover vector."* Branch 2
enforces it at `:165`. **Branch 3 — the create branch at `:176-185` — does not check
`identity.emailVerified` at all.**

Attack: obtain a Google token asserting `victim@example.com` with `email_verified: false`;
branch 3 creates an `app_user` for that address carrying the attacker's `google_sub`. The
tree owner later invites that address; `acceptInvite` resolves the account **by email**
(`src/lib/actions/invites.ts:148`) and attaches the membership to the attacker's row. The
attacker signs in via branch 1 (sub match) and holds the relative's place. `magic.ts:67`'s
`ON CONFLICT (email) DO UPDATE` means the victim's own sign-in lands on that same row.

Account creation is already reachable in production. Fix: branch 3 refuses when
`!identity.emailVerified`, with the same error shape as branch 2. Ships before Part 2,
because Part 2's backfill would otherwise stamp "verified" on precisely these rows.

---

## Part 1 — Contact hash derivation

### The problem

`src/lib/crypto/contact-crypto.ts:29-31` (`derive`) uses an empty salt and an info string
carrying no tenant, so `hashContactValue(normalized)` (`:96-98`) is a **global HMAC**: the
same value in two trees yields a byte-identical `value_hash`, and `src/lib/db/schema.ts:286`
indexes `(tenant_id, value_hash)` as `contact_tenant_hash_idx`.

**Threat, stated accurately.** An adversary with database read access alone gets *set
intersection* — which contacts two trees share, plus frequency analysis. They cannot test
a chosen number, because HMAC without the key is not computable. The stronger form: an
adversary with DB read **plus ordinary app write in any one tenant** adds a number through
the UI, reads its hash, and greps every tenant for it — a full membership oracle with no
key. The operator role in Part 4 is exactly such a principal.

⚠ **The first draft's urgency argument was false.** It claimed `contactRepo.update` writes
hashes into `revision`, making them immortal. It does hand both hashes to `recordRevisions`
(`src/lib/db/repos/contacts.ts:137-138` — the only place in the codebase that does) — but
the same call passes `redact: true` (`:139`), and `src/lib/db/revisions.ts:34-36` writes
`old_value`/`new_value` as `null` and `redacted = true` whenever it is set. Only the field
*name* (`value_hash`) reaches the row. Production confirms it: 0 redacted rows, 0
`contact_method` revisions. **No hash has ever been written to `revision`.**

*(Line references corrected 2026-08-13: this cited `contacts.ts:99-100` and `:101`, which
are inside `update`'s doc comment, not the call.)* Note what the argument therefore rests
on: `redact: true` at that one call site is the **only** thing keeping hashes out of an
append-only table. Any new writer of `contact_method` revisions that omits it makes hashes
immortal for real, and nothing enforces it — `redact` defaults to `false`
(`revisions.ts:36`).

The real persistence vector is backups: `scripts/backup-nightly.ts:83` dumps the whole
database nightly with 30-day retention. Re-hashing the live table retracts every global
hash the system holds *after that window rolls*.

**And `contact_method` is empty in production.** The re-hash is a no-op over zero rows
today. That does not weaken the case; it strengthens it — this is free right now and stops
being free the first time anyone saves a phone number.

### Design — one fork, not two

⚠ The first draft justified a stored random salt over the tenant id on the grounds that "a
UUID is not secret." That reasoning is wrong: HKDF domain separation requires the
differentiator to be **distinct**, not secret. RFC 5869 puts public context in `info`
precisely for this. So the choice collapses to a single question — is the salt going to be
*destroyed*?

**Option A (recommended): tenant id in `info`.**
```ts
hkdfSync('sha256', masterKey(), Buffer.alloc(0), Buffer.from(`contact-hash|${tenantId}`), 32)
```
No new column, no backfill, no key material that can be lost, no migration ordering
hazard. Cryptographically identical strength for this threat.

**Option B: stored per-tenant random salt**, required only if crypto-shredding is adopted.

### Crypto-shredding: recommendation reversed to *defer*

⚠ The first draft recommended extending the salt to the encryption key so tree deletion
becomes one `UPDATE`. Four reviewers independently refuted it:

1. **It doesn't achieve deletion.** The salt sits in the same nightly `pg_dump` as the
   ciphertext, under one `BACKUP_ENCRYPTION_KEY`, for 30 days — and the drill database is
   a persistent restored copy nobody wipes. "Permanently undecryptable" is false on day 1.
2. **It isn't additive-only**, violating this spec's own constraint. Rewriting ciphertext
   under new keys means a code revert cannot decrypt anything. It needs a three-release
   dual-read migration, not the one-step rewrite proposed.
3. **It installs an unaudited kill switch on the least-privileged role.** `tenant` carries
   no RLS and `app_rw` holds blanket UPDATE (`bootstrap-db.ts:19,31`), so one stray
   `UPDATE tenant SET contact_key_salt = …` irreversibly destroys every contact for any
   named tenant, with no trigger and no audit row.
4. **It solves one data class.** Names, stories, media, `contact_access` and `revision`
   remain undeletable by the web process regardless.

⚠ The first draft also asserted `revision` "refuses DELETE for everyone including the
database owner." A row-level `BEFORE DELETE` trigger does not fire on `TRUNCATE`, and the
owner can drop the trigger. The web role cannot delete; the owner can. Step 7's privileged
purge was never architecturally blocked — it is blocked *for `app_rw`*, deliberately.

**Decision: adopt Option A now. Defer crypto-shredding to land with step 9**, where backup
retention is actually decided.

### Migration

⚠ `gen_random_bytes` is pgcrypto and **pgcrypto is not installed**. The first draft's
migration would have failed on execution. Under Option A no column is needed at all, which
removes the problem entirely.

### The re-hash script

Zero rows today, so this is a proving run. It must:

- **Run as superuser.** `contact_method` has `FORCE ROW LEVEL SECURITY`, so the app role
  sees one tenant per `set_config` and a naive scan returns nothing — a vacuous pass, the
  failure family this repo has catalogued six instances of.
- **Bypass `contactRepo.update`.** Going through the repo writes one `revision` row per
  contact, rendered in Activity as "contact updated" with Undo disabled, attributed to
  nobody, and undeletable. Raw `UPDATE contact_method SET value_hash = $1 WHERE id = $2` —
  no `updated_at` bump.
- **Never log plaintext.** It holds every contact value in memory; `contact-crypto.ts:16-23`
  documents why an error message reaching `console.error` is a leak. Report row ids only.
- **Assert the target database** before writing, in the style of
  `assertDumpingTheRightDatabase`.
- **Be compare-then-write**, so it is idempotent and resumable.
- **Not live in `scripts/`.** `docs/OPS-tenant-reset-2026-08-11.md` sets the precedent:
  temporary file, run, delete, record in `docs/OPS-*.md`. `.dockerignore` ships `scripts/`
  onto the `backup` image, which holds both the encryption key and the superuser URL.

⚠ The first draft's verification ("every `value_hash` changed") contradicted its own
idempotency requirement. Correct predicate: `hashContactValue(tenantId, decrypt(row)) ===
row.value_hash` for every row, plus unchanged `count(*)`, unchanged `max(updated_at)`, and
unchanged `revision` count.

**A half-finished run is safe.** Stated precisely, because Part 1 leans on it:

- **No query anywhere reads `value_hash`.** Zero SELECTs, filters, joins or comparisons on
  the column in `src/` or `scripts/` — so there is no dedupe, lookup or uniqueness check to
  break, and `contact_tenant_hash_idx` (`schema.ts:286`) is a **non-unique** index that
  nothing consults (`labels.ts:90-92` records the same conclusion).
- **It is nonetheless *written* in three places**, and "nothing reads it" must not be
  mistaken for "nothing touches it": `contactRepo.add` (`repos/contacts.ts:82`) and
  `contactRepo.update` (`:130`) compute it into the row, and `update` additionally passes
  the before/after pair to `recordRevisions` (`:137-138`) — where `redact: true` (`:139`)
  is the only reason it does not land in the append-only `revision` table. Any re-hash must
  therefore go **around** `contactRepo.update`, as required above, not merely avoid reads.
- Undo already excludes `contact_method` outright (`undo.ts:620-622` refuses both the table
  and any redacted revision), so a mixed table cannot be half-reverted by a user.

A mixed table is invisible to the app. Do not roll back; fix and re-run.

### `defaultCountry` — ⚠ decoupled from this pass, 2026-08-13

**This section previously said: "In an Irish-American tree that rejects Irish local
numbers. This is the only cheap moment." Both halves are now false**, overtaken by
`c2b3722` on this branch.

`normalizePhoneE164` (`src/lib/crypto/contact-crypto.ts:90-94`) still hardcodes `'US'`, but
it **refuses nothing**: unrecognised input is stored as the trimmed raw string, so Irish and
UK local numbers save fine. `PhoneNumberError` no longer exists.

The planning consequence changes with it. The old argument assumed every stored phone was
canonical, so one decrypt-and-rehash could reinterpret them all. It cannot — an
unrecognised number never reaches canonicalisation and hashes on its raw text, exactly as
`ADDRESS` does. Changing `defaultCountry` reinterprets only the *recognised-but-ambiguous*
subset; verbatim rows are unaffected by it and already carry the two-spellings-two-hashes
cost.

So: the re-hash pass remains the cheap moment for the **tenant-scoped HKDF** change above,
and `defaultCountry` is an independent product decision that can be settled whenever. It
is no longer a reason to hurry Part 1. See `docs/DEFERRALS-single-user.md` D20 and
`docs/GATE-contacts.md:596-633`.

---

## Part 2 — `app_user.email_verified_at`

⚠ The first draft claimed every existing account "already proved control of its email
address at creation… sound by construction, not an assumption." Part 0 shows it is an
assumption and it is false for Google branch 3.

Add `app_user.email_verified_at timestamptz`. Backfill **conditionally** —
`WHERE google_sub IS NULL OR <verified at creation>` — after Part 0 lands. Do **not** give
the column a `DEFAULT now()`: a default meaning "verified" outlives its truth the moment
signup opens.

**Backfill again after deploy.** Migrate-then-deploy is mandatory (below), so any row
created in that window is written by old code that doesn't set the column and is missed by
a backfill that already ran. Re-run it, idempotently, as a post-deploy gate.

---

## Part 3 — Slug policy

`tenant.slug` already exists (`schema.ts:79`) and nothing reads it. This is policy, not
schema.

Lowercase, `[a-z0-9-]`, 3–40 chars, no leading/trailing/doubled hyphens. Reserved: `t`,
`api`, `login`, `invite`, `account`, `new`, `admin`, `app`, `tree`, `person`, `union`,
`members`, `invites`, plus profanity and impersonation denylists. One exported constant,
with a test asserting every current top-level route name appears in it.

**Charset validation is load-bearing for object-key safety, not only stability.** The
weekly backup key is `backups/weekly/${stamp}/${t.slug}.ged` — an unvalidated slug is a
path-traversal primitive into the backup bucket.

**Slugs are immutable in v1**, because renaming re-keys future backups and orphans prior
ones under a name nothing maps back to a tenant.

**Enforcement point:** nothing can write a slug until step 6 exists, so this constant is
decoration unless step 6 and every hand-run script consume it. Say so in step 6's spec.

**Path, not subdomain:** `src/proxy.ts` forces one canonical host because the two-host
split broke Google OAuth state cookies, and the session cookie sets no `domain`. Recorded
so it is not rediscovered.

---

## Part 4 — Authorization shape

⚠ **The first draft's central claim was disproven by compilation.** It asserted that a
`TenantGrant` discriminated union means "every consumer that branches on role is forced by
the compiler to state what it does for an operator." Compiled against this repo's
`--strict` config, the natural guard shape:

```ts
if (ctx.grant.via === 'membership' && ctx.grant.role !== 'CURATOR') throw new Error(…)
return 'DELETED'   // an operator reaches here
```

**compiles clean.** The union forces *narrowing*, not *handling*. TypeScript has no
exhaustiveness flag. A developer writes the natural `&&`, gets a green build, and has
silently granted the operator curator-equivalent access — the exact outcome the type was
supposed to prevent.

### Corrected design: a capability layer, not a bare union

Consumers must not branch on the grant at all. They call named predicates, each
implemented once with an exhaustive `switch` and an `assertNever` default, so a new grant
variant is a compile error in exactly one place per capability:

```ts
export function canRemoveMember(grant: TenantGrant): boolean {
  switch (grant.via) {
    case 'membership': return grant.role === 'CURATOR'
    case 'operator':   throw new OperatorNotImplemented()
    default:           return assertNever(grant)
  }
}
```

**`TenantGrant` must live in a neutral module** (`src/lib/domain/`), not
`src/lib/actions/context.ts`: `tests/import-boundary.test.ts:334` forbids `src/lib/db/**`
from importing `src/lib/actions/**`, and its specifier regex catches `import type` too.

⚠ **The first draft's consumer list was wrong.** Three of the five named sites don't take
`MemberCtx` at all — `repos/contacts.ts:149` (`reveal`), `contact-permissions.ts`, and
`story-permissions.ts` take `ContactViewer`/`StoryViewer`, structural types carrying a bare
role. The union collapses at two adapter functions: `viewerFromCtx`
(`src/lib/actions/contacts.ts:17`) and `_assertMayEditStory`
(`src/lib/actions/story.ts:22`). Beyond those, the real consumers of `ctx.role` are
`invites.ts:270,289`, `members.ts:34,104`, and — omitted entirely —
**`src/app/(authed)/invites/page.tsx:66`, the one place in the codebase that hand-builds a
`MemberCtx`**. The viewer types should carry the grant too, since Part 4 is already changing
this layer. *(Line references corrected 2026-08-13; the first list cited the adapters' body
lines and closing braces rather than their declarations, and named `contacts.ts` twice.)*

**Also omitted: five role reads in pages**, which no `MemberCtx` change reaches because they
read `memberships[0].role` directly — `layout.tsx:14` (nav), `members/page.tsx:33`,
`app/activity/page.tsx:61` (the `notFound()` guard), and `person/[id]/details/page.tsx:51,76`
(which hand-build a `ContactViewer` and a `StoryViewer`). Any grant model has to reach these
or the capability layer will be authoritative for actions and advisory for pages.

### Table grants

⚠ New tables inherit `GRANT SELECT, INSERT, UPDATE` to `app_rw` from
`bootstrap-db.ts:19`. The first draft's "owned outside RLS" would have shipped a
break-glass grant table writable by the web process from birth. Required:
`REVOKE ALL ON operator_grant FROM app_rw`; `operator_access_log` at `INSERT, SELECT` only.

**A new append-only table means four files, not one.** `bootstrap-db.ts:37-40`'s re-revoke
block, `src/lib/backup/append-only-grants.ts`'s `APPEND_ONLY_TABLES`, and
`docs/runbooks/restore-drill.md`'s two post-restore snippets all hardcode
`revision`/`contact_access`. Miss one and every bootstrap and every restore silently hands
`app_rw` UPDATE on the operator audit log. Make the list a shared constant with a test.

**Do not add operator tables to `DOMAIN_TABLES`** — they have no `tenant_id`, and
`restore-drill.md`'s 2026-08-13 entry records a drill failing for exactly this reason when
a branch's `DOMAIN_TABLES` outran production's migrations.

**Deferred to step 8:** how the operator authenticates. The same magic link everyone gets
is a single-factor door to every tenant.

---

## Part 5 — Membership enforcement

⚠ **Restructured.** The first draft diagnosed the problem correctly — the RLS policy is
`tenant_id = current_setting('app.tenant_id')` with no membership predicate, so whoever
sets the GUC picks the tenant — and then answered it entirely in application code, guarded
by a test walking `'use server'` files. Two reviewers independently showed that fails:

- **The guard misses every read.** **Nine** `withTenant` calls live in **pages**, which are
  not `'use server'` files, all resolving `memberships[0]` *(count corrected from "Ten"
  2026-08-13; `grep -rn 'withTenant(' src/app` returns 9, one each in `tree`, `app/activity`,
  `person/new`, `person/[id]`, `person/[id]/details`, `person/[id]/invite`,
  `person/[id]/married-name`, `person/[id]/add/[relation]`, `union/[id]`)*. Writes would be
  checked; reads
  would be structurally unchecked, permanently, with a test that never notices — at the
  precise moment step 4 replaces an unguessable UUID with a published, user-chosen slug.
  `/t/smith-family/tree` would render another family's tree to any signed-in stranger.
- **The guard cannot do what was claimed.** 21 of 23 actions take `(prevState, FormData)`.
  No static rule distinguishes reading `formData.get('tenantId')` from ignoring it, and no
  signature will ever "name a tenant." The rule degenerates to a grep that passes for a
  file that reads the value and discards it.

### Corrected design: the database refuses

Replace the bare `set_config` in `withTenant` (`src/lib/db/tenant.ts:10`) with a
`SECURITY DEFINER` function taking **both** the user and the tenant, which verifies a
`membership` row and raises if absent before setting the GUCs. One check per transaction,
not per row.

This converts *"every caller must remember `requireMemberFor`"* into *"the database
refuses"* — covering pages, route handlers, scripts, and code written in two years, for
free. It is the trade this repo has already made twice with the reasoning written down:
`membership_linked_person_unique` (`schema.ts:110-119`: *"an application-level guard is
bypassable by any future writer, so the invariant belongs at the storage layer"*) and the
`family_union` CHECK in `0003_graph_integrity.sql`.

`requireMemberFor(tenantId)` remains, as the app-level producer of a `TenantGrant` and the
source of good error messages. The guard test becomes a backstop rather than the design's
load-bearing half.

**Enumerated exceptions**, each requiring an explicit allowlist entry with its rationale
inline:

| Caller | Tenant source | Why |
|---|---|---|
| `invites.ts:138,161` | invite row | Visitor has no session; `:192-197` explains why taking a ctx would be the hole |
| `fixtures/sullivan.ts:45` | self-created | Test fixture |
| `src/lib/gedcom/export.ts:186` | bare parameter | **Currently an unauthenticated tenant-dump primitive.** Must take a grant before step 7 adds a route *(path prefix added 2026-08-13 — the bare `gedcom/export.ts` does not exist)* |

### The client transport, specified

⚠ The first draft rejected option A partly for requiring prop-threading at 19 sites, then
never said how the tenant reaches the client under its own choice — which needs a value at
those same 19 sites. That was unfair to option A and left the largest chunk of work
unestimated.

With the database enforcing membership, the transport is no longer a security boundary,
only correctness. **Decision: a React context provider** established in the authed layout,
consumed by client components, rather than 19 new props. The hidden field remains for
form-based actions; the provider removes the threading.

### Other corrections

⚠ **"Provable no-op" is false for two live cases.** Production holds an account with
**zero** memberships — `memberships[0]` is `undefined`, and there is no tenant to pass. And
any request missing the hidden field throws where it previously succeeded, so forms
rendered before the deploy and submitted after will fail. Both must be enumerated and
tested; the second argues for shipping Part 5 in its own deploy.

⚠ **A safety argument was wrong.** The first draft said "`withTenant` sets the GUC from the
resolved grant, never from the input." A membership row found by `(userId, tenantId)` has
`tenant_id = tenantId` by definition — the resolved id *is* the input id. That sentence
describes a filtering step that does not exist and must be deleted. The membership
predicate is the whole argument.

**No `error.tsx`, `not-found.tsx`, or `global-error.tsx` exists anywhere in `src/app`.**
`requireMemberFor` throwing surfaces through `wrapAction` in an action, but a page for a
tenant you don't belong to renders Next's generic 500. Required before step 4.

**Both failure modes must be indistinguishable** — "not a member" and "no such tenant" —
matching `DEAD_TOKEN` (`invites.ts:107`) and the contact-denial message. Otherwise
`requireMemberFor` is a tenant-existence oracle once slugs are the identifier.

**Ship the proof, not the assertion.** Inside `requireMemberFor`, compute the legacy answer
too and emit `{actorId, tenantRequested, tenantResolved, legacyPrimary, agree}`. The no-op
claim becomes falsifiable: zero `agree: false` over a week, with a non-zero total line
count proving the instrumentation ran. Remove one release later.

---

## Migrations, ordering and rollback

No down migrations by policy, so every change is additive-only and the only rollback is
"revert the code, leave the columns."

⚠ **The first draft claimed both orderings are safe. Refuted for column additions.** Drizzle
names every column in `select()`, so deploying before migrating means `passwordLogin` and
the session path query a column that doesn't exist — **login breaks, not a feature**. That
is the 2026-08-11 outage shape. **Migrate first, always.**

| Change | Migrate→deploy | Deploy→migrate |
|---|---|---|
| `email_verified_at` | Safe | **Total outage** |
| Operator tables | Safe | Safe (nothing queries them yet) |
| Re-hash script | Safe either way — nothing reads `value_hash` | Same |
| Parts 0, 4, 5 | No schema | No schema |

## Testing

- **Part 0:** branch 3 refuses an unverified email; the pre-registration chain is asserted
  end-to-end as a regression test.
- **Crypto:** same value in two tenants yields different hashes; every row decrypts after
  re-hash; the script is idempotent and its verification is compare-based.
- **Slug:** reserved words rejected; every top-level route name is in the list (drift
  guard); path-traversal shapes rejected.
- **Capabilities:** a new grant variant is a compile error at every `assertNever`. Asserted
  by a type-level test, since — as established above — a bare union proves nothing.
- **Membership enforcement:** the SQL function raises for a non-member; both failure modes
  are indistinguishable; a user with two memberships resolves to the requested tenant.
  `tests/actions-context.test.ts`'s `'multiple memberships resolve to the primary'` is
  **rewritten to assert the opposite**, not deleted.
- **Guard test:** with its positive control, and `DB_CLIENT_ALLOWLIST`'s exact-equality
  assertion (`import-boundary.test.ts:312-315`) updated for any new file.

Full suite (**933 tests in 85 files**, measured 2026-08-13 at `170b84b` — this spec said
836 and the README said 743; both were stale, and the README is now corrected),
`tsc --noEmit`, and lint green.

## Deployment

Five releases, each gated.

0. **Unblock** — migration path fixed, runbook corrected, non-vacuous restore drill.
1. **Migration only, no deploy** — `email_verified_at`, operator tables with explicit
   revokes, append-only list extended in all four places. Gate: second `migrate.ts` run is
   a no-op; grants verified by query.
2. **Parts 0, 1, 2, 4 code.** Gate: deployed SHA matches; both accounts walked, including
   the zero-membership one; backfill re-run.
3. **The one-shot re-hash** — dry-run, apply, verify, delete, record in `docs/OPS-*.md`.
4. **Part 5 alone**, no schema in the same push so the revert is code-only. Gate: a week
   of `agree: false` = 0 with non-zero volume. Then remove the shadow-compare.

## Open questions

1. **Confirm Option A** (tenant id in `info`, no new column) and the deferral of
   crypto-shredding to step 9.
2. **Part 0 urgency** — fix immediately as its own change, or bundle with this spec?
3. ~~**`defaultCountry` for phone normalization** — settle inside Part 1's re-hash pass.~~
   **Withdrawn as an open question for this spec, 2026-08-13.** Since `c2b3722` nothing is
   rejected, so it is no longer coupled to the re-hash and no longer urgent — see
   "`defaultCountry` — decoupled from this pass" above. It stays open as a product question
   (should a tree pick its own country?) with no deadline attached.

## Companion document

`docs/DEFERRALS-single-user.md` registers every deferral in this repo resting on "nobody
else has an account yet." Twenty were recorded; **an audit on 2026-08-13 found two of them
already fixed** (D15, invite-email HTML escaping, fixed six days earlier in `6c2f9a2`; D20,
phone rejection, fixed the same day in `c2b3722`), one overstated (D18), and six carrying
wrong or fabricated evidence. Eighteen stand.

⚠ The sentence that stood here named "unescaped invite-email HTML" first among the
step-11 blockers. **It was already fixed.** The real ones: no role check on graph mutations
(D1), undo reachable by any member (D2), password-set with no current-password proof (D3),
victim-keyed auth rate limits (D17). These expire on the second **user**, not the second
tenant.

## Sequence context

4. URL scoping — single cutover, typed routes, `error.tsx` prerequisite.
5. Abuse floor — `requestMagicLink` mails any address on demand today.
6. Tree creation and onboarding. Also owns curator bootstrap: there is no way to create a
   curator except by seeding, and a self-serve tenant has no seed step.
7. Data rights — needs its own export format; GEDCOM excludes contacts, stories and media,
   and has no import parser.
8. Break-glass UI and logging.
9. Backup/restore multi-tenancy, including the retention answer crypto-shredding needs.
10. Public and legal surface — parallelisable from day one.
11. Open signup — gated on `docs/DEFERRALS-single-user.md`.
