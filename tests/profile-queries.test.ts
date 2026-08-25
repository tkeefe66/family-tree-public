import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, unionRepo } from '@/lib/db/repos'
import {
  getPersonBundle, getPersonBundleForDetails, getFocusBundle, listPeople,
  type TreeUnion,
} from '@/lib/db/queries/profile'
import { TEST_ACTOR } from './helpers/actor'

// The two partner slots are positional, and which one holds whom is an
// implementation detail of how the row was written. Every assertion about
// "who is in this union" goes through this.
const partnersOf = (u: TreeUnion) =>
  new Set([u.partnerAId, u.partnerBId].filter((id): id is string => id !== null))

let refs: SullivanRefs
beforeAll(async () => {
  refs = await seedSullivanFixture()
})

describe('getFocusBundle → graph', () => {
  it('Joseph: one parent union (Thomas⊚Margaret) holding him as its only child', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    expect(b).not.toBeNull()
    const g = b!.graph
    expect(g.focusId).toBe(refs.people.joseph)
    expect(b!.focus.displayName).toBe('Joseph Sullivan')

    expect(g.parentUnions).toHaveLength(1)
    expect(partnersOf(g.parentUnions[0])).toEqual(
      new Set([refs.people.thomas, refs.people.margaret]),
    )
    expect(g.parentUnions[0].childIds).toEqual([refs.people.joseph])
  })

  it('Joseph: cousin marriage yields 2 grandparent unions and 4 distinct grandparents, not 8', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const g = b!.graph

    expect(g.grandparentUnions).toHaveLength(2)
    const grandparents = new Set(g.grandparentUnions.flatMap((u) => [...partnersOf(u)]))
    expect(grandparents).toEqual(new Set([
      refs.people.james, refs.people.maryOBrien, refs.people.robert, refs.people.kate,
    ]))

    // Each grandparent union names the parent it produced — the edge the old
    // flat `grandparents` array threw away.
    const byUnion = new Map(g.grandparentUnions.map((u) => [u.unionId, u]))
    expect(byUnion.get(refs.unions.jamesMary)!.childIds).toContain(refs.people.thomas)
    expect(byUnion.get(refs.unions.robertKate)!.childIds).toContain(refs.people.margaret)
  })

  it('every id in the graph resolves in people, and each person is stored once', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const g = b!.graph
    const all = [...g.grandparentUnions, ...g.parentUnions, ...g.focusUnions]
    for (const u of all) {
      for (const id of [...partnersOf(u), ...u.childIds]) {
        expect(g.people[id], `unresolved id ${id}`).toBeDefined()
      }
    }
    expect(Object.keys(g.people)).toEqual([...new Set(Object.keys(g.people))])
  })

  it('James: his parent union holds all three siblings, the focus person included', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.james))
    const g = b!.graph
    expect(g.parentUnions).toHaveLength(1)
    // childIds is the union's whole sibling set. The focus person is NOT
    // filtered out the way the old flat `siblings` array filtered them: the
    // chart draws them in that row like any other child of the union.
    expect(new Set(g.parentUnions[0].childIds)).toEqual(new Set([
      refs.people.james, refs.people.robert, refs.people.ellen,
    ]))
  })

  it('Ellen: two focus unions, each with its own children', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.ellen))
    const g = b!.graph
    expect(g.focusUnions).toHaveLength(2)
    const byId = new Map(g.focusUnions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.ellenDaniel)!.childIds).toEqual([refs.people.francis])
    expect(new Set(byId.get(refs.unions.ellenGeorge)!.childIds)).toEqual(
      new Set([refs.people.alice, refs.people.francis]),
    )
  })

  it('Ellen: union status rides along — Daniel is dead, George is not', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.ellen))
    const byId = new Map(b!.graph.focusUnions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.ellenDaniel)!.status).toBe('WIDOWED')
    expect(byId.get(refs.unions.ellenGeorge)!.status).toBe('CURRENT')
  })

  it('Joseph: a partner-less union WITH a child is kept, with one slot null', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const line = b!.graph.focusUnions.find((u) => u.unionId === refs.unions.josephLine)
    expect(line, 'josephLine must survive the empty-union filter').toBeDefined()
    expect(partnersOf(line!)).toEqual(new Set([refs.people.joseph]))
    expect(line!.childIds).toEqual([refs.people.liam])
  })

  it('a union with the focus person, no second partner and no children is dropped', async () => {
    // The screenshot's "Partner not recorded" group. Note that the naive rule
    // — "both slots null" — would NOT catch this: slot A holds Liam.
    const emptyId = await withTenant(refs.tenantId, async (tx) => (await unionRepo.create(tx, {
      createdBy: TEST_ACTOR,
      tenantId: refs.tenantId, partnerAId: refs.people.liam, partnerBId: null, type: 'UNKNOWN',
    })).id)

    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.liam))
    expect(b!.graph.focusUnions.map((u) => u.unionId)).not.toContain(emptyId)
    // liamEmma has two partners and survives, so this is a filter, not a wipe.
    expect(b!.graph.focusUnions.map((u) => u.unionId)).toContain(refs.unions.liamEmma)

    // The filter is scoped to the chart: the details page still sees it, so a
    // hidden union stays reachable and deletable there.
    const pb = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.liam))
    expect(pb!.ownUnions.map((u) => u.union.id)).toContain(emptyId)
  })

  it('a two-partner union with no children is kept — the marriage is the information', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.thomas))
    const tm = b!.graph.focusUnions.find((u) => u.unionId === refs.unions.thomasMargaret)
    expect(tm).toBeDefined()
  })

  // The chart lays children out left to right in childIds order, so an
  // unordered read makes the picture rearrange itself between page loads.
  // Postgres is under no obligation to return these rows consistently, and it
  // did not: the focus person sorted ahead of her own siblings, leaving her
  // partners drawn between them.
  //
  // Stability is asserted, not a particular order. The whole fixture is seeded
  // in one transaction and now() is transaction-scoped, so every one of these
  // links shares a created_at and the uuid tiebreaker decides — deterministic,
  // but not insertion order, and pinning a specific sequence here would only
  // pin today's uuids.
  it('childIds come back in a stable order, read to read', async () => {
    const read = async () => {
      const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.james))
      return b!.graph.parentUnions[0].childIds
    }
    const first = await read()
    expect(new Set(first)).toEqual(new Set([
      refs.people.james, refs.people.robert, refs.people.ellen,
    ]))
    expect(await read()).toEqual(first)
    expect(await read()).toEqual(first)
  })

  it('returns null for a nonexistent person id', async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, crypto.randomUUID()))
    expect(bundle).toBeNull()
  })
})

