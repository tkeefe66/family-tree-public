import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, contactRepo } from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

describe('social contact types', () => {
  it('the live enum carries all seven values, socials last', async () => {
    const res = await adminQuery(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'contact_type' ORDER BY e.enumsortorder`)
    expect(res.rows.map((r) => r.enumlabel)).toEqual([
      'PHONE_MOBILE', 'PHONE_HOME', 'EMAIL', 'ADDRESS',
      'LINKEDIN', 'FACEBOOK', 'INSTAGRAM',
    ])
  })

  it('stores a canonical profile and dedupes three spellings to one hash', async () => {
    const { a, b, c, revealed } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const a = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'INSTAGRAM', rawValue: '@ada',
      })
      const b = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'INSTAGRAM', rawValue: 'instagram.com/ada/',
      })
      const c = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'INSTAGRAM', rawValue: 'https://www.instagram.com/Ada?hl=en',
      })
      return {
        a, b, c,
        revealed: await contactRepo.reveal(tx, a.id, {
          userId: '11111111-1111-1111-1111-111111111111', role: 'CURATOR', personId: p.id,
        }),
      }
    })
    expect(revealed).toBe('https://www.instagram.com/ada')
    expect(b.valueHash).toBe(a.valueHash)
    expect(c.valueHash).toBe(a.valueHash)
  })

  it('stores no plaintext handle in the ciphertext', async () => {
    const c = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      return contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'LINKEDIN', rawValue: 'ada-lovelace',
      })
    })
    const raw = await adminQuery(`SELECT value_encrypted FROM contact_method WHERE id = $1`, [c.id])
    expect(Buffer.from(raw.rows[0].value_encrypted).toString('latin1')).not.toContain('ada-lovelace')
  })

  it('refuses unusable input rather than storing it verbatim', async () => {
    await expect(withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      return contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'FACEBOOK', rawValue: 'https://www.linkedin.com/in/ada',
      })
    })).rejects.toThrow(/Facebook/i)
  })

  it('an email still normalizes as it always did', async () => {
    const revealed = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId })
      const c = await contactRepo.add(tx, {
        addedBy: TEST_ACTOR,
        tenantId, personId: p.id, type: 'EMAIL', rawValue: '  Ada@Example.COM ',
      })
      return contactRepo.reveal(tx, c.id, {
        userId: '11111111-1111-1111-1111-111111111111', role: 'CURATOR', personId: p.id,
      })
    })
    expect(revealed).toBe('ada@example.com')
  })
})
