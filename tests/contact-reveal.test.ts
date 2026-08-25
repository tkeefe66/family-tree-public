import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { ContactAccessDenied } from '@/lib/db/repos/contacts'
import { contactAccess } from '@/lib/db/schema'
import type { ContactViewer } from '@/lib/db/queries/contact-permissions'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

const USER = '11111111-1111-1111-1111-111111111111'

async function seed(visibility: 'MEMBERS' | 'CURATORS' | 'SELF') {
  return withTenant(tenantId, async (tx) => {
    const subject = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    const other = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
    const c = await contactRepo.add(tx, {
      addedBy: TEST_ACTOR,
      tenantId, personId: subject.id, type: 'EMAIL', rawValue: 'ada@example.com', visibility,
    })
    return { contactId: c.id, subjectId: subject.id, otherId: other.id }
  })
}

describe('contactRepo.reveal', () => {
  it('returns the value and records exactly one access row', async () => {
    const { contactId, otherId } = await seed('MEMBERS')
    const viewer: ContactViewer = { userId: USER, role: 'MEMBER', personId: otherId }
    const value = await withTenant(tenantId, (tx) => contactRepo.reveal(tx, contactId, viewer))
    expect(value).toBe('ada@example.com')
    const log = await adminQuery(
      `SELECT contact_id, viewer_id FROM contact_access WHERE contact_id = $1`, [contactId])
    expect(log.rowCount).toBe(1)
    expect(log.rows[0].viewer_id).toBe(USER)
  })

  it('records one row per reveal, so repeated looks are all visible', async () => {
    const { contactId, otherId } = await seed('MEMBERS')
    const viewer: ContactViewer = { userId: USER, role: 'MEMBER', personId: otherId }
    await withTenant(tenantId, async (tx) => {
      await contactRepo.reveal(tx, contactId, viewer)
      await contactRepo.reveal(tx, contactId, viewer)
    })
    const log = await adminQuery(`SELECT 1 FROM contact_access WHERE contact_id = $1`, [contactId])
    expect(log.rowCount).toBe(2)
  })

  it('refuses a SELF contact to a curator, and logs nothing when it refuses', async () => {
    const { contactId, otherId } = await seed('SELF')
    const curator: ContactViewer = { userId: USER, role: 'CURATOR', personId: otherId }
    await expect(withTenant(tenantId, (tx) => contactRepo.reveal(tx, contactId, curator)))
      .rejects.toThrow(ContactAccessDenied)
    const log = await adminQuery(`SELECT 1 FROM contact_access WHERE contact_id = $1`, [contactId])
    expect(log.rowCount).toBe(0)
  })

  // Deliberately NOT the repo-wide "adminQuery after withTenant resolves"
  // shape used by the test above: a thrown ContactAccessDenied rolls back the
  // whole transaction, so an adminQuery run afterwards sees zero
  // contact_access rows *regardless of whether the insert ran before or
  // after the permission check* — rollback erases the evidence either way.
  // That makes the test above assert the right externally-observable
  // outcome without being able to prove the internal ordering.
  //
  // This test proves the ordering instead, by reading mid-transaction: it
  // absorbs reveal's rejection with `expect(...).rejects`, so the withTenant
  // callback itself does not throw and the transaction is never rolled back.
  // A plain JS throw (ContactAccessDenied has no failed SQL statement behind
  // it) does not abort the Postgres transaction, so the tx.select() below
  // still runs against live, uncommitted state. If reveal ever inserted the
  // contact_access row before checking mayReadContact, this row would be
  // visible right here, before any rollback could hide it.
  it('never inserts contact_access before the permission check runs, provable mid-transaction', async () => {
    const { contactId, otherId } = await seed('SELF')
    const curator: ContactViewer = { userId: USER, role: 'CURATOR', personId: otherId }
    await withTenant(tenantId, async (tx) => {
      await expect(contactRepo.reveal(tx, contactId, curator)).rejects.toThrow(ContactAccessDenied)
      const rows = await tx.select().from(contactAccess).where(eq(contactAccess.contactId, contactId))
      expect(rows).toHaveLength(0)
    })
  })

  it('allows the owner to reveal their own SELF contact', async () => {
    const { contactId, subjectId } = await seed('SELF')
    const owner: ContactViewer = { userId: USER, role: 'MEMBER', personId: subjectId }
    const value = await withTenant(tenantId, (tx) => contactRepo.reveal(tx, contactId, owner))
    expect(value).toBe('ada@example.com')
  })

  it('refuses a suppressed contact even for a permitted viewer', async () => {
    const { contactId, otherId } = await seed('MEMBERS')
    const viewer: ContactViewer = { userId: USER, role: 'CURATOR', personId: otherId }
    await withTenant(tenantId, (tx) => contactRepo.suppress(tx, contactId, USER))
    await expect(withTenant(tenantId, (tx) => contactRepo.reveal(tx, contactId, viewer)))
      .rejects.toThrow(ContactAccessDenied)
  })
})
