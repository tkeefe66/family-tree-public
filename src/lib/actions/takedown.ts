import crypto from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { membership, revision } from '@/lib/db/schema'
import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { recordRevisions } from '@/lib/db/revisions'
import { personRepo, contactRepo, takedownRepo, type Takedown } from '@/lib/db/repos'
import { inviteRepo } from '@/lib/invites/repo'
import { revokeAllSessions, countMembershipsFor } from '@/lib/auth/sessions'
import {
  ActionError, type ActionResult, type MemberCtx, runInTenant, wrapAction,
} from './context'

export type TakedownPersonInput = {
  personId: string
  requestedAt: Date
  verificationMethod: Takedown['verificationMethod']
  verificationRef?: string | null
}

export type TakedownResult = {
  personId: string
  contactsSuppressed: number
  membership: 'none' | 'removed' | 'skipped-self'
  note: string | null
  removedUserId: string | null
}

/** True only for a unique violation on takedown_one_live_per_person —
 *  deliberately not any 23505, for the same reason _isSlugConflict
 *  (tenants.ts) and isLinkedPersonCollision (invites.ts) narrow theirs: this
 *  table's other writes could collide on a different constraint for a
 *  different reason. Walks the `.cause` chain because drizzle wraps the raw
 *  pg DatabaseError. */
function isDuplicateTakedown(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown }
    if (candidate.code === '23505' && candidate.constraint === 'takedown_one_live_per_person') return true
    current = candidate.cause
  }
  return false
}

/** Honour a request to be taken off this tree.
 *
 *  ONE transaction covering person + contacts + takedown row + membership.
 *  The membership step is conditional (Task 5) but everything here is not:
 *  the rule is that the person and contact suppression ALWAYS commits, and
 *  the result names what was not done. A cascade that threw on the membership
 *  step would roll back the suppression for roughly 29 of 32 production
 *  people, because most people in a family tree hold no account at all.
 *
 *  Deliberately NOT reusing _removeMember's body: it throws for a non-member
 *  (members.ts:51), which is the common path here rather than an error. */
