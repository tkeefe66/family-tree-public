// tests/takedown-invites.test.ts
//
// Task 9: a takedown guard added ALONGSIDE the existing deletedAt guard in
// the three invite entry points (_sendInvite, and the loadUsableInvite
// loader shared by previewInvite/acceptInvite/acceptOpenInvite), not instead
// of it. This is defence in depth, not a hole being closed: the cascade
// (_takedownPerson) soft-deletes, so deletedAt is what actually refuses an
// invite today, and the existing tests in invite-send.test.ts /
// invite-accept.test.ts already pin that. A test that merely asserts
// refusal under an ordinary takedown proves nothing about the NEW guard,
// because deletedAt alone already explains the refusal.
//
// So every test here constructs the state the new guard exists for: a LIVE
// takedown row on a person whose deleted_at is NULL. The app itself cannot
// produce this — retraction (_retractTakedown, Task 7) is the only thing
// that clears deleted_at, and it always retracts the takedown row in the
// same transaction. We reach it only by taking the person down and then
// reaching past the app to restore person.deleted_at directly via
// adminQuery, WITHOUT retracting — pinning a backstop for a future bug
// (e.g. a retraction that clears deleted_at without also retracting) rather
// than a state today's code can reach on its own.
//
// Test-masking hazard, and why the invite is minted AFTER the takedown: the
// cascade now revokes every live invite for the person (Task 8b,
// revokeLiveForPersonInTx). An invite created BEFORE _takedownPerson runs
// would come out REVOKED, and loadUsableInvite's very first check
// (`row.status !== 'PENDING'`) would refuse it for that reason alone — the
// new takedown guard would never even run, and the test would pass for the
// wrong reason (exactly what bit the previous task). Minting the invite
// after the cascade — via seedInvite, which calls inviteRepo.create
// directly and carries none of _sendInvite's guards — keeps it PENDING and
// forces the new guard to be the thing that fires.
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { ActionError } from '@/lib/actions/context'
import { _takedownPerson } from '@/lib/actions/takedown'
import { _sendInvite, previewInvite, acceptInvite, acceptOpenInvite } from '@/lib/actions/invites'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedTenantWithCurator, seedPerson, seedInvite } from './helpers/fixtures'

async function makeUser(email: string): Promise<string> {
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
    [email, email.split('@')[0]],
  )
  return r.rows[0].id as string
}

/** Takes `personId` down, then restores person.deleted_at to NULL directly
 *  (bypassing retraction) so a live takedown row coexists with a live
 *  person — the state neither guard alone can be trusted to refuse without
 *  the other, and the state the new guard is FOR. */
async function takeDownButUndoTheSoftDelete(
  tenantId: string, ctx: Awaited<ReturnType<typeof seedTenantWithCurator>>['ctx'], personId: string,
): Promise<void> {
  await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
    personId, requestedAt: new Date(), verificationMethod: 'OTHER',
  }))
  await adminQuery(`UPDATE person SET deleted_at = NULL WHERE id = $1`, [personId])
}

describe('takedown guard in the invite paths (defence in depth)', () => {
  beforeEach(resetDomainTables)

  it('_sendInvite refuses a live takedown even when deleted_at is NULL', async () => {
    const { tenantId, ctx, curatorId } = await seedTenantWithCurator()
    const targetId = await seedPerson(tenantId, curatorId)
    await takeDownButUndoTheSoftDelete(tenantId, ctx, targetId)

    await expect(
      withTenant(tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: targetId, email: 'mary@example.com',
      })),
    ).rejects.toThrow(ActionError)
    await expect(
      withTenant(tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: targetId, email: 'mary@example.com',
      })),
    ).rejects.toThrow(/removed/i)
  })

  it('previewInvite refuses a live takedown even when deleted_at is NULL', async () => {
    const { tenantId, ctx, curatorId } = await seedTenantWithCurator()
    const targetId = await seedPerson(tenantId, curatorId)
    await takeDownButUndoTheSoftDelete(tenantId, ctx, targetId)

    // Minted AFTER the cascade — see file header for why. Bypasses
    // _sendInvite entirely (inviteRepo.create has no guards), so the row is
    // PENDING and the only thing standing between it and previewInvite is
    // the new takedown check inside loadUsableInvite.
    const { token } = await seedInvite(tenantId, targetId, curatorId)

    await expect(previewInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  it('acceptInvite refuses a live takedown even when deleted_at is NULL', async () => {
    const { tenantId, ctx, curatorId } = await seedTenantWithCurator()
    const targetId = await seedPerson(tenantId, curatorId)
    await takeDownButUndoTheSoftDelete(tenantId, ctx, targetId)

    const { token } = await seedInvite(tenantId, targetId, curatorId, { email: 'mary@example.com' })

    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  it('acceptOpenInvite refuses a live takedown even when deleted_at is NULL', async () => {
    const { tenantId, ctx, curatorId } = await seedTenantWithCurator()
    const targetId = await seedPerson(tenantId, curatorId)
    await takeDownButUndoTheSoftDelete(tenantId, ctx, targetId)

    const { token } = await seedInvite(tenantId, targetId, curatorId, { deliver: 'open' })
    const signedInUserId = await makeUser('visitor@example.com')

    await expect(acceptOpenInvite(token, signedInUserId)).rejects.toThrow(/no longer valid/i)
  })
})
