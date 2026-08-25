# Phase 1c gate report — invites (2026-08-07)

Executed from `docs/superpowers/plans/2026-08-07-phase-1c-invites.md` against the
design at `docs/superpowers/specs/2026-08-07-invites-design.md`. Verified on
production at `https://family-tree.tomkeefe.ai` with a real database, real email,
and a real browser.

**Verdict: phase 1c passes.** Merged to `main` as `3721e3a` (19 commits).

---

## Shipped scope

Any member invites a relative by email onto a specific person in the tree. The
recipient accepts, becomes a `MEMBER` linked to that person, and gets a session.
Members see and revoke the invites they sent; curators see and revoke every
invite in the tenant — **the first code in the app to branch on
`membership.role`**, which had existed unused since phase 0.

Deliberately out of scope: resending an invite (revoke and send again), the
contact-info UI, role promotion/demotion, member removal.

## Test counts

| Check | Result |
|---|---|
| `npm test` | 44 files, **429 tests**, 0 failing (branch started at 347) |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors, 1 pre-existing warning (`tests/rls-isolation.test.ts`) |
| `npm run build` | clean, 20 routes |

## Live verification transcript

Migrations were applied to production **before** the code deployed, and verified
rather than assumed:

| Pre-check | Result |
|---|---|
| `to_regclass('public.invite')` | `null` — 0004's non-idempotent `CREATE TABLE` was safe |
| duplicate `(tenant_id, linked_person_id)` rows | none — 0005's unique index could not fail |
| `app_rw` default privileges | `{app_rw=arw/postgres}`, granted **by** `postgres`; migrations run **as** `postgres` |

After migrating: `invite` exists, `relrowsecurity = false`, `app_rw` holds
SELECT/INSERT/UPDATE and **not** DELETE, and
`membership_linked_person_unique` exists with its partial predicate intact.

Then, end to end on production:

| Step | Result |
|---|---|
| Invite Tom (already linked to the owner) | **refused** — "Someone has already joined as that person." The `linkedMemberFor` guard firing on real data. |
| Create an unclaimed person, invite an address | invite created, redirect to `/invites` |
| Email | delivered from `no-reply@tomkeefe.ai`, landed in **INBOX**, link on `family-tree.tomkeefe.ai` |
| `/invites` as curator | row shows recipient, person, "Waiting to be accepted", date, **Invited by**, Cancel |
| GET the accept link | `200`, **no `Set-Cookie`**, `noindex, nofollow` present; `consumed_at` still NULL — GET previews, never consumes |
| Cancel the invite | status → "Cancelled", Cancel button gone |
| Revoked link | dead, and its message is **byte-identical** to an unknown token — no enumeration signal |
| Re-send after revoke | allowed — the pending guard correctly ignores revoked invites |
| Accept in a **clean browser with zero cookies** | session issued, landed on the tree centred on the new person, rendered at 390px |
| Database after accept | `role=MEMBER`, `linked_person_id` = the invited person, `invited_by` = the inviter |
| Replay the consumed link | dead, same generic message |
| `/invites` as the new MEMBER | own invites only, and **no "Invited by" column** — the role branch working live |

## What the review process caught

Nine tasks, each implemented by a fresh subagent and reviewed independently,
then one whole-branch review. Eight defects were found and fixed that the test
suite alone would not have caught:

1. **`person_name` read on a handle no RLS policy satisfies** — display names came
   back silently `null`. A bug in the plan, found by the brief's own failing test.
2. **Repo methods with no tenant filter** — `get`/`markConsumed`/`markRevoked` took a
   bare id; the id arrives over HTTP, so unguessability was the only defence.
   Signatures now take `tenantId` structurally.
3. **The already-a-member check failed open** — it compared tenant *after*
   truncating to one arbitrary row, so a user in two trees could be invited to one
   they already belonged to.
4. **A regression test that only caught its bug 2 runs in 3** — root-caused with
   `EXPLAIN ANALYZE` to index ordering on random UUIDs, made deterministic by
   pinning the other tenant to the all-zero UUID.
5. **Unescaped HTML in the invite email** — a display name could inject an
   arbitrary link into a DKIM-signed message from this domain.
6. **No constraint behind the one-person-one-account rule** — two concurrent
   accepts both passed the check and both inserted. Fixed at the storage layer per
   `0003`'s precedent, not in application code.
7. **`/invites` crashed for a member-less user** — and this phase made that page
   reachable from every authed screen.
8. **Accept silently no-opped while reporting success** — a Task 4/Task 5 seam
   only the whole-branch review could see: a second invite for a different person
   skipped the membership insert, consumed the invite, and minted a session.

## Deferred to a later phase

- **No unique index behind `findPendingForEmail`**, so two pending invites for one
  address remain possible. Finding 8's guard makes the resulting state safe rather
  than impossible; a partial unique index would close it properly.
- **No way to create a second curator.** Role management is out of scope, so a
  tenant's curator comes from seeding. Members can still invite and revoke their
  own, so nothing is bricked, but the tenant-wide view is unreachable if the sole
  curator loses access. This is the obvious next follow-up.
- **Copy bug:** the invite email reads "the Keefe Family **family tree**" because
  the template appends "family tree" to a tenant name that already ends in
  "Family". One-line fix in `src/lib/email/invite-mail.ts`.
- `previewInvite` has no rate limit (256-bit tokens, one indexed lookup).
- Accept is four un-transactioned statements; a failure mid-way burns the invite
  with the membership already created, recoverable via magic link.
- Neither `/invites` fix has a test — the repo has no request-level harness.
- Remaining minors are listed in the plan's ledger.

## State left in production

**None.** The gate created a test person, an invited account, two invites and two
sessions, and removed all of them afterwards: the person soft-deleted through the
UI (revision trail intact), the infra rows deleted directly. Production is back to
one tenant, one member, one live person — Tom Keefe, born 6 June 1989.
