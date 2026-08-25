// tests/admin-fleet.test.ts
//
// Two seeded tenants, not one — a single-tenant test cannot catch a
// cross-tenant leak in a function whose entire job is aggregating across
// tenants.
import { describe, it, expect, beforeEach } from 'vitest'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { fleetStats, tenantDetail, userDetail, userList } from '@/lib/admin/fleet'
import { adminQuery, resetDomainTables } from './helpers/db'
import { withTenant } from '@/lib/db/tenant'
import { _takedownPerson } from '@/lib/actions/takedown'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'
import { seedTenantWithCurator } from './helpers/fixtures'

let actorId: string

// platform_admin has no app-pool write path at all (tests/admin-grant.test.ts
// pins this: not even email_verified_at's narrow column grant extends to it),
// and the drizzle insert builder names every column of app_user regardless of
// which ones .values() sets (tests/app-user-grants.test.ts) — so a
// db.insert(appUser) here would fail with "permission denied for table
// app_user" no matter what fields are passed. adminQuery runs on the
// postgres role, same as every other admin-panel test's actor setup.
beforeEach(async () => {
  await resetDomainTables()
  const { rows } = await adminQuery(
    `INSERT INTO app_user (email, display_name, platform_admin) VALUES ($1, $2, true) RETURNING id`,
    ['fleet-test@example.com', 'Admin'],
  )
  actorId = rows[0].id
})

describe('fleetStats', () => {
  it('reports each tenant\'s own counts, not another\'s', async () => {
    const a = await seedSullivanFixture()
    const b = await seedSullivanFixture()

    const stats = await fleetStats(actorId)
    const aStat = stats.find((s) => s.id === a.tenantId)!
    const bStat = stats.find((s) => s.id === b.tenantId)!

    expect(aStat.people).toBe(Object.keys(a.people).length)
    expect(bStat.people).toBe(Object.keys(b.people).length)
    expect(aStat.people).toBe(bStat.people) // same fixture seeded twice
    expect(aStat.id).not.toBe(bStat.id)
  })

  it('reports status, legacy-open-invites, createdAt, and its own member count', async () => {
    const a = await seedSullivanFixture()
    const b = await seedSullivanFixture({ legacyOpenInvites: true })
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['fleet-member@example.com', 'Fleet Member'],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [a.tenantId, r.rows[0].id],
    )

    const stats = await fleetStats(actorId)
    const aStat = stats.find((s) => s.id === a.tenantId)!
    const bStat = stats.find((s) => s.id === b.tenantId)!

    expect(aStat.status).toBe('ACTIVE')
    expect(aStat.legacyOpenInvites).toBe(false)
    expect(aStat.createdAt).toBeInstanceOf(Date)
    // Just the one membership row inserted above — a's own count, not b's.
    expect(aStat.memberCount).toBe(1)
    expect(bStat.legacyOpenInvites).toBe(true)
    expect(bStat.memberCount).toBe(0)
  })
})

describe('userList', () => {
  it('reports every user with their own tenant memberships, not another\'s', async () => {
    const a = await seedSullivanFixture()
    const b = await seedSullivanFixture()
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name, platform_admin) VALUES ($1, $2, false) RETURNING id`,
      ['multi-tenant-user@example.com', 'Multi Tenant'],
    )
    const userId = r.rows[0].id
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`, [a.tenantId, userId],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`, [b.tenantId, userId],
    )

    const users = await userList(actorId)
    const found = users.find((u) => u.id === userId)!
    expect(found.tenantNames.sort()).toEqual(['Sullivan Family', 'Sullivan Family'].sort())
    expect(found.platformAdmin).toBe(false)
    expect(found.emailVerified).toBe(false)
    expect(found.createdAt).toBeInstanceOf(Date)

    // The actor itself has no memberships anywhere — must report an empty
    // list, not another user's.
    const actorRow = users.find((u) => u.id === actorId)!
    expect(actorRow.tenantNames).toEqual([])
    expect(actorRow.platformAdmin).toBe(true)
  })
})

describe('tenantDetail', () => {
  it('returns the tenant\'s own members, not another tenant\'s', async () => {
    const a = await seedSullivanFixture()
    const b = await seedSullivanFixture()
    const userId = await (async () => {
      const r = await adminQuery(
        `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
        ['member-a@example.com', 'Member A'],
      )
      return r.rows[0].id
    })()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [a.tenantId, userId],
    )

    const detail = await tenantDetail(actorId, a.tenantId)
    expect(detail?.tenant.id).toBe(a.tenantId)
    expect(detail?.members.some((m) => m.userId === userId)).toBe(true)

    const bDetail = await tenantDetail(actorId, b.tenantId)
    expect(bDetail?.members.some((m) => m.userId === userId)).toBe(false)
  })

  it('returns null for a tenant that does not exist', async () => {
    const detail = await tenantDetail(actorId, '00000000-0000-0000-0000-000000000000')
    expect(detail).toBeNull()
  })
})

describe('userDetail', () => {
  it('returns a user\'s memberships across every tenant they\'re in', async () => {
    const a = await seedSullivanFixture()
    const b = await seedSullivanFixture()
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['multi-member@example.com', 'Multi'],
    )
    const userId = r.rows[0].id
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`, [a.tenantId, userId],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`, [b.tenantId, userId],
    )

    const detail = await userDetail(actorId, userId)
    expect(detail?.memberships).toHaveLength(2)
  })

  // fleet.ts previously queried appUser/membership directly here instead of
  // going through tenantMembers()'s masking, so a takedown that hides a
  // member's identity from every other member was still visible, unmasked,
  // to a platform admin — exactly the account link the takedown feature
  // exists to hide. Self-takedown (only a curator can request one, and only
  // on themselves without also deleting their own membership — see
  // takedown.ts) is the shape that leaves a membership row to inspect;
  // same fixture and shape as tests/takedown-account-name.test.ts.
  it('masks a taken-down curator\'s name and linked-person id', async () => {
    const t = await seedTenantWithCurator()

    const before = await userDetail(actorId, t.curatorId)
    expect(before?.user.displayName).toBe('Curator')
    expect(before?.memberships[0]?.linkedPersonId).toBe(t.personId)

    await withTenant(t.tenantId, (tx) => _takedownPerson(t.ctx, tx, {
      personId: t.personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
    }))

    const after = await userDetail(actorId, t.curatorId)
    expect(after?.user.displayName).toBe(MASKED_DISPLAY_NAME)
    expect(after?.memberships[0]?.linkedPersonId).toBeNull()
  })
})