async function _takedownPerson(
  ctx: MemberCtx, tx: TenantTx, input: TakedownPersonInput,
): Promise<TakedownResult> {
  // First statement, before any read and long before any write — the same
  // ordering _undoRevision uses and for the same reason: a refused member must
  // not move a row even inside a transaction that would later roll back.
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can remove someone at their own request.')
  }

  // person.deleted_at is a graph-relevant column, so this takes the same
  // per-tenant lock _softDeletePerson and undo already take. See that
  // function's comment for why the invariant is worth holding even where the
  // race is currently benign.
  await lockTenantGraph(tx, ctx.tenantId)

  // One group for the whole cascade. It goes on the takedown row AND on every
  // revision the cascade writes, which is what makes retraction able to find
  // exactly these contacts and what makes _undoRevision able to recognise this
  // removal. Minted here rather than inside a repo because it has to span two
  // repos and a table.
  const groupId = crypto.randomUUID()

  await personRepo.softDelete(tx, input.personId, ctx.user.id, groupId)

  // UNFILTERED, and that is load-bearing. A curator may not be permitted to
  // READ a SELF contact but must still be able to suppress it — D4's shape,
  // and here it is the correct behaviour rather than a deferral. The method
  // already excludes rows suppressed earlier, which is what makes this
  // cascade's group mean "the contacts THIS takedown suppressed" and not
  // "every contact they ever had" (spec C8).
  const contacts = await contactRepo._listForPersonUnfiltered(tx, input.personId)
  for (const c of contacts) {
    // No groupId — R1. Contact revisions stay ungrouped, as they are today:
    // one group spanning both person and contact_method rows would collide
    // with _undoRevisionGroup's single-record check (undo.ts:525-529), which
    // throws for any group whose members don't share one (tableName,
    // recordId). takedown_contact (below) is the explicit record of which
    // contacts this cascade suppressed — not an inferred read of the group.
    await contactRepo.suppress(tx, c.id, ctx.user.id)
  }

  // Task 8b: spec §3.3 requires this and v1 implemented it nowhere. A live
  // invite still names this person (and, until the invites/repo.ts fix
  // beside this one, their email) to every member on /t/[slug]/invites
  // forever — revoking alone does not hide that row, but leaving it PENDING
  // also leaves an open door: whoever holds the link could still accept it
  // and claim the identity of someone who asked to be removed. Through `tx`,
  // not `db` — see revokeLiveForPersonInTx's own comment for why this must
  // commit or roll back with the rest of the cascade rather than on its own.
  await inviteRepo.revokeLiveForPersonInTx(tx, ctx.tenantId, input.personId, ctx.user.id)

  // R12 (race with a concurrent contact write): closed by taking the tenant
  // graph lock in the contact write actions themselves (_addContact,
  // _updateContact, _suppressContact in src/lib/actions/contacts.ts), rather
  // than mitigated here. Under READ COMMITTED, lockTenantGraph above already
  // serializes against them for the duration of this transaction — a
  // concurrent addContactAction now blocks until this cascade commits or
  // rolls back, so there is no window left for a live contact to land outside
  // takedown_contact.

  // Through the request's own transaction, and with the tenant pinned in the
  // where clause: membership carries no RLS policy of its own — it is what
  // DECIDES tenancy — so the tenant is explicit here rather than inherited
  // from the session variable a domain table's read would use. Same reasoning
  // as _removeMember (members.ts:43-47).
  //
  // NOT inviteRepo.linkedMemberFor, which runs on the bare `db` client: it
  // would read outside this transaction and outside its rollback.
  const rows = await tx.select().from(membership)
    .where(eq(membership.tenantId, ctx.tenantId))
  const target = rows.find((m) => m.linkedPersonId === input.personId)

  let membershipOutcome: TakedownResult['membership'] = 'none'
  let note: string | null = null
  let removedUserId: string | null = null

  // Captured HERE — before the branch below deletes the membership row, and in
  // the same transaction as the takedown insert that stores it. membership's
  // linked_person_id is the only link the schema has between an account and a
  // person, and the 'removed' branch destroys it, so a guard that asked the
  // question later got "no account" for exactly the case it existed to cover.
  //
  // Written on BOTH branches, not just 'removed': on 'skipped-self' the
  // membership survives, but the masking that reads this column must not have
  // to know which branch ran. One column, one meaning — "the account that
  // belonged to this person when the takedown was honoured".
  const subjectUserId: string | null = target?.userId ?? null

  if (target) {
    if (target.userId === ctx.user.id) {
      // Self-takedown. _removeMember refuses this outright; here it is a skip,
      // not a refusal, because the person suppression is the thing actually
      // being asked for and it has already happened above.
      membershipOutcome = 'skipped-self'
      note = 'Your record is off the tree. You still have curator access.'
    } else {
      // NO last-curator branch — R7. v1 had one, and it is UNREACHABLE: the
      // actor must be a CURATOR (the gate above), and this branch requires the
      // target to be a DIFFERENT curator, so two curator rows always exist and
      // `curators <= 1` can never fire. members.ts:53-56 already makes exactly
      // this argument about its own guard. A branch that cannot run is worse
      // than no branch: it invites a test that proves nothing (v1 had one of
      // those too) and it puts a reassuring string in front of a case that
      // does not occur.
      //
      // `curators` is therefore not computed at all. If a future change makes
      // a non-curator able to reach this function, THAT change reinstates the
      // guard, and the compiler will not remind it to — so this comment is the
      // reminder.
      await tx.delete(membership).where(and(
        eq(membership.tenantId, ctx.tenantId),
        eq(membership.userId, target.userId),
      ))
      // NO groupId. Deliberately ungrouped, matching _removeMember
      // (members.ts) and for the same reason contact revisions above are
      // ungrouped (R1): a group spanning two distinct (tableName, recordId)
      // pairs -- (person, personId) and (membership, target.userId) -- is
      // exactly the shape _undoRevisionGroup throws on (undo.ts:525-529),
      // and collapseRevisionGroups (undo.ts:351-376) would merge them into
      // one Activity row with one Undo button. Retraction never restores
      // membership anyway, so there is no undo semantics this group could
      // usefully serve.
      await recordRevisions(tx, {
        tenantId: ctx.tenantId,
        tableName: 'membership',
        recordId: target.userId,
        before: { role: target.role, access: 'active' },
        after: { role: null, access: 'removed' },
        changedBy: ctx.user.id,
      })
      membershipOutcome = 'removed'
      removedUserId = target.userId
    }
  }

  // Mapped separately from the generic wrapAction catch-all — R6. By the time
  // takedownPersonAction's wrapAction sees an error the transaction has NOT
  // yet committed (this is still inside it), but a raw 23505 here is still not
  // an ActionError, so without this it would fall through to wrapAction's
  // generic "Something went wrong" message and read as a normal, retryable
  // failure. It isn't: the concurrent takedown that got there first already
  // holds the live row.
  let row
  try {
    row = await takedownRepo.record(tx, {
      tenantId: ctx.tenantId,
      personId: input.personId,
      requestedAt: input.requestedAt,
      verificationMethod: input.verificationMethod,
      verificationRef: input.verificationRef ?? null,
      subjectUserId,
      groupId,
      recordedBy: ctx.user.id,
    })
  } catch (e) {
    if (isDuplicateTakedown(e)) {
      throw new ActionError('This person is already under a takedown.')
    }
    throw e
  }

  // The record of what this cascade suppressed (R1). Explicit, not inferred
  // from a revision log that redacts its own values.
  await takedownRepo.recordContacts(tx, row.id, ctx.tenantId, contacts.map((c) => c.id))

  return {
    personId: input.personId,
    contactsSuppressed: contacts.length,
    membership: membershipOutcome,
    note,
    removedUserId,
  }
}

