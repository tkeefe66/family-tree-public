import { describe, it, expect, beforeEach } from 'vitest'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { adminQuery, resetDomainTables } from './helpers/db'

describe('story prompt + uncertainty columns', () => {
  let tenantId: string
  beforeEach(async () => {
    await resetDomainTables()
    tenantId = (await seedSullivanFixture()).tenantId
  })

  it('defaults a new story to the STORY prompt, certain and not deleted', async () => {
    const r = await adminQuery(
      `INSERT INTO story (tenant_id, subject_type, body_text)
       VALUES ($1, 'NONE', 'x')
       RETURNING prompt, is_uncertain, deleted_at`, [tenantId])
    expect(r.rows[0]).toMatchObject({ prompt: 'STORY', is_uncertain: false, deleted_at: null })
  })

  it('accepts every prompt value and rejects an unknown one', async () => {
    for (const p of ['LIKE', 'FUN', 'SAYING', 'STORY']) {
      const r = await adminQuery(
        `INSERT INTO story (tenant_id, subject_type, prompt, body_text)
         VALUES ($1, 'NONE', $2, 'x') RETURNING prompt`, [tenantId, p])
      expect(r.rows[0].prompt).toBe(p)
    }
    await expect(adminQuery(
      `INSERT INTO story (tenant_id, subject_type, prompt, body_text)
       VALUES ($1, 'NONE', 'NOPE', 'x')`, [tenantId])).rejects.toThrow()
  })

  it('defaults an event to certain', async () => {
    const r = await adminQuery(
      `INSERT INTO event (tenant_id, subject_type, subject_id, type)
       VALUES ($1, 'PERSON', gen_random_uuid(), 'OTHER') RETURNING is_uncertain`, [tenantId])
    expect(r.rows[0].is_uncertain).toBe(false)
  })
})
