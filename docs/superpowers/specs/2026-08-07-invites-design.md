# Phase 1c — invites (design)

Written 2026-08-07. Supersedes nothing; phase 1b is complete and gate-verified
(`docs/GATE-phase-1b.md`).

## Context

A tenant currently has exactly one member: whoever it was seeded for. Nothing in
the app can admit a second person, so `membership.role`, `membership.invitedBy`
and the whole `CURATOR`/`MEMBER` distinction are dead columns. This phase makes
the tree multi-person.

Both prerequisites cleared on 2026-08-06: sign-in works on the canonical origin,
and `tomkeefe.ai` is a verified Resend sending domain, so mail can reach people
who are not the account owner.

## Scope

**In:** send an invite, accept an invite, see and revoke outstanding invites.
A member sees and revokes the invites they sent; a curator sees and revokes
every invite in the tenant.

**Out, deliberately:** resending an invite (revoke and send again instead); the
contact info UI; role promotion/demotion; removing a member. The phase was
originally framed as "invites & contacts" — contacts are deferred whole.

This is the **first feature that reads `membership.role`**. Nothing in the app
has ever branched on `CURATOR` vs `MEMBER` before, so the role check is new
surface and needs its own tests, not just incidental coverage.

**Recorded for the contacts phase, not built here:** a member may edit contact
details on their own linked person; curators may edit anyone's. Contact data is
treated as more sensitive than genealogical facts, which stay openly editable.

## Decisions

**Any member may invite.** Not curators-only. This matches the open-editing
model the tree already uses everywhere else.

**An invite names the person the invitee will become.** You pick Aunt Mary in
the tree and invite her email; accepting sets `membership.linked_person_id` to
Mary. The alternative — join first, claim a person later — was rejected as an
extra step for a tree where the person virtually always already exists.

**Invites live in their own table, not on `magic_link`.** An invite needs
tenant, person, inviter and role; `magic_link` has none of those. It also has a
different lifecycle: `consumeMagicLink` hardcodes `purpose = 'LOGIN'` in its
UPDATE, and acceptance must be readable *before* the recipient has any session
or tenant context. Extending `magic_link` with nullable tenancy columns would
put tenant data on a deliberately unscoped auth table and leave every existing
LOGIN row carrying three permanent nulls.

**Acceptance binds to the invited email, not the current session.** Possession
of the link proves control of that address, which is the same reasoning
`consumeMagicLink` already relies on. Accepting therefore finds-or-creates the
`app_user` for the invited email and issues a session for it, ignoring whatever
session happens to be in the browser.

**Invites expire in 7 days and are single-use.** Single-use falls out of
`consumed_at`, matching `magic_link`. Expiry is now a backstop rather than the
only remedy, since a mistyped address can be revoked outright.

**Revoking is a soft state change, never a DELETE.** `app_rw` has no DELETE
grant and the project is soft-delete-only; revocation sets `revoked_at` /
`revoked_by`. It also keeps the audit trail of who invited whom, which is the
point of the curator view.

## Data model

New table `invite`, deliberately **outside RLS** — consistent with
`magic_link`, `session`, `app_user` and `membership`, none of which appear in
`0001_rls.sql`'s table list. It must be readable with no tenant context, since
the recipient has neither a session nor a tenant when they click the link. An
RLS policy cannot express "readable by whoever holds the token", so the
protection is the unguessable token plus a narrow repo, not a row policy.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid pk | `gen_random_uuid()` |
| `tenant_id` | uuid not null → `tenant.id` | which tree |
| `person_id` | uuid not null → `person.id` | who the invitee becomes |
| `email` | text not null | normalized lowercase, as `magic_link` does |
| `token_hash` | text not null unique | sha256, via the existing `hashToken` |
| `role` | `membership_role` not null default `'MEMBER'` | reserved; nothing sets it to CURATOR this phase |
| `invited_by` | uuid not null → `app_user.id` | becomes `membership.invited_by` |
| `expires_at` | timestamptz not null | created_at + 7 days |
| `consumed_at` | timestamptz | null until accepted |
| `revoked_at` | timestamptz | null unless revoked |
| `revoked_by` | uuid → `app_user.id` | who revoked it |
| `created_at` | timestamptz not null | `now()` |

Indexes: unique on `token_hash`; `(tenant_id, email)` for the duplicate check;
`(tenant_id, invited_by)` for the two list queries.

**Status is derived, not stored** — a status column would be a second source of
truth that drifts from the timestamps. Precedence, most specific first:
`revoked_at` → revoked; `consumed_at` → accepted; `expires_at < now()` →
expired; otherwise pending. Only **pending** invites are acceptable or
revocable.

No `declined_at`. Declining consumes nothing and records nothing, so the link
stays usable if the wrong person opened it by mistake. A decline is deliberately
invisible to the sender: surfacing "Mary saw this and said no" in the curator
view would be a social landmine in a family app, and revoke already covers the
case the sender actually needs to act on.

## Flows

### Send

From a person's page: "Invite to the tree" → email field → submit.

1. Verify `personId` through a **tenant-scoped read** before any insert. FK
   checks bypass RLS, so the guard read is the boundary — the standing rule.
