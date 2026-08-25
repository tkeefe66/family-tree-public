import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { appendOnlyGrantProblem } from '@/lib/backup/append-only-grants'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { contactAccess } from '@/lib/db/schema'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
let otherTenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const a = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('A', 'a') RETURNING id`)
  const b = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('B', 'b') RETURNING id`)
  tenantId = a.rows[0].id
  otherTenantId = b.rows[0].id
})

async function seedContact(tid: string): Promise<string> {
  return withTenant(tid, async (tx) => {
    const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId: tid })
    const c = await contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId: tid, personId: p.id, type: 'EMAIL', rawValue: 'ada@example.com',
    })
    return c.id
  })
}

describe('contact_access', () => {
  it('accepts an insert inside its tenant', async () => {
    const contactId = await seedContact(tenantId)
    await withTenant(tenantId, async (tx) => {
      await tx.insert(contactAccess).values({ tenantId, contactId, viewerId: null })
    })
    const rows = await adminQuery(`SELECT contact_id FROM contact_access`)
    expect(rows.rows.map((r) => r.contact_id)).toEqual([contactId])
  })

  it('is invisible across tenants (RLS)', async () => {
    const contactId = await seedContact(tenantId)
    await withTenant(tenantId, async (tx) => {
      await tx.insert(contactAccess).values({ tenantId, contactId, viewerId: null })
    })
    const seen = await withTenant(otherTenantId, (tx) => tx.select().from(contactAccess))
    expect(seen).toHaveLength(0)
  })

  it('refuses UPDATE and DELETE even as the table owner', async () => {
    const contactId = await seedContact(tenantId)
    await withTenant(tenantId, async (tx) => {
      await tx.insert(contactAccess).values({ tenantId, contactId, viewerId: null })
    })
    await expect(adminQuery(`UPDATE contact_access SET viewer_id = NULL`))
      .rejects.toThrow(/append-only/)
    await expect(adminQuery(`DELETE FROM contact_access`))
      .rejects.toThrow(/append-only/)
  })

  it('refuses UPDATE to the app role too, by grant as well as by trigger', async () => {
    const grants = await adminQuery(
      `SELECT privilege_type FROM information_schema.table_privileges
        WHERE table_name = 'contact_access' AND grantee = 'app_rw' ORDER BY privilege_type`)
    // Routed through appendOnlyGrantProblem rather than a bare `not.toContain('UPDATE')`:
    // that shape passes vacuously on an empty grant list (missing table, wrong role,
    // a query that silently matched nothing), which is exactly the false pass
    // appendOnlyGrantProblem exists to reject. One rule governs both this test and
    // the restore drill's Check 5.
    const privileges = grants.rows.map((r) => r.privilege_type as string)
    expect(appendOnlyGrantProblem('contact_access', privileges)).toBeNull()
  })

  it('the app role can still write and read it', async () => {
    const contactId = await seedContact(tenantId)
    const rows = await withTenant(tenantId, async (tx) => {
      await tx.insert(contactAccess).values({ tenantId, contactId, viewerId: null })
      return tx.select().from(contactAccess).where(sql`true`)
    })
    expect(rows).toHaveLength(1)
  })
})
