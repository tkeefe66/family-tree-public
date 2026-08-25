// tests/rate-limit-tenant.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { assertRateLimit } from '@/lib/rate-limit'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE rate_limit_hit CASCADE')
})

async function hits(key: string) {
  const { rows } = await adminQuery(
    'SELECT key, tenant_id FROM rate_limit_hit WHERE key = $1', [key])
  return rows
}

describe('rate_limit_hit.tenant_id', () => {
  it('is null when the caller has no tenant, which is most of them', async () => {
    await assertRateLimit('magic:email:a@example.com', 5, 3600)
    expect(await hits('magic:email:a@example.com'))
      .toEqual([{ key: 'magic:email:a@example.com', tenant_id: null }])
  })

  it('is written when the caller passes one', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('T', 'tenant-dim') RETURNING id`)
    const tenantId = (rows[0] as { id: string }).id
    await assertRateLimit('invite:user:u1', 20, 3600, tenantId)
    expect(await hits('invite:user:u1')).toEqual([{ key: 'invite:user:u1', tenant_id: tenantId }])
  })

  // The tenant dimension is a LABEL on the row, never part of the key. If it
  // silently joined the WHERE clause, one tenant's limit would stop counting
  // another's hits for the same key and the limit would be per tenant without
  // anyone deciding that.
  it('does not partition the count — the key alone still decides', async () => {
    const a = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('A', 'dim-a') RETURNING id`)
    const b = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('B', 'dim-b') RETURNING id`)
    const idA = (a.rows[0] as { id: string }).id
    const idB = (b.rows[0] as { id: string }).id

    await assertRateLimit('shared:key', 2, 3600, idA)
    await assertRateLimit('shared:key', 2, 3600, idB)
    await expect(assertRateLimit('shared:key', 2, 3600, idA)).rejects.toThrow(/rate limit exceeded/)
  })
})
