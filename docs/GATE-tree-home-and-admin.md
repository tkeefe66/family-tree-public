# Tree as home, and curator-only administration — gate

Shipped as `25f82ab` on 2026-08-11, with the three gaps below closed in
`6b7a216`.

## What shipped

**Signing in opens the family, not yourself.** `/` and `/app` both land on
`/tree`. `/app` kept the redirect rather than the three sign-in paths each
learning the new destination — the magic-link route, the Google callback and the
password form all funnel through it, and three copies of one decision is how
they drift apart.

**Activity is curator-only.** Hidden from the nav for a member, and — the part
that matters — refused by the route. A nav that omits a link is not a permission;
the URL is typeable and was reachable before this.

**A curator can end someone's access**, from the Members page.

## What "remove access" does and does not do

It removes a **membership**. The person's card stays in the tree — a relative
does not stop being one because they no longer have a login — and the `app_user`
row stays too, since an account may belong to other tenants.

It is **not** a soft delete and **not** undoable: membership carries no
`deleted_at`, and the revision log only covers `DOMAIN_TABLES`. Re-adding
someone means a fresh invite. The confirm says so.

Refused: by anyone who is not a curator, on yourself, and on the last curator.
The third is unreachable while the second holds — removing someone else can only
leave zero curators if you are not one, and you must be — but it is the
invariant that actually matters, so it is enforced rather than reasoned about.

## A privilege was widened, deliberately

`app_rw` had SELECT, INSERT and UPDATE on `membership` but not DELETE: joining a
tree was reachable from the app, leaving one was not.
`drizzle/0009_membership_delete_grant.sql` grants it.

This is worth being explicit about. `membership` is an infra table with no RLS
policy of its own — it is what *decides* tenancy — so the grant is not
tenant-scoped. The tenant is pinned in application code instead, from the
caller's own session.

The alternative was a `revoked_at` column using the UPDATE grant already held.
Rejected on failure modes: a revoked membership that still exists is a row every
access check must remember to filter, and forgetting once leaves someone with
access they were supposed to lose. A missed DELETE guard costs someone their
access and a fresh invite. A missed `revoked_at` filter costs the opposite,
silently.

## Verified

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean. `npm test` — 699
  at this stage; 708 after the three gaps below were closed.
- 7 unit tests on removal: a curator can remove a member; the account and the
  tree survive; a plain member is refused; self-removal is refused; a curator
  can remove another while one remains; the tree is never left without a
  curator; a non-member is refused.
- 5 browser checks as a curator: `/` and `/app` both land on `/tree`, Activity
  is in the nav, the members table renders, and no Remove appears on your own
  row.
- 4 browser checks as a **plain member**, against a real MEMBER session: Activity
  absent from the nav, Tree/Members/Invites/Account present, **typing
  `/app/activity` returns 404**, and no Remove control anywhere.

## Two guards fired during this work, both correctly

`tests/import-boundary.test.ts` caught `src/lib/actions/members.ts` importing the
db client on a path reachable from `src/app`. The write now goes through the
request's own transaction, which is the sanctioned route.

The same file's positive control then failed: it used `/app` as its known-good
example of a page reaching the tenant wrapper, and `/app` had just become a bare
redirect. Repointed at the focus view, which reads through `withTenant` on every
request and is a sturdier canary.

## The three gaps this shipped with, since closed

**Removing access is now recorded.** The revision log was never limited to
`DOMAIN_TABLES` — only its RLS is — so a membership change writes an entry like
any other and appears in Activity. `membership` has no id column, its key being
`(tenant_id, user_id)`, so the revision's `record_id` is the user's id. It is
still not undoable: undo works by moving a whitelisted column back, and no
column can bring a deleted row's access with it.

Closing that exposed a defect in the Activity filter shipped the same day. It
hid revisions whose record could not be found, and treated a table it *cannot
check* as one whose record was gone — so a membership revision hid itself. An
unchecked table is not evidence of absence, and the function now returns what is
known **missing** rather than what is known present.

**Roles can be changed in the app.** A curator can promote or demote anyone but
themselves, and never the last curator. Previously a role was fixed by the
invite that created the membership, so a tree whose only curator wanted to hand
over had to invite themselves again.

**Removal ends their sessions.** Access was already gone on their next request —
every authed page resolves membership per request, and no page caches it — so
this is about what "remove access" should mean rather than a hole: without it
they stayed signed in, looking at a tree they could no longer reach. It ends
sessions everywhere, not just for this tree, because a session is not
tenant-scoped; signing back in is all it costs them.

Verified with 9 further unit tests and 4 browser checks, the last of which reads
"Role: MEMBER → CURATOR" out of the live Activity feed.

## Known and accepted

- **A removed member's revisions stay in the log**, naming them. That is what an
  audit trail is for, and the log is append-only by design.
- **Promotion is not announced to the person promoted.** They find out by
  seeing Activity appear in their nav.
