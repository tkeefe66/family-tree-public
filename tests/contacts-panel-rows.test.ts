import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { getContactsForPerson } from '@/lib/db/queries/contacts'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

const USER = '11111111-1111-1111-1111-111111111111'

describe('getContactsForPerson', () => {
  it('returns masked values and never the plaintext', async () => {
    const rows = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      await contactRepo.add(tx, { addedBy: TEST_ACTOR, tenantId, personId: p.id, type: 'EMAIL', rawValue: 'ada.lovelace@example.com' })
      await contactRepo.add(tx, { addedBy: TEST_ACTOR, tenantId, personId: p.id, type: 'INSTAGRAM', rawValue: '@adalovelace' })
      return getContactsForPerson(tx, p.id, { userId: USER, role: 'CURATOR', personId: p.id })
    })
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain('ada.lovelace@example.com')
    expect(serialized).not.toContain('adalovelace')
    expect(rows.map((r) => r.masked).sort()).toEqual(['a•••@example.com', 'instagram.com/ad•••'])
  })

  it('labels each type in words a reader recognizes', async () => {
    const rows = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      await contactRepo.add(tx, { addedBy: TEST_ACTOR, tenantId, personId: p.id, type: 'LINKEDIN', rawValue: 'ada-lovelace' })
      return getContactsForPerson(tx, p.id, { userId: USER, role: 'CURATOR', personId: p.id })
    })
    expect(rows[0].label).toBe('LinkedIn')
  })

  it('reports canWrite per the write rule, not the read rule', async () => {
    const { asOther, asOwner } = await withTenant(tenantId, async (tx) => {
      const subject = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const other = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      await contactRepo.add(tx, { addedBy: TEST_ACTOR, tenantId, personId: subject.id, type: 'EMAIL', rawValue: 'a@example.com' })
      return {
        asOther: await getContactsForPerson(tx, subject.id, { userId: USER, role: 'MEMBER', personId: other.id }),
        asOwner: await getContactsForPerson(tx, subject.id, { userId: USER, role: 'MEMBER', personId: subject.id }),
      }
    })
    expect(asOther[0].canWrite).toBe(false)
    expect(asOwner[0].canWrite).toBe(true)
  })
})
