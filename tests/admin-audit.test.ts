// tests/admin-audit.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { adminAudit } from '@/lib/db/schema'
import { withAudit, recentAuditEntries } from '@/lib/admin/audit'
import { resetDomainTables, expectRejectsWith, appQuery, adminQuery } from './helpers/db'

let actorId: string

beforeEach(async () => {
  await resetDomainTables()
  // Inserted via adminQuery (the owner connection), not db.insert on the
  // app-role client: tests/admin-grant.test.ts pins that app_rw can never
  // set platform_admin, not even on INSERT (Task 1), so the app-role db
  // client has no way to create a platform-admin row at all.
  const { rows } = await adminQuery(
    `INSERT INTO app_user (email, display_name, platform_admin) VALUES ($1, $2, true) RETURNING id`,
    ['admin-audit-test@example.com', 'Admin'],
  )
  actorId = rows[0].id
})

describe('withAudit', () => {
  it('writes the audit row before running fn, and returns fn\'s result', async () => {
    const result = await withAudit(actorId, 'list-tenants', null, { note: 'test' }, async () => 42)
    expect(result).toBe(42)

    const rows = await db.select().from(adminAudit).where(eq(adminAudit.actorId, actorId))
    expect(rows).toHaveLength(1)
    expect(rows[0].action).toBe('list-tenants')
    expect(rows[0].targetTenantId).toBeNull()
  })

  it('is append-only: app_rw cannot update a row (grant + trigger)', async () => {
    await withAudit(actorId, 'list-tenants', null, {}, async () => null)
    await expectRejectsWith(
      appQuery(`UPDATE admin_audit SET action = 'x' WHERE actor_id = $1`, [actorId]),
      /permission denied/i,
    )
  })

  it('is append-only: even the table owner cannot update or delete a row (trigger)', async () => {
    // Same shape as tests/contact-access-table.test.ts and
    // tests/repos-revisions.test.ts: app_rw never held a DELETE grant on any
    // table in the first place (bootstrap-db.ts only ever grants SELECT,
    // INSERT, UPDATE), so a DELETE through appQuery would be refused by the
    // grant system before it ever reached the trigger and would prove
    // nothing about append-only-ness specifically. The trigger — which is
    // the actual thing this table shares with revision/contact_access, and
    // which no grant can bypass, not even the owner's — is exercised via
    // adminQuery instead.
    await withAudit(actorId, 'list-tenants', null, {}, async () => null)
    await expectRejectsWith(
      adminQuery(`UPDATE admin_audit SET action = 'x' WHERE actor_id = $1`, [actorId]),
      /append-only/i,
    )
    await expectRejectsWith(
      adminQuery(`DELETE FROM admin_audit WHERE actor_id = $1`, [actorId]),
      /append-only/i,
    )
  })
})

describe('recentAuditEntries', () => {
  it('returns entries newest first', async () => {
    await withAudit(actorId, 'first', null, {}, async () => null)
    await withAudit(actorId, 'second', null, {}, async () => null)
    const entries = await recentAuditEntries()
    const ours = entries.filter((e) => e.actorId === actorId)
    expect(ours[0].action).toBe('second')
    expect(ours[1].action).toBe('first')
  })
})
