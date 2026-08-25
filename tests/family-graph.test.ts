import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, unionRepo } from '@/lib/db/repos'
import { getFamilyGraph } from '@/lib/db/queries/profile'
import { TEST_ACTOR } from './helpers/actor'

let refs: SullivanRefs
beforeAll(async () => { refs = await seedSullivanFixture() })

describe('getFamilyGraph', () => {
  it('returns every live person in the tenant', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    for (const id of Object.values(refs.people)) {
      expect(g.people[id], `missing ${id}`).toBeDefined()
    }
  })

  it('returns every live union, with children attached', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    const byId = new Map(g.unions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.patrickNora)).toBeDefined()
    expect(new Set(byId.get(refs.unions.patrickNora)!.childIds)).toEqual(
      new Set([refs.people.james, refs.people.robert, refs.people.ellen]),
    )
  })

  // The whole point of "everyone": a person entered but not yet connected must
  // not silently vanish from the view that claims to show the whole family.
  it('includes a person with no relationships at all', async () => {
    const lonely = await withTenant(refs.tenantId, async (tx) =>
      (await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId: refs.tenantId, sexAtBirth: 'U' })).id)
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    expect(g.people[lonely]).toBeDefined()
    expect(g.unions.some((u) =>
      u.partnerAId === lonely || u.partnerBId === lonely || u.childIds.includes(lonely),
    )).toBe(false)
  })

  it('drops a union carrying no information', async () => {
    const emptyId = await withTenant(refs.tenantId, async (tx) => (await unionRepo.create(tx, {
      createdBy: TEST_ACTOR,
      tenantId: refs.tenantId, partnerAId: refs.people.kate, partnerBId: null, type: 'UNKNOWN',
    })).id)
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    expect(g.unions.map((u) => u.unionId)).not.toContain(emptyId)
  })

  it('every id referenced by a union resolves in people', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    for (const u of g.unions) {
      for (const id of [u.partnerAId, u.partnerBId, ...u.childIds]) {
        if (id !== null) expect(g.people[id], `unresolved ${id}`).toBeDefined()
      }
    }
  })

  it('carries union status', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    const byId = new Map(g.unions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.ellenDaniel)!.status).toBe('WIDOWED')
  })

  // Aunts, uncles and cousins are the whole reason this query exists — the
  // focus bundle never loads them at any depth.
  it('holds relatives the focus bundle can never reach', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    // From Mia: her great-aunt Ellen and Ellen's children are cousins several
    // times removed, far outside the focus view's four bands.
    expect(g.people[refs.people.mia]).toBeDefined()
    expect(g.people[refs.people.ellen]).toBeDefined()
    expect(g.people[refs.people.alice]).toBeDefined()
    expect(g.people[refs.people.francis]).toBeDefined()
  })
})
