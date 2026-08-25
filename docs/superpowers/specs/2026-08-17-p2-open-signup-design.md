# P2 — open signup

**Date:** 2026-08-17
**Branch:** not yet cut
**Depends on:** `2026-08-17-p1-tenant-in-the-url-design.md` — a registrant who also
holds an invite has two memberships on their first day, which is the exact state
P1 exists to make representable.
**Prerequisite for:** `2026-08-17-admin-panel-design.md`
**Supersedes:** the "Signup | None. No public registration" row of
`2026-08-14-multi-tree-small-version-design.md`.

**This document carries no status claims.** Every gate is a re-runnable command.

## 1. Scope

In: an account anyone can create, a verified-email gate before a tree can exist,
in-app tenant creation, an auto-derived slug, a consent record, creation quotas, a
tenant dimension on the rate limiter, and the MEMBER wording fix.

Out, and each is larger than this spec: consent/takedown/DSAR as a product
(`admin-panel-design.md` §13.1), email deliverability and per-tenant senders
(§13.3), self-serve deletion (§13.6), session and magic-link pruning (§13.7), media
tenant keying (§13.8), per-tenant restore (§13.9). **Opening signup without §13.1
scheduled is the decision this spec is least comfortable with**, and it is recorded
here rather than left implicit: a family tree is a database of third parties who
never signed up, and public registration makes that a controller relationship at
scale.

## 2. Verification is a stored fact, not an inference

Today verification exists only as a *decision input*: `google.ts` computes
`emailVerified` from the ID token and uses it to allow or refuse linking
(`:184-192`), then discards it. Nothing on `app_user` records that an address was
ever proved.

Add `app_user.email_verified_at timestamptz null`, written when — and only when:

- a magic link is consumed (consuming one *is* proof of control of the address), or
- Google returns `email_verified` true on the path that creates or links the account

Password login never sets it. A password proves knowledge of a secret, not control
of an inbox.

**The gate:** creating a tenant requires `email_verified_at`. Holding an account,
signing in, and accepting an invite do not — an invitee's address was already known
to the person who invited them, and adding a gate there would break the working
invite flow to solve a problem it does not have.

This inverts nothing about the existing linking rules; it persists a fact they
already compute.

**It also amends the grant narrowing in `admin-panel-design.md` §4, which must be
edited rather than merely read.** `email_verified_at` is UPDATE-only: it must never
be settable by an INSERT the app controls, or a signup path could mint a pre-verified
account. Whichever of the two specs lands second carries the combined statement:

```sql
GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
```

`email_verified_at` appears in the first list and deliberately not in the second.

## 3. The signup flow

```
/signup  →  email  →  magic link  →  verified session
                                       ├─ pending invite for this address? → accept it
                                       └─ otherwise → /app → "Start a family tree"
```

Magic link is the front door, as it already is for login (`login/page.tsx` offers
link, Google, and password in that order). Signup is not a separate authentication
mechanism — it is the same `requestMagicLink` with a different landing page, which
is why this section is short.

**No enumeration signal.** `requestMagicLink` already returns the same silent 200
for an invalid shape, an unknown address, and a known one. `/signup` must preserve
that: it cannot say "you already have an account."

## 4. Tenant creation

`scripts/create-tree.ts` holds the working logic. Extract it to
`src/lib/tenants/create.ts` so the script and the new server action share one
implementation, and keep three things the script already gets right:

1. **The user row first**, so `tenant.created_by` can be written — a column that has
   existed since phase 0 and is null on every production row.
2. **Membership before any person exists.** `_createPerson`'s self-link does
   `UPDATE membership SET linked_person_id = …` with no `rowCount` check, so a
   person created before the membership links to nobody, silently.
3. **`assertValidSlug` before touching the database**, because the slug becomes a
   permanent backup object key and an unvalidated one is a path into the bucket.

The action runs as `app_rw`, which holds INSERT on `tenant` and `membership` (both
infra tables, no RLS). It does **not** need the owner role; the script keeps using
it only because it also creates the first user out of band.

## 5. Slug derivation

The registrant names the tree. The slug is derived, never typed:

```
"The O'Brien Family"  →  the-obrien-family
collision             →  the-obrien-family-2, -3, …
```

Lowercase, strip diacritics and apostrophes, non-alphanumerics to single hyphens,
trim to 40, then `assertValidSlug` the result — which rejects rather than
normalises, so a derivation that produces something invalid is a bug in the
derivation, caught in tests, not a runtime surprise. Three cases the derivation must
handle rather than throw on:

- **Reserved** (`admin`, `login`, `t`, …) — suffix as if it were a collision
- **Too short after stripping** (`"Ó"`, `"李"`) — fall back to a generated readable
  token; do not ask a stranger to satisfy a slug validator
- **Empty after stripping** — same fallback

