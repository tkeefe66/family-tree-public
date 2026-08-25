import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { ancestorsOf, descendantsOf } from '@/lib/db/queries/traversal'
import { resetDomainTables } from './helpers/db'

let refs: SullivanRefs
beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
})

describe('recursive traversal on a DAG', () => {
  it('terminates on the cousin-marriage fixture and dedupes shared ancestors', async () => {
    const started = Date.now()
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.joseph))
    expect(Date.now() - started).toBeLessThan(2000)
    const ids = rows.map((r) => r.id)
    // Patrick & Nora reachable via BOTH parents (thomas→james, margaret→robert) — appear once
    expect(ids.filter((id) => id === refs.people.patrick)).toHaveLength(1)
    expect(ids.filter((id) => id === refs.people.nora)).toHaveLength(1)
    // both parents and all four grandparents present
    for (const key of ['thomas', 'margaret', 'james', 'maryOBrien', 'robert', 'kate'] as const) {
      expect(ids).toContain(refs.people[key])
    }
    expect(ids).not.toContain(refs.people.joseph)
  })

  it('ancestor depths are minimum path lengths', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.joseph))
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.depth]))
    expect(byId[refs.people.thomas]).toBe(1)
    expect(byId[refs.people.patrick]).toBe(3)
    expect(typeof rows[0].depth).toBe('number')
  })

  it('descendants of Patrick include both cousin branches and the living minor', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => descendantsOf(tx, refs.people.patrick))
    const ids = rows.map((r) => r.id)
    for (const key of ['james', 'robert', 'ellen', 'thomas', 'margaret', 'joseph', 'liam', 'mia'] as const) {
      expect(ids).toContain(refs.people[key])
    }
    expect(ids.filter((id) => id === refs.people.joseph)).toHaveLength(1)
  })

  it('adopted children are included in descendants (Francis under Ellen⚭George)', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => descendantsOf(tx, refs.people.george))
    expect(rows.map((r) => r.id)).toContain(refs.people.francis)
  })

  it('respects depth cap', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.mia, 1))
    const ids = rows.map((r) => r.id)
    expect(ids).toContain(refs.people.liam)
    expect(ids).not.toContain(refs.people.joseph)
  })
})