describe('getPersonBundle', () => {
  it("Ellen: 2 own unions — Daniel's has [Francis], George's has [Alice, Francis]", async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.ellen))
    expect(bundle).not.toBeNull()
    const b = bundle!
    expect(b.ownUnions).toHaveLength(2)
    const byPartner = new Map(b.ownUnions.map((u) => [u.partner?.id, u]))
    const danielUnion = byPartner.get(refs.people.daniel)
    const georgeUnion = byPartner.get(refs.people.george)
    expect(danielUnion).toBeDefined()
    expect(georgeUnion).toBeDefined()
    expect(danielUnion!.children.map((c) => c.card.id)).toEqual([refs.people.francis])
    expect(new Set(georgeUnion!.children.map((c) => c.card.id))).toEqual(
      new Set([refs.people.alice, refs.people.francis]),
    )
    // child_link is present on each child entry
    for (const c of georgeUnion!.children) {
      expect(c.link.unionId).toBe(refs.unions.ellenGeorge)
      expect(c.link.personId).toBe(c.card.id)
    }
  })

  it('Daniel: parentUnions has a single union with parents [Bridget] only (unknown father, no crash)', async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.daniel))
    expect(bundle).not.toBeNull()
    const b = bundle!
    expect(b.parentUnions).toHaveLength(1)
    expect(b.parentUnions[0].parents.map((p) => p.id)).toEqual([refs.people.bridget])
  })

  it('Francis: parentUnions include BOTH ellenDaniel and ellenGeorge (one-sided-adoption child sees both)', async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.francis))
    expect(bundle).not.toBeNull()
    const b = bundle!
    expect(b.parentUnions).toHaveLength(2)
    const byUnionId = new Map(b.parentUnions.map((u) => [u.union.id, u]))
    const danielUnion = byUnionId.get(refs.unions.ellenDaniel)
    const georgeUnion = byUnionId.get(refs.unions.ellenGeorge)
    expect(danielUnion).toBeDefined()
    expect(georgeUnion).toBeDefined()
    expect(new Set(danielUnion!.parents.map((p) => p.id))).toEqual(
      new Set([refs.people.ellen, refs.people.daniel]),
    )
    expect(new Set(georgeUnion!.parents.map((p) => p.id))).toEqual(
      new Set([refs.people.ellen, refs.people.george]),
    )
  })

  it("eventPlaces contains the place referenced by Patrick's preferred birth event", async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.patrick))
    expect(bundle).not.toBeNull()
    const b = bundle!
    const birthEvent = b.events.find((e) => e.type === 'BIRTH')
    expect(birthEvent?.placeId).toBeTruthy()
    const eventPlace = b.eventPlaces[birthEvent!.placeId as string]
    expect(eventPlace?.rawText).toBe('Ballydehob, Co. Cork, Ireland')
  })

  it('returns null for a nonexistent person id', async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, crypto.randomUUID()))
    expect(bundle).toBeNull()
  })

  it("eventSources maps Thomas's non-preferred birth event to the Aunt Mary source", async () => {
    const bundle = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.thomas))
    expect(bundle).not.toBeNull()
    const b = bundle!
    const births = b.events.filter((e) => e.type === 'BIRTH')
    expect(births).toHaveLength(2)
    const auntMaryBirth = births.find((e) => e.sourceId !== null)
    expect(auntMaryBirth).toBeDefined()
    expect(auntMaryBirth!.isPreferred).toBe(false)
    expect(b.eventSources[auntMaryBirth!.sourceId as string]?.title).toBe('As told by Aunt Mary')
    // The preferred assertion carries no source — must not appear in the map's keys by accident.
    const preferredBirth = births.find((e) => e.isPreferred)
    expect(preferredBirth?.sourceId).toBeNull()
  })

  it('soft-deleted person is excluded from direct lookup, own-union children, and listPeople', async () => {
    const local = await seedSullivanFixture()
    await withTenant(local.tenantId, (tx) => personRepo.softDelete(tx, local.people.alice, TEST_ACTOR))

    const deletedLookup = await withTenant(local.tenantId, (tx) => getPersonBundle(tx, local.people.alice))
    expect(deletedLookup).toBeNull()

    const ellenBundle = await withTenant(local.tenantId, (tx) => getPersonBundle(tx, local.people.ellen))
    const georgeUnion = ellenBundle!.ownUnions.find((u) => u.partner?.id === local.people.george)
    expect(georgeUnion!.children.map((c) => c.card.id)).not.toContain(local.people.alice)
    // Francis remains (only Alice was deleted)
    expect(georgeUnion!.children.map((c) => c.card.id)).toContain(local.people.francis)

    const people = await withTenant(local.tenantId, (tx) => listPeople(tx))
    expect(people.map((p) => p.id)).not.toContain(local.people.alice)
    expect(people).toHaveLength(17)
  })
})