export async function takedownPersonAction(
  slug: string, input: TakedownPersonInput,
): Promise<ActionResult<TakedownResult>> {
  return wrapAction(async () => {
    const result = await runInTenant(slug, (tx, ctx) => _takedownPerson(ctx, tx, input))

    // DIVERGES FROM _removeMember, deliberately. Sessions carry no tenant
    // (D16), so revokeAllSessions ends them in EVERY tree. _removeMember
    // revokes unconditionally, which is right when the subject is "your access
    // to this tree ended". Here the subject is a privacy right, and signing
    // someone out of an unrelated family's tree as a side effect of exercising
    // it is a real if small harm.
    //
    // So: revoke only when no membership remains anywhere for that account.
    // If memberships remain elsewhere, access to THIS tree is already gone —
    // membership resolves per request — and their other sessions are none of
    // this operation's business.
    //
    // CAUGHT SEPARATELY — R6. wrapAction turns any non-ActionError into
    // "Something went wrong — nothing was saved" (context.ts:129-130). The
    // transaction has ALREADY COMMITTED here, so letting a transient session
    // failure escape tells the curator the takedown failed while the person is
    // already taken down — and the natural retry then hits
    // takedown_one_live_per_person and produces the SAME message (mapped to an
    // ActionError above, but the retry is still a false alarm from the
    // curator's point of view). Two curators would conclude the feature is
    // broken while it works.
    try {
      if (result.removedUserId) {
        const remaining = await countMembershipsFor(result.removedUserId)
        if (remaining === 0) await revokeAllSessions(result.removedUserId)
      }
    } catch (e) {
      // Log and continue. It fails in the safe direction: membership is gone,
      // so the session loses access on its next request regardless.
      console.error('takedown: session revocation failed after commit', e)
    }
    return result
  })
}

