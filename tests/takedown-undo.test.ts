// Task 6: a takedown removal cannot be undone by any surface.
//
// Drives `_undoRevision` directly (the pure internal), not
// `undoRevisionAction`: the public action routes through
// requireMemberAction -> cookies(), which throws under vitest without
// vi.mock('next/headers'), and the guard under test lives in the internal
// anyway — the mock buys nothing. `_undoRevision` and `ActionError` are
// both exported test-only for exactly this (undo.ts:856, context.ts).
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { contactRepo } from '@/lib/db/repos'
import { ActionError } from '@/lib/actions/context'
import { _takedownPerson, _retractTakedown } from '@/lib/actions/takedown'
import { _softDeletePerson } from '@/lib/actions/person'
import {
  _undoRevision, listRecentRevisions, isUndoOffered, TAKEDOWN_UNDO_ERROR,
} from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'
import {
  seedTenantWithCurator, seedTenantWithMember, seedPerson, seedContact, seedLinkedMember,
} from './helpers/fixtures'
import { type MemberCtx } from '@/lib/actions/context'

async function attemptUndo(tenantId: string, ctx: MemberCtx, revisionId: string) {
  return withTenant(tenantId, (tx) => _undoRevision(ctx, tx, { revisionId }))
}

async function personRevision(
  personId: string, field: string, order: 'ASC' | 'DESC' = 'DESC',
): Promise<{ id: string }> {
  const { rows: [rev] } = await adminQuery(
    `SELECT id FROM revision
       WHERE table_name = 'person' AND record_id = $1 AND field = $2
       ORDER BY changed_at ${order} LIMIT 1`,
    [personId, field],
  )
  return rev
}

describe('undo refuses a takedown', () => {
  beforeEach(resetDomainTables)

  it('refuses the removal revision through the action, not merely the feed', async () => {
    // The mutation this catches: moving the refusal back to isUndoOffered.
    // That predicate governs the Activity feed ONLY -- the button that
    // actually restores a removed person is on the details page, built
    // straight from findRemovalRevision, which never consults it, and
    // undoRevisionAction is an independently reachable POST (D2). A
    // feed-level guard leaves both routes open (spec C9).
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))
    const rev = await personRevision(personId, 'deleted_at')

    await expect(attemptUndo(tenantId, ctx, rev.id)).rejects.toThrow(ActionError)
    await expect(attemptUndo(tenantId, ctx, rev.id)).rejects.toThrow(/retract/i)

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).not.toBeNull()
  })

  it('refuses the deleted_by half too', async () => {
    // Any member of the group routes through _undoRevisionGroup, which
    // applies ALL of them. A guard that only recognised the deleted_at row
    // would be bypassed by clicking the other half.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    const rev = await personRevision(personId, 'deleted_by')

    await expect(attemptUndo(tenantId, ctx, rev.id)).rejects.toThrow(ActionError)
    await expect(attemptUndo(tenantId, ctx, rev.id)).rejects.toThrow(TAKEDOWN_UNDO_ERROR)
  })

  it('still allows undo of an ORDINARY removal', async () => {
    // The other direction, and the one a blanket refusal would break: a
    // plain "Remove this person" must stay undoable exactly as before.
    // Without this test the guard could refuse every person removal in the
    // app and the suite would stay green.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    const rev = await personRevision(personId, 'deleted_at')

    await expect(attemptUndo(tenantId, ctx, rev.id)).resolves.toEqual({ undone: true })
    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).toBeNull()
  })

  it('allows undo again once the takedown is retracted', async () => {
    // liveForGroup, not "a takedown row exists". A retracted takedown must
    // not freeze the person's history forever.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await adminQuery(`UPDATE takedown SET retracted_at = now() WHERE person_id = $1`, [personId])
    const rev = await personRevision(personId, 'deleted_at')

    await expect(attemptUndo(tenantId, ctx, rev.id)).resolves.toEqual({ undone: true })
  })

  it('refuses undo of an EARLIER removal once a takedown has superseded it', async () => {
    // The guarantee here is staleness, not the takedown guard: the older
    // revision's new_value no longer matches the live column. It is the
    // only thing standing between this feature and a person who is under a
    // live takedown but not hidden -- so it gets a test even though no line
    // of this branch created it.
    //
    // remove -> undo -> takedown -> attempt undo of BOTH earlier person
    // revisions. The takedown guard does NOT catch this: it is keyed on
    // rev.groupId, and these revisions carry the FIRST (ordinary) removal's
    // group, not the takedown cascade's group, so takedownRepo.liveForGroup
    // finds nothing for it. What refuses it is _undoRevisionGroup's
    // per-member staleness check (undo.ts) -- undocumented in the Task 6
    // plan and tested nowhere before this.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()

    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    const firstDeletedAt = await personRevision(personId, 'deleted_at', 'ASC')
    const firstDeletedBy = await personRevision(personId, 'deleted_by', 'ASC')

    await expect(attemptUndo(tenantId, ctx, firstDeletedAt.id)).resolves.toEqual({ undone: true })

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    await expect(attemptUndo(tenantId, ctx, firstDeletedAt.id))
      .rejects.toThrow(/changed since that edit/i)
    await expect(attemptUndo(tenantId, ctx, firstDeletedBy.id))
      .rejects.toThrow(/changed since that edit/i)
  })
})

