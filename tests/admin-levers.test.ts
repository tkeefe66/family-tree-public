// tests/admin-levers.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { tenant, session } from '@/lib/db/schema'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { setTenantStatus, forceSignOut } from '@/lib/admin/levers'
import { clearRateLimit } from '@/lib/rate-limit'
import { assertRateLimit } from '@/lib/rate-limit'
import { createSession } from '@/lib/auth/sessions'
import { adminQuery, resetDomainTables } from './helpers/db'

let actorId: string

beforeEach(async () => {
  await resetDomainTables()
  // Inserted via adminQuery (the owner connection), not db.insert on the
  // app-role client: tests/admin-grant.test.ts pins that app_rw can never
  // set platform_admin, not even on INSERT (Task 1), so the app-role db
  // client has no way to create a platform-admin row at all. Matches the
  // convention already established in tests/admin-audit.test.ts and
  // tests/admin-fleet.test.ts.
  const { rows } = await adminQuery(
    `INSERT INTO app_user (email, display_name, platform_admin) VALUES ($1, $2, true) RETURNING id`,
    ['levers-test@example.com', 'Admin'],
  )
  actorId = rows[0].id
})

describe('setTenantStatus', () => {
  it('suspends and reactivates a tenant', async () => {
    const fixture = await seedSullivanFixture()
    await setTenantStatus(actorId, fixture.tenantId, 'SUSPENDED')
    let [row] = await db.select({ status: tenant.status }).from(tenant).where(eq(tenant.id, fixture.tenantId))
    expect(row.status).toBe('SUSPENDED')

    await setTenantStatus(actorId, fixture.tenantId, 'ACTIVE')
    ;[row] = await db.select({ status: tenant.status }).from(tenant).where(eq(tenant.id, fixture.tenantId))
    expect(row.status).toBe('ACTIVE')
  })
})

describe('forceSignOut', () => {
  it('revokes every session for a user', async () => {
    const r = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['forced-out@example.com', 'Target'],
    )
    const userId = r.rows[0].id
    await createSession(userId)
    await createSession(userId)

    await forceSignOut(actorId, userId)

    // revokeAllSessions sets revoked_at rather than deleting the row
    // (src/lib/auth/sessions.ts:78-81) — assert on that, not on row count.
    const rows = await db.select().from(session).where(eq(session.userId, userId))
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true)
  })
})

describe('clearRateLimit', () => {
  it('deletes rows for exactly the given key', async () => {
    // Unique per run, not a fixed literal: rate_limit_hit is deliberately
    // excluded from resetDomainTables (it's an infra table), so a fixed key
    // with a 3600s window collides with itself across repeated `npm test`
    // runs inside the same hour.
    const suffix = crypto.randomUUID().slice(0, 8)
    const keyA = `probe:key-a-${suffix}`
    const keyB = `probe:key-b-${suffix}`
    await assertRateLimit(keyA, 1, 3600)
    await assertRateLimit(keyB, 1, 3600)

    const n = await clearRateLimit(keyA)
    expect(n).toBe(1)

    // key-a is clear again; key-b is untouched and still locked.
    await expect(assertRateLimit(keyA, 1, 3600)).resolves.toBeUndefined()
    await expect(assertRateLimit(keyB, 1, 3600)).rejects.toThrow()
  })
})
