import { and, eq } from 'drizzle-orm'
import { membership } from '@/lib/db/schema'
import type { TenantTx } from '@/lib/db/tenant'
import { recordRevisions } from '@/lib/db/revisions'
import { revokeAllSessions } from '@/lib/auth/sessions'
import { ActionError, wrapAction, runInTenant, type ActionResult, type MemberCtx } from './context'

/*
 * Ending someone's access to a tree.
 *
 * This removes a MEMBERSHIP, not a person and not an account. The person's card
 * stays in the tree — a relative does not stop being a relative because they no
 * longer have a login — and the app_user row stays too, since an account may
 * belong to other tenants and this is one tree's business.
 *
 * Deliberately not soft: membership carries no deleted_at, and a revoked
 * membership that still exists is a row every access check has to remember to
 * filter. Re-adding someone means a fresh invite.
 *
 * It IS recorded, though. The revision log is not limited to DOMAIN_TABLES —
 * only its RLS is — so a membership change writes an entry like any other, and
 * shows in Activity. It is not undoable: undo works by moving a whitelisted
 * column back, and no column can bring a deleted row's access with it.
 *
 * `membership` has no id column — its key is (tenant_id, user_id) — so the
 * revision's record_id is the user's id.
 */

export type RemoveMemberInput = { userId: string }

async function _removeMember(
  ctx: MemberCtx, tx: TenantTx, input: RemoveMemberInput,
): Promise<void> {
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can remove someone from this tree.')
  }
  if (input.userId === ctx.user.id) {
    throw new ActionError(
      'You cannot remove your own access. Ask another curator to do it.',
    )
  }

  // Through the request's own transaction, not the bare client: src/app must
  // not reach the db client directly, and tests/import-boundary.test.ts
  // enforces that. membership carries no RLS policy of its own — it is what
  // DECIDES tenancy — so the tenant is pinned explicitly here rather than
  // inherited from the session variable the way a domain table's would be.
  const rows = await tx.select().from(membership)
    .where(eq(membership.tenantId, ctx.tenantId))
  const target = rows.find((m) => m.userId === input.userId)
  if (!target) throw new ActionError('That person is not a member of this tree.')

  // Unreachable while self-removal is refused above — removing someone else can
  // only leave zero curators if you are not one, and you must be. Kept because
  // it is the invariant that actually matters: a tree with no curator has no
  // route to invites, activity, or appointing one.
  if (target.role === 'CURATOR') {
    const curators = rows.filter((m) => m.role === 'CURATOR').length
    if (curators <= 1) {
      throw new ActionError('This is the tree’s only curator, so they cannot be removed.')
    }
  }

  await tx.delete(membership).where(and(
    eq(membership.tenantId, ctx.tenantId),
    eq(membership.userId, input.userId),
  ))

  await recordRevisions(tx, {
    tenantId: ctx.tenantId,
    tableName: 'membership',
    recordId: input.userId,
    before: { role: target.role, access: 'active' },
    after: { role: null, access: 'removed' },
    changedBy: ctx.user.id,
  })

  // Access is already gone on their next request — every authed page resolves
  // membership per request — but the session stays valid, so without this they
  // stay signed in looking at a tree they can no longer reach. "Remove access"
  // should mean signed out.
  //
  // It ends their sessions everywhere, not just for this tree, because a
  // session is not tenant-scoped. Signing back in is all it costs them.
  //
  // Unconditional, unlike takedownPersonAction (actions/takedown.ts): that
  // path revokes only when no membership remains anywhere, because its
  // subject is a privacy request, and signing someone out of an unrelated
  // family's tree as a side effect of exercising it is a real, if small,
  // harm. Here the subject IS "your access to this tree just ended," so
  // there is no such side effect to avoid. Both are deliberate — see D16 in
  // DEFERRALS-single-user.md.
  await revokeAllSessions(input.userId)
}

// ---- changeMemberRole ----

export type ChangeMemberRoleInput = { userId: string; role: 'CURATOR' | 'MEMBER' }

/** Promotes or demotes a member.
 *
 * Until this existed a role could only be set by the invite that created the
 * membership, so a tree whose only curator wanted to hand over had no route but
 * issuing a new invite to themselves.
 *
 * Guarded the same way removal is, and for the same reason: your own role is
 * not yours to change, so demoting yourself into a tree with no curator is not
 * a thing anyone can do by accident. */
async function _changeMemberRole(
  ctx: MemberCtx, tx: TenantTx, input: ChangeMemberRoleInput,
): Promise<void> {
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can change what someone can do here.')
  }
  if (input.userId === ctx.user.id) {
    throw new ActionError(
      'You cannot change your own role. Ask another curator to do it.',
    )
  }

  const rows = await tx.select().from(membership)
    .where(eq(membership.tenantId, ctx.tenantId))
  const target = rows.find((m) => m.userId === input.userId)
  if (!target) throw new ActionError('That person is not a member of this tree.')
  if (target.role === input.role) return

  // Same invariant as removal: never leave the tree without one.
  if (target.role === 'CURATOR' && input.role === 'MEMBER') {
    const curators = rows.filter((m) => m.role === 'CURATOR').length
    if (curators <= 1) {
      throw new ActionError('This is the tree’s only curator, so their role cannot change.')
    }
  }

  await tx.update(membership).set({ role: input.role }).where(and(
    eq(membership.tenantId, ctx.tenantId),
    eq(membership.userId, input.userId),
  ))

  await recordRevisions(tx, {
    tenantId: ctx.tenantId,
    tableName: 'membership',
    recordId: input.userId,
    before: { role: target.role },
    after: { role: input.role },
    changedBy: ctx.user.id,
  })
}

export async function changeMemberRoleAction(
  slug: string, input: ChangeMemberRoleInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    await _changeMemberRole(ctx, tx, input)
    return null
  }))
}

export async function removeMemberAction(
  slug: string, input: RemoveMemberInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    await _removeMember(ctx, tx, input)
    return null
  }))
}

export { _removeMember, _changeMemberRole }