describe('isUndoOffered reflects a live takedown (RevisionSummary.takenDown)', () => {
  beforeEach(resetDomainTables)

  it('is false for a takedown removal and true for an ordinary one', async () => {
    // isUndoOffered is a pure synchronous predicate and cannot itself query
    // the database, so "is this a takedown" is plumbed through as a flag
    // (takenDown) populated by the async listers via
    // takedownRepo.liveForMany. Without this, the Activity feed would offer
    // Undo on a takedown removal and the action would refuse it -- exactly
    // the broken promise isUndoOffered's own doc comment warns against.
    const { tenantId, personId: takenDownPersonId, ctx } = await seedTenantWithCurator()
    const ordinaryPersonId = await seedPerson(tenantId, ctx.user.id)

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId: takenDownPersonId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: ordinaryPersonId }))

    const history = await withTenant(tenantId, (tx) => listRecentRevisions(tx))
    const takenDownRows = history.filter((r) => r.recordId === takenDownPersonId)
    const ordinaryRows = history.filter((r) => r.recordId === ordinaryPersonId)

    expect(takenDownRows.length).toBeGreaterThan(0)
    expect(ordinaryRows.length).toBeGreaterThan(0)

    for (const r of takenDownRows) {
      expect(r.takenDown).toBe(true)
      expect(isUndoOffered(r)).toBe(false)
    }
    for (const r of ordinaryRows) {
      expect(r.takenDown).toBe(false)
      expect(isUndoOffered(r)).toBe(true)
    }
  })
})

