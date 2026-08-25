import { describe, it, expect } from 'vitest'
import { assignGenerations } from '@/lib/domain/tree-generations'
import type { TreeUnion } from '@/lib/db/queries/profile'

const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})

describe('assignGenerations', () => {
  it('a three-generation chain lands on 0, 1, 2', () => {
    const g = assignGenerations(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ])
    expect(g.byPerson.get('gran')).toBe(0)
    expect(g.byPerson.get('mum')).toBe(1)
    expect(g.byPerson.get('me')).toBe(2)
  })

  it('siblings share a generation, and so do their children', () => {
    const g = assignGenerations(['p', 'a', 'b', 'a2', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'p', childIds: ['a', 'b'] }),
      union({ unionId: 'u2', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u3', partnerAId: 'b', childIds: ['b2'] }),
    ])
    expect(g.byPerson.get('a')).toBe(g.byPerson.get('b'))
    expect(g.byPerson.get('a2')).toBe(g.byPerson.get('b2'))
    expect(g.byPerson.get('a2')).toBe(2)
  })

  it('a couple is always level', () => {
    const g = assignGenerations(['h', 'w'], [
      union({ unionId: 'u', partnerAId: 'h', partnerBId: 'w' }),
    ])
    expect(g.byPerson.get('h')).toBe(g.byPerson.get('w'))
  })

  // Longest path, not shortest. `kid` is a child of `mum` AND of `gran`'s other
  // union; shortest path would put them beside their own mother.
  it('takes the longest path when a person is reachable two ways', () => {
    const g = assignGenerations(['gran', 'mum', 'kid'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum', 'kid'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['kid'] }),
    ])
    expect(g.byPerson.get('mum')).toBe(1)
    expect(g.byPerson.get('kid')).toBe(2)
  })

  // An uncle marrying his niece. Contraction puts them in one component, so
  // they draw level and she is pulled up to him — the documented compromise.
  it('pulls a partner up to their spouse, leaving that spouse’s siblings put', () => {
    const g = assignGenerations(['gp', 'uncle', 'dad', 'niece'], [
      union({ unionId: 'u1', partnerAId: 'gp', childIds: ['uncle', 'dad'] }),
      union({ unionId: 'u2', partnerAId: 'dad', childIds: ['niece'] }),
      union({ unionId: 'u3', partnerAId: 'uncle', partnerBId: 'niece' }),
    ])
    expect(g.byPerson.get('uncle')).toBe(g.byPerson.get('niece'))
    expect(g.byPerson.get('dad')).toBe(1)
  })

  it('two disconnected families both start at 0 and get different components', () => {
    const g = assignGenerations(['a', 'a2', 'b', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u2', partnerAId: 'b', childIds: ['b2'] }),
    ])
    expect(g.byPerson.get('a')).toBe(0)
    expect(g.byPerson.get('b')).toBe(0)
    expect(g.componentOf.get('a')).not.toBe(g.componentOf.get('b'))
  })

  it('a person with no relationships is their own component at generation 0', () => {
    const g = assignGenerations(['lonely'], [])
    expect(g.byPerson.get('lonely')).toBe(0)
    expect(g.componentOf.get('lonely')).toBeDefined()
  })

  // Unreachable through the app — every write path runs a cycle guard — but a
  // chart that 500s on bad data is worse than one that draws it oddly.
  it('does not throw on a cycle, and reports it', () => {
    const g = assignGenerations(['x', 'y'], [
      union({ unionId: 'u1', partnerAId: 'x', childIds: ['y'] }),
      union({ unionId: 'u2', partnerAId: 'y', childIds: ['x'] }),
    ])
    expect(g.cyclicComponents).toBeGreaterThan(0)
    expect(g.byPerson.get('x')).toBeDefined()
    expect(g.byPerson.get('y')).toBeDefined()
  })

  it('is deterministic — same input, same output', () => {
    const build = () => assignGenerations(['a', 'b', 'c'], [
      union({ unionId: 'u1', partnerAId: 'a', partnerBId: 'b', childIds: ['c'] }),
    ])
    expect([...build().byPerson]).toEqual([...build().byPerson])
  })
})

// componentOf answers "which family", not "which couple". Getting these two
// confused split one lineage into a household per couple, each drawn as an
// unrelated family with a gap between them.
describe('assignGenerations: connected families', () => {
  it('a grandparent and their grandchild are in the SAME family', () => {
    const g = assignGenerations(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ])
    expect(g.componentOf.get('gran')).toBe(g.componentOf.get('me'))
    // ...while still occupying different generations.
    expect(g.byPerson.get('gran')).not.toBe(g.byPerson.get('me'))
  })

  it('a whole lineage with couples at every level is one family', () => {
    const g = assignGenerations(['a', 'aw', 'b', 'bw', 'c'], [
      union({ unionId: 'u1', partnerAId: 'a', partnerBId: 'aw', childIds: ['b'] }),
      union({ unionId: 'u2', partnerAId: 'b', partnerBId: 'bw', childIds: ['c'] }),
    ])
    const fam = g.componentOf.get('a')
    for (const id of ['aw', 'b', 'bw', 'c']) expect(g.componentOf.get(id)).toBe(fam)
  })

  it('genuinely unrelated families stay apart', () => {
    const g = assignGenerations(['a', 'a2', 'b', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u2', partnerAId: 'b', childIds: ['b2'] }),
    ])
    expect(g.componentOf.get('a')).toBe(g.componentOf.get('a2'))
    expect(g.componentOf.get('a')).not.toBe(g.componentOf.get('b'))
  })

  it('an in-law branch joined only by marriage counts as the same family', () => {
    const g = assignGenerations(['me', 'spouse', 'inlaw'], [
      union({ unionId: 'u1', partnerAId: 'inlaw', childIds: ['spouse'] }),
      union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'spouse' }),
    ])
    expect(g.componentOf.get('me')).toBe(g.componentOf.get('inlaw'))
  })
})