Collision suffixing has a race: two identical names submitted at once both read
"free" and one INSERT loses on `tenant.slug`'s unique index. Retry on conflict with
the next suffix rather than pre-checking; the index is the authority.

**The slug is permanent.** No rename in this spec (P1 §9): it is a backup object
key. If the derived slug is wrong for the family, that is a support request, and
`admin-panel-design.md` has no lever for it — a gap worth naming now rather than
discovering.

## 6. Consent record

`consent`: `user_id`, `document` (`'tos' | 'privacy'`), `version`, `accepted_at`,
`ip`. Append-only by trigger **and** grant, mirroring `revision`
(`drizzle/0001_rls.sql:25-34`) — and re-closed in `scripts/bootstrap-db.ts`, because
one-shot REVOKEs never re-fire (`admin-panel-design.md` §4). No RLS: consent is a
fact about a user, not about a tenant.

Recorded at signup and again whenever a version string changes. This is only the
*record* — the takedown, export and erasure workflows it will underpin are §13.1 and
are not built here. A consent row with no honoured request behind it is theatre;
recording it now is what makes the later spec implementable against real history.

## 7. Quotas

| Limit | Value | Why |
|---|---|---|
| Tenants per account | 3 | Above any real family, below a script |
| Tenants per IP per day | 5 | The account cap alone is defeated by making accounts |
| Reuses | `assertRateLimit` | Already counts-before-inserting since D17's fix |

**`rate_limit_hit` gains `tenant_id` (nullable).** Additive and cheap now; an ALTER
on a hot table later. Nullable because the limiters that matter most — magic link,
password, signup, preview-invite — fire *before* any tenant is known, and pretending
otherwise would push a fake tenant id into the one table that currently has an
honest shape.

Two properties of that table this spec does not fix but must not worsen: it stores
raw email addresses in plaintext, and it is pruned only by the nightly backup job.
Both are §13.5/§13.7 and both get worse with public signup. Note them in the table's
schema comment so the next reader does not have to rediscover it.

## 8. The MEMBER wording change

`members/page.tsx` renders the raw enum — `<td>{m.role}</td>` — with no explanation
anywhere. D1's audited finding stands: a MEMBER is a full editor of the tree who can
also invite more members, and the word does not say so.

The 2026-08-17 decision accepted that authority posture (D14/D22/D23/D24) as
intended, on the premise of *"one family who know each other,"* with an explicit
revisit trigger: **"a second tenant, or a tenant whose members are not all trusted
equally."** This spec pulls that trigger.

Two things follow, and only the first is in scope here:

1. **Say what the role grants.** Replace the bare enum with a label and one line of
   explanatory copy — "Member — can view and edit the tree, and invite others",
   "Curator — that, plus managing members and undoing changes." A wording change,
   no permission change.
2. **Re-open the cluster itself.** Not here. But this spec is the event that expires
   the premise, and the register should be updated to say so on the day this ships,
   rather than leaving four rows resting on a sentence that is no longer true.

## 9. Verification

| Check | Assertion |
|---|---|
| Gate | Tenant creation is refused without `email_verified_at`, at the action, not only in the UI |
| Verification | Consuming a magic link sets it; Google sets it only when the token says verified; password login never does |
| Grants | `app_rw` cannot INSERT `email_verified_at`; can UPDATE it |
| Ordering | Membership exists before any person; a tree created through the action self-links its curator correctly |
| Slug | Derivation is total over adversarial names — reserved, unicode-only, empty, 200 chars, all-punctuation — and every output satisfies `assertValidSlug` |
| Slug race | Two identical names created concurrently yield two distinct slugs, by retry on conflict, not by pre-check |
| Quotas | The 4th tenant on an account and the 6th from an IP in a day are both refused |
| Consent | Append-only by trigger and by grant; survives a `bootstrap-db.ts` re-run |
| Enumeration | `/signup` responds identically for a new address and an existing one |
| Shared path | The script and the action produce byte-identical tenant/membership rows for the same inputs |

Manual QA in `docs/QA-signup.md`, numbered and re-runnable per the house format,
including the two-memberships case P1 exists for: register, then accept an invite to
someone else's tree, and confirm the switcher shows both and neither leaks.

## 10. Ordering

1. `email_verified_at` + the two writers + the grant
2. `src/lib/tenants/create.ts` extracted; script re-pointed at it; tests pin parity
3. Slug derivation, with the adversarial-name suite
4. `/signup`, `/app` "Start a family tree", consent record
5. Quotas + `rate_limit_hit.tenant_id`
6. MEMBER wording, and the DEFERRALS note that the premise expired

Steps 1–3 are invisible to users and can land before the front door opens. Step 4 is
the point of no return: the day it ships, every deferral resting on "one family who
know each other" is live.