2. Refuse if the person is soft-deleted (`requireLivePerson`, as the phase-1b
   relationship actions do).
3. Refuse if that person is already linked to a member — one person must not
   map to two accounts, or the self-identity guards hardened in 1b break.
4. Refuse if the email already has an unconsumed, unexpired invite for this
   tenant, or already belongs to a member of it.
5. Insert `invite`, send mail via the existing `sendMail`.

Rate limited per inviting user through the existing `assertRateLimit`, so one
member cannot mass-mail from the tenant.

### See and revoke

A new `/invites` page, reached from the existing nav beside Members.

- **Member** sees invites where `invited_by` is them.
- **Curator** sees every invite in the tenant, with the inviter's name.

Both see the derived status. Each **pending** row gets a Revoke button; accepted,
expired and revoked rows are shown as history with no action. Curators get no
separate screen — same page, wider query, one extra column. Two views of one
list, not two features.

Revoke sets `revoked_at` / `revoked_by` after verifying, in a **tenant-scoped
read**, that the invite belongs to the caller's tenant *and* that the caller
either sent it or holds `CURATOR`. A member revoking another member's invite is
refused. Revoking something already accepted, expired or revoked is refused —
revoking an accepted invite would imply removing a member, which is out of scope
and must not happen by accident.

Revocation does not email anyone. The invitee simply finds a dead link.

### Accept

Link → `/invite/accept?token=…`.

1. Look up by `token_hash`; must be pending — unconsumed, **unrevoked**, and
   unexpired.
2. Re-check the guards from send — the tree can change between send and accept.
   A person soft-deleted or linked to someone else in the interim must fail
   here, not just at send time.
3. Show a confirm screen naming the tree, the inviter, and the person:
   *"Tom Keefe invited you to the Keefe Family as Mary Sullivan."*
4. **Accept:** find-or-create `app_user` for the invited email, insert
   `membership` (`role`, `linked_person_id`, `invited_by`), stamp `consumed_at`,
   issue a session, redirect to `/app`.
5. **"That's not me":** consumes nothing, ends the flow.

Already a member of that tenant → no membership insert, consume the invite, sign
them in, land on `/app`. Idempotent rather than an error.

## Guards and invariants

Inherited, non-negotiable: zero `any`; soft delete only; `revision` append-only;
every client-supplied id verified through a tenant-scoped read before any
insert/update; no direct db access from `src/app/**`; no `Promise.all` sharing
one `tx`; `withTenant` stays READ COMMITTED.

Phase-specific:

- Accept runs for someone who is not yet a member, so the usual "resolve the
  caller's membership, then open `withTenant`" entry path does not apply. The
  order is: read the invite by token hash on an unscoped connection, then open
  `withTenant(invite.tenantId, …)` for the person re-check. That is safe
  precisely because `tenantId` comes from the **invite row**, never from user
  input — a caller-supplied tenant here would be a tenancy escape. `membership`
  itself is outside RLS, so writing it needs no tenant scope.
- The token is a credential. Never log it, never put it in a redirect target,
  and compare only its hash.
- Enumeration: a bad, expired or consumed token gets one generic message. Do not
  distinguish "no such invite" from "already used".

## Testing

- Send: happy path; soft-deleted person refused; person already linked refused;
  duplicate outstanding invite refused; existing member refused; cross-tenant
  `personId` refused (the tenant-scoped read is the assertion that matters).
- Status derivation: one case per branch, including an invite that is both
  expired and revoked (revoked wins) and one both expired and consumed (accepted
  wins) — precedence is where a derived status goes wrong.
- List: a member sees only their own; a curator sees every invite in the tenant;
  neither sees another tenant's invites. The curator/member split is new
  behaviour, so it gets direct tests rather than incidental ones.
- Revoke: sender may revoke their own pending invite; curator may revoke
  anyone's; a member revoking another member's is refused; revoking an accepted,
  expired or already-revoked invite is refused; revoking across tenants is
  refused. A revoked invite can no longer be accepted — the end-to-end assertion
  that the feature actually protects anything.
- Accept: happy path creates user + membership with correct
  `linked_person_id`/`invited_by`; expired refused; consumed refused; unknown
  token refused; person soft-deleted *after* send refused; person linked to
  someone else after send refused; already-a-member is idempotent; decline
  leaves `consumed_at` null.
- Acceptance ignores an unrelated signed-in session and binds to the invited
  email.
- Live RLS verification, deferred from the 1b gate, belongs here: this is the
  first feature that puts two members in one tenant, so cross-tenant isolation
  stops being theoretical. Assert a second member of tenant A cannot read
  tenant B.

Value shapes matter as much as sequences — the 1b jsonb Critical hid behind
fixtures that were all non-JSON-parseable. Any test asserting on stored values
should include at least one that round-trips through jsonb.

## Known limitation

Role management is out of scope, so there is **no way to create a second
curator**. Tenants get their curator from seeding. If the sole curator loses
access, nobody holds the tenant-wide invite view — members can still invite and
revoke their own, so the tenant is not bricked, but the admin view is
unreachable until role management ships. Accepted knowingly; promotion is the
obvious first follow-up.

## Deferred

Resending an invite, contact info UI, role promotion/demotion, member removal.
