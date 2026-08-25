import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos'
import { getFocusBundle } from '@/lib/db/queries/profile'
import { layoutTree, CARD_W, CARD_H } from '@/lib/domain/tree-layout'
import { TEST_ACTOR } from './helpers/actor'

// The seam tests. tree-layout.test.ts proves the layout is correct for graphs
// written by hand; profile-queries.test.ts proves the query returns the right
// graph. Neither notices if the two disagree about real data — a childId the
// layout cannot resolve, or a union shape no hand-written fixture happens to
// produce. These run the whole server path the page runs.

let refs: SullivanRefs
beforeAll(async () => {
  refs = await seedSullivanFixture()
})

const layoutFor = async (personId: string) => {
  const bundle = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, personId))
  expect(bundle).not.toBeNull()
  return layoutTree(bundle!.graph)
}

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H

describe('focus page data path', () => {
  // Joseph is the cousin-marriage case: his parents are first cousins, so the
  // graph is a DAG rather than a tree and the two ancestor bands share
  // structure. It is the shape most likely to place two cards on top of one
  // another.
  it('lays out the cousin-marriage fixture with no overlapping cards', async () => {
    const l = await layoutFor(refs.people.joseph)
    expect(l.people.length).toBeGreaterThan(4)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  it('every wire the chart draws lands on a card the chart also draws', async () => {
    for (const who of ['joseph', 'ellen', 'james', 'liam', 'thomas'] as const) {
      const l = await layoutFor(refs.people[who])
      const placed = new Set(l.people.map((p) => p.personId))
      for (const u of l.unions) {
        for (const stub of u.childStubs) {
          expect(placed.has(stub.personId), `${who}: stub for unplaced ${stub.personId}`).toBe(true)
        }
        // A drop that does not reach its sibling bar is the slanting-line
        // defect this chart exists to remove.
        if (u.childStubs.length > 0 && u.siblingBar) {
          expect(u.siblingBar.x1).toBeLessThanOrEqual(u.junction!.x)
          expect(u.siblingBar.x2).toBeGreaterThanOrEqual(u.junction!.x)
        }
      }
    }
  })

  it('Ellen: her two unions are drawn distinctly — one current, one ended', async () => {
    const l = await layoutFor(refs.people.ellen)
    const statuses = new Set(l.unions
      .filter((u) => u.band === 2)
      .map((u) => u.status))
    // Daniel is dead in the fixture, George is not. If both read the same the
    // chart is back to showing two equal partners.
    expect(statuses.has('CURRENT')).toBe(true)
    expect(statuses.has('WIDOWED')).toBe(true)
  })

  it('lays out a person with no relatives at all', async () => {
    const soloId = await withTenant(refs.tenantId, async (tx) =>
      (await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId: refs.tenantId, sexAtBirth: 'U' })).id)
    const l = await layoutFor(soloId)
    expect(l.people).toHaveLength(1)
    expect(l.people[0].personId).toBe(soloId)
    expect(l.unions).toHaveLength(0)
    // No empty bands above them.
    expect(l.people[0].y).toBe(0)
  })
})