/** The sanctioned reversal. Curator-only, and NOT undo.
 *
 *  It restores what the cascade changed and nothing else:
 *
 *  - The contacts recorded in takedown_contact for this cascade. NOT every
 *    suppressed contact the person has — that would resurrect ones they
 *    removed months earlier for unrelated reasons, and there is no shared
 *    timestamp to reverse by because suppress() stamps new Date() per row
 *    (spec C8).
 *  - The person's deleted_at/deleted_by, restored from the cascade's own
 *    revision `before` values rather than nulled. That is exact in both cases:
 *    for a live person it restores null, and for a person who was ALREADY
 *    removed when the takedown ran it restores their original removal — the
 *    timestamp and the author. A boolean "was already deleted" column, which
 *    the spec proposed, could record that it happened but not what to put back.
 *  - NOT the membership. Re-granting access is an invite, not an undo.
 *
 *  Its own writes are ordinary revisions and ARE undoable, unlike the
 *  cascade's. The spec left that open and this is the resolution: the danger
 *  it worried about — undoing half a retraction to re-hide the person with
 *  contacts left visible — cannot happen, because a retraction's person
 *  revision carries no takedown group and its contact revisions are redacted,
 *  so undo refuses them at the existing CONTACT_UNDO_ERROR gate. Undoing the
 *  person half alone re-hides the person with contacts visible, which is the
 *  ordinary soft-delete state and is what the read paths already handle. */
async function _retractTakedown(
  ctx: MemberCtx, tx: TenantTx, input: { personId: string },
): Promise<{ personId: string; contactsRestored: number }> {
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can retract a takedown.')
  }
  await lockTenantGraph(tx, ctx.tenantId)

  const row = await takedownRepo.liveFor(tx, input.personId)
  if (!row) throw new ActionError('This person is not under a takedown.')

  // The cascade's own revisions are the record of what it touched. Tenant
  // scoped by RLS on `tx`, same as every other revision read.
  const written = await tx.select().from(revision)
    .where(eq(revision.groupId, row.groupId))

  // From takedown_contact, NOT from the revision group — R1. The cascade's
  // contact revisions are ungrouped by design, and they are redacted anyway,
  // so the join table is both the only record and the honest one.
  const contactIds = await takedownRepo.contactsFor(tx, row.id)
  for (const id of contactIds) {
    await contactRepo.unsuppress(tx, id, ctx.user.id)
  }

  const personBefore = written.find(
    (r) => r.tableName === 'person' && r.field === 'deleted_at',
  )
  // deleted_by falls back to the CURRENT column value, not null — R5.
  // recordRevisions skips any field whose before equals after
  // (revisions.ts:38). If the same curator removed this person as a
  // duplicate on Monday and took them down on Friday, deleted_by never
  // changed, so the cascade wrote NO deleted_by revision — and `?? null`
  // would restore NULL, recreating the unattributed-removal state
  // repos/actor.ts and OPS-unattributed-revisions-2026-08-18.md exist to
  // prevent. The absence of a revision means "unchanged", not "was null".
  const live = await personRepo.get(tx, input.personId)
  const deletedByRev = written.find(
    (r) => r.tableName === 'person' && r.field === 'deleted_by',
  )
  await personRepo.restoreRemoval(tx, input.personId, ctx.user.id, {
    deletedAt: (personBefore?.oldValue as string | null) ?? null,
    deletedBy: deletedByRev
      ? (deletedByRev.oldValue as string | null)
      : live?.deletedBy ?? null,
  })

  await takedownRepo.retract(tx, row.id, ctx.user.id)
  return { personId: input.personId, contactsRestored: contactIds.length }
}

export async function retractTakedownAction(
  slug: string, input: { personId: string },
): Promise<ActionResult<{ personId: string; contactsRestored: number }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _retractTakedown(ctx, tx, input)))
}

// Test-only re-export: the pure internal, driven directly with a hand-built
// ctx inside withTenant() in tests/takedown-cascade.test.ts — same pattern
// src/lib/actions/person.ts uses for _createPerson et al.
export { _takedownPerson, _retractTakedown }
