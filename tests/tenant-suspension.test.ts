// tests/tenant-suspension.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import { activeMembership } from '@/lib/auth/current'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { loadUsableInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => { await resetDomainTables() })

describe('activeMembership on a suspended tenant', () => {
  it('returns null for an existing member, same as non-membership', async () => {
    const fixture = await seedSullivanFixture()
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['suspended-member@example.com', 'Member'],
    )
    const userId = r.rows[0].id
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [fixture.tenantId, userId],
    )

    const before = await activeMembership(userId, fixture.slug)
    expect(before).not.toBeNull()

    await db.update(tenant).set({ status: 'SUSPENDED' }).where(eq(tenant.id, fixture.tenantId))

    const after = await activeMembership(userId, fixture.slug)
    expect(after).toBeNull()
  })
})

describe('loadUsableInvite on a suspended tenant', () => {
  it('refuses an otherwise-valid invite the same way as an expired one', async () => {
    const fixture = await seedSullivanFixture()
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['inviter@example.com', 'Inviter'],
    )
    const inviterId = r.rows[0].id
    // inviteRepo.create takes no tx — invite carries no RLS (per its own
    // header: "neither invite nor membership is RLS-protected"), so this is
    // a plain call, not wrapped in withTenant.
    const { token } = await inviteRepo.create({
      tenantId: fixture.tenantId, personId: fixture.people.joseph,
      email: 'invitee@example.com', invitedBy: inviterId,
    })

    await db.update(tenant).set({ status: 'SUSPENDED' }).where(eq(tenant.id, fixture.tenantId))

    // loadUsableInvite is not exported today — exporting it is part of this
    // task, since this test and the admin suspension lever both need to
    // observe its behavior directly rather than only through acceptInvite.
    await expect(loadUsableInvite(token)).rejects.toThrow(/no longer valid/i)
  })
})