describe('getPersonBundleForDetails', () => {
  it('returns the bundle for a soft-deleted person, with deletedAt set — nothing lost, just hidden', async () => {
    const local = await seedSullivanFixture()
    await withTenant(local.tenantId, (tx) => personRepo.softDelete(tx, local.people.alice, TEST_ACTOR))

    const hiddenFromNormalLookup = await withTenant(
      local.tenantId, (tx) => getPersonBundle(tx, local.people.alice),
    )
    expect(hiddenFromNormalLookup).toBeNull()

    const { bundle, takenDown } = await withTenant(
      local.tenantId, (tx) => getPersonBundleForDetails(tx, local.people.alice),
    )
    expect(bundle).not.toBeNull()
    // Ordinary soft delete, not a takedown — the fact this reports is
    // narrower than "hidden from the normal lookup" above.
    expect(takenDown).toBe(false)
    const b = bundle!
    expect(b.person.id).toBe(local.people.alice)
    expect(b.person.deletedAt).not.toBeNull()
    // The name assigned by addPerson survives the soft delete untouched.
    expect(b.names.length).toBeGreaterThan(0)
  })

  it('returns null for a nonexistent person id (soft-deleted lookup is not "return anything")', async () => {
    const { bundle, takenDown } = await withTenant(
      refs.tenantId, (tx) => getPersonBundleForDetails(tx, crypto.randomUUID()),
    )
    expect(bundle).toBeNull()
    expect(takenDown).toBe(false)
  })

  it('a live (non-deleted) person still resolves, with deletedAt null', async () => {
    const { bundle, takenDown } = await withTenant(
      refs.tenantId, (tx) => getPersonBundleForDetails(tx, refs.people.ellen),
    )
    expect(bundle).not.toBeNull()
    expect(bundle!.person.deletedAt).toBeNull()
    expect(takenDown).toBe(false)
  })
})

describe('listPeople', () => {
  it('lists all non-deleted people sorted by displayName', async () => {
    const people = await withTenant(refs.tenantId, (tx) => listPeople(tx))
    expect(people).toHaveLength(18)
    const names = people.map((p) => p.displayName)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
    // Joseph appears under his ANGLICIZED preferred display name
    expect(names).toContain('Joseph Sullivan')
  })

  it('is stable across repeated calls and tie-breaks equal displayNames by id', async () => {
    const local = await seedSullivanFixture()
    const unnamedIds = await withTenant(local.tenantId, async (tx) => {
      const ids: string[] = []
      for (let i = 0; i < 3; i += 1) {
        const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId: local.tenantId, sexAtBirth: 'U' })
        ids.push(p.id)
      }
      return ids
    })

    const first = await withTenant(local.tenantId, (tx) => listPeople(tx))
    const second = await withTenant(local.tenantId, (tx) => listPeople(tx))
    expect(first.map((p) => p.id)).toEqual(second.map((p) => p.id))

    const unnamedOrder = first
      .filter((p) => p.displayName === 'Unnamed person')
      .map((p) => p.id)
    expect(unnamedOrder).toEqual([...unnamedIds].sort((a, b) => a.localeCompare(b)))
  })
})