describe('retractTakedown', () => {
  beforeEach(resetDomainTables)

  it('un-suppresses only the contacts THIS cascade suppressed', async () => {
    // The mutation this catches: un-suppressing every suppressed contact the
    // person has, which resurrects ones they removed months earlier for
    // unrelated reasons (spec C8). The fixture needs a contact suppressed
    // BEFORE the takedown or the test cannot tell the two behaviours apart.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    const old = await seedContact(tenantId, personId, ctx.user.id)
    const kept = await seedContact(tenantId, personId, ctx.user.id)
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, old, ctx.user.id))

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows } = await adminQuery(
      `SELECT id, suppressed_at FROM contact_method WHERE id = ANY($1)`, [[old, kept]])
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.suppressed_at]))
    expect(byId[kept]).toBeNull()
    expect(byId[old]).not.toBeNull()   // stays suppressed — it was not ours
  })

  it('restores the person', async () => {
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows: [p] } = await adminQuery(
      `SELECT deleted_at, deleted_by FROM person WHERE id = $1`, [personId])
    expect(p.deleted_at).toBeNull()
    expect(p.deleted_by).toBeNull()
  })

  it('leaves an already-removed person removed, with their ORIGINAL removal intact', async () => {
    // personRepo.softDelete does not check whether the person was already
    // removed, so a takedown of an already-removed duplicate overwrites
    // deleted_at and deleted_by. Retraction must put the ORIGINAL pair back,
    // not null them — restoring someone who was removed for an unrelated
    // reason is the failure, and a boolean "was already deleted" column could
    // not carry the original timestamp to restore.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    const { rows: [before] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows: [after] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(after.deleted_at).not.toBeNull()
    expect(new Date(after.deleted_at).toISOString())
      .toBe(new Date(before.deleted_at).toISOString())
  })

  it('does NOT restore the membership', async () => {
    // The mutation this catches: restoring membership, which silently
    // re-grants access. Re-granting access is an invite, not an undo.
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'EMAIL_ON_FILE',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows } = await adminQuery(
      `SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, userId])
    expect(rows).toHaveLength(0)
  })

  it('refuses a MEMBER', async () => {
    const { tenantId, personId, ctx, memberCtx } = await seedTenantWithMember()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await expect(withTenant(tenantId, (tx) => _retractTakedown(memberCtx, tx, { personId })))
      .rejects.toThrow(ActionError)
  })

  it('restores deleted_by from the CURRENT column, not null, when the cascade wrote no deleted_by revision', async () => {
    // The mutation this catches: falling back to `?? null` instead of the
    // person's current deleted_by when the cascade's own revision group has
    // no deleted_by row. recordRevisions skips a field whose before equals
    // after (revisions.ts:38) — so when the SAME curator removes a person
    // and then takes them down, deleted_by never changes and no deleted_by
    // revision is written at all. "Absent" means "unchanged", not "was
    // null" — a `?? null` fallback here recreates exactly the unattributed
    // deleted_by state docs/OPS-unattributed-revisions-2026-08-18.md exists
    // to prevent. No other test in this file exercises the same-curator
    // case: the "already-removed" test above only asserts on deleted_at.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    // Exactly one deleted_by revision exists — the original _softDeletePerson
    // write. The cascade's own softDelete wrote none, because deleted_by
    // (ctx.user.id) did not change: confirms the fixture actually hits the
    // no-revision case the fallback exists for.
    const { rows: deletedByRevs } = await adminQuery(
      `SELECT id FROM revision WHERE table_name = 'person' AND record_id = $1
         AND field = 'deleted_by'`, [personId])
    expect(deletedByRevs).toHaveLength(1)

    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    const { rows: [after] } = await adminQuery(
      `SELECT deleted_by FROM person WHERE id = $1`, [personId])
    expect(after.deleted_by).not.toBeNull()
    expect(after.deleted_by).toBe(ctx.user.id)
  })

  it('undoing the retraction lands on ordinary soft-delete, not half-reversed exposure', async () => {
    // _retractTakedown's own docstring claims its writes are ORDINARY,
    // undoable revisions, and that undoing one is safe because it lands on
    // the ordinary soft-delete state (person hidden, contacts still hidden)
    // rather than a half-reversed state (person hidden, contacts exposed).
    // Nothing exercised that claim before this test: restoreRemoval mints a
    // FRESH group (crypto.randomUUID()), which never matches
    // takedown.group_id, so undo's takedown guard (undo.ts, keyed on
    // rev.groupId via takedownRepo.liveForGroup) does not recognise this
    // revision and lets the undo through — that is the mechanism the
    // docstring asserts, and this test is what proves it rather than just
    // reading it off the comment.
    const { tenantId, personId, ctx } = await seedTenantWithCurator()
    const contactId = await seedContact(tenantId, personId, ctx.user.id)

    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    await withTenant(tenantId, (tx) => _retractTakedown(ctx, tx, { personId }))

    // Confirm retraction actually landed before undoing it: person live,
    // contact unsuppressed.
    const { rows: [live] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(live.deleted_at).toBeNull()
    const { rows: [liveContact] } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = $1`, [contactId])
    expect(liveContact.suppressed_at).toBeNull()

    // The retraction's OWN deleted_at revision — the most recent one — must
    // NOT carry the takedown cascade's group_id, or the guard would (wrongly,
    // per the docstring's claim) refuse this undo too.
    const rev = await personRevision(personId, 'deleted_at')
    const { rows: [revRow] } = await adminQuery(
      `SELECT group_id FROM revision WHERE id = $1`, [rev.id])
    const { rows: [takedownRow] } = await adminQuery(
      `SELECT group_id FROM takedown WHERE person_id = $1`, [personId])
    expect(revRow.group_id).not.toBe(takedownRow.group_id)

    // Undo must be PERMITTED, not refused — this is what distinguishes "safe
    // because it works and lands somewhere sane" from "safe because it
    // happened to be blocked", which is the failure mode a passing-by-luck
    // test would hide.
    await expect(attemptUndo(tenantId, ctx, rev.id)).resolves.toEqual({ undone: true })

    const { rows: [after] } = await adminQuery(
      `SELECT deleted_at FROM person WHERE id = $1`, [personId])
    expect(after.deleted_at).not.toBeNull() // ordinary soft-delete state, restored

    // The assertion that matters: contacts stay unsuppressed. A
    // half-reversed state — person hidden again, contacts left exposed —
    // is exactly what the docstring claims cannot happen.
    const { rows: [contact] } = await adminQuery(
      `SELECT suppressed_at FROM contact_method WHERE id = $1`, [contactId])
    expect(contact.suppressed_at).toBeNull()
  })
})
