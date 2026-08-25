import { describe, it, expect, beforeEach } from 'vitest'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos'
import { resetDomainTables, adminQuery } from './helpers/db'

describe('sullivan fixture', () => {
  beforeEach(resetDomainTables)

  it('seeds 18 people with all edge cases present', async () => {
    const refs = await seedSullivanFixture()
    expect(Object.keys(refs.people)).toHaveLength(18)
    const n = await withTenant(refs.tenantId, async (tx) => (await personRepo.list(tx)).length)
    expect(n).toBe(18)
    // exactly one union with a null partner_b (unknown father) plus joseph's line
    const nulls = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1 AND partner_b_id IS NULL`, [refs.tenantId])
    expect(nulls.rows[0].n).toBe(2)
    // joseph has three names
    const names = await adminQuery(
      `SELECT count(*)::int AS n FROM person_name WHERE person_id = $1`, [refs.people.joseph])
    expect(names.rows[0].n).toBe(3)
    // exactly one preferred name per person
    const multi = await adminQuery(
      `SELECT person_id FROM person_name WHERE tenant_id = $1 AND is_preferred
       GROUP BY person_id HAVING count(*) > 1`, [refs.tenantId])
    expect(multi.rowCount).toBe(0)
  })
})
