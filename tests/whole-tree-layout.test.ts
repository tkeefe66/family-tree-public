import { describe, it, expect } from 'vitest'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { CARD_W, CARD_H } from '@/lib/domain/tree-layout'
import type { FamilyGraph, TreeUnion } from '@/lib/db/queries/profile'

// Pure-function tests: no database. Graphs are written out by hand so each case
// says exactly what shape it is about.

const card = (id: string) => ({ id, displayName: id, lifespan: '', sexAtBirth: 'U' as const })
const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})
const graphOf = (ids: string[], unions: TreeUnion[]): FamilyGraph => ({
  people: Object.fromEntries(ids.map((id) => [id, card(id)])),
  unions,
})
const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H

describe('layoutWholeTree', () => {
  it('places every person exactly once', () => {
    const l = layoutWholeTree(graphOf(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ]), null)
    expect(l.people.map((p) => p.personId).sort()).toEqual(['gran', 'me', 'mum'])
  })

  it('generations become rows, top to bottom', () => {
    const l = layoutWholeTree(graphOf(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ]), null)
    const y = (id: string) => l.people.find((p) => p.personId === id)!.y
    expect(y('gran')).toBeLessThan(y('mum'))
    expect(y('mum')).toBeLessThan(y('me'))
  })

  it('no two cards overlap, across a branching family', () => {
    const l = layoutWholeTree(graphOf(
      ['gp1', 'gp2', 'a', 'b', 'aw', 'bw', 'a1', 'a2', 'b1'],
      [
        union({ unionId: 'g', partnerAId: 'gp1', partnerBId: 'gp2', childIds: ['a', 'b'] }),
        union({ unionId: 'ua', partnerAId: 'a', partnerBId: 'aw', childIds: ['a1', 'a2'] }),
        union({ unionId: 'ub', partnerAId: 'b', partnerBId: 'bw', childIds: ['b1'] }),
      ]), null)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  // The whole reason this view exists.
  it('aunts, uncles and cousins are all present, and level with their kin', () => {
    const l = layoutWholeTree(graphOf(
      ['gp', 'mum', 'aunt', 'me', 'cousin'],
      [
        union({ unionId: 'g', partnerAId: 'gp', childIds: ['mum', 'aunt'] }),
        union({ unionId: 'm', partnerAId: 'mum', childIds: ['me'] }),
        union({ unionId: 'a', partnerAId: 'aunt', childIds: ['cousin'] }),
      ]), 'me')
    const ids = l.people.map((p) => p.personId)
    expect(ids).toContain('aunt')
    expect(ids).toContain('cousin')
    const y = (id: string) => l.people.find((p) => p.personId === id)!.y
    expect(y('me')).toBe(y('cousin'))
    expect(y('mum')).toBe(y('aunt'))
  })

  it('disconnected families do not overlap each other', () => {
    const l = layoutWholeTree(graphOf(['a', 'a2', 'b', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u2', partnerAId: 'b', childIds: ['b2'] }),
    ]), null)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j])).toBe(false)
      }
    }
  })

  it('someone with no relationships is still drawn', () => {
    const l = layoutWholeTree(graphOf(['lonely'], []), null)
    expect(l.people).toHaveLength(1)
    expect(l.people[0].personId).toBe('lonely')
  })

  it('marks the focus person and anchors on them', () => {
    const l = layoutWholeTree(graphOf(['a', 'b'], [
      union({ unionId: 'u', partnerAId: 'a', partnerBId: 'b' }),
    ]), 'b')
    const b = l.people.find((p) => p.personId === 'b')!
    expect(b.isFocus).toBe(true)
    expect(l.anchor.x).toBe(b.x + CARD_W / 2)
  })

  it('every stub lands within its sibling bar', () => {
    const l = layoutWholeTree(graphOf(['p', 'q', 'a', 'b', 'c'], [
      union({ unionId: 'u', partnerAId: 'p', partnerBId: 'q', childIds: ['a', 'b', 'c'] }),
    ]), null)
    const u = l.unions[0]
    expect(u.siblingBar).not.toBeNull()
    for (const s of u.childStubs) {
      expect(s.x).toBeGreaterThanOrEqual(u.siblingBar!.x1)
      expect(s.x).toBeLessThanOrEqual(u.siblingBar!.x2)
    }
  })

  // Every drop leaves its junction straight down, same invariant the focus
  // layout holds. A slanting drop is the ambiguity a drawn chart removes.
  it('the drop from every junction is vertical', () => {
    const l = layoutWholeTree(graphOf(['p', 'q', 'a', 'b', 'c'], [
      union({ unionId: 'u', partnerAId: 'p', partnerBId: 'q', childIds: ['a', 'b', 'c'] }),
    ]), null)
    for (const u of l.unions) {
      if (u.childStubs.length === 0) continue
      if (u.siblingBar) {
        expect(u.siblingBar.x1).toBeLessThanOrEqual(u.junction!.x)
        expect(u.siblingBar.x2).toBeGreaterThanOrEqual(u.junction!.x)
      } else {
        expect(u.childStubs[0].x).toBe(u.junction!.x)
      }
    }
  })

  it('is deterministic — the same graph lays out identically twice', () => {
    const g = graphOf(['gp', 'a', 'b', 'a1'], [
      union({ unionId: 'g', partnerAId: 'gp', childIds: ['a', 'b'] }),
      union({ unionId: 'ua', partnerAId: 'a', childIds: ['a1'] }),
    ])
    const one = layoutWholeTree(g, null)
    const two = layoutWholeTree(g, null)
    expect(one.people).toEqual(two.people)
    expect(one.unions).toEqual(two.unions)
  })

  it('normalises the origin to zero', () => {
    const l = layoutWholeTree(graphOf(['a', 'b'], [
      union({ unionId: 'u', partnerAId: 'a', childIds: ['b'] }),
    ]), null)
    expect(Math.min(...l.people.map((p) => p.x))).toBe(0)
    expect(Math.min(...l.people.map((p) => p.y))).toBe(0)
  })
})

// The bug this guards: without a focus-aware climb, a "bridge" person —
// someone who married into a family the layout reaches from a different
// root — gets claimed by whichever root's walk visits them first, and the
// OTHER root's ancestors end up centred over only their own remaining
// children, disconnected from where the bridge person actually landed.
// This is exactly Diana Keefe's shape: she is the only child of one couple,
// but marries into a family with its own, larger sibling group.
describe('layoutWholeTree: climbing from a focus with two unequal ancestor lines', () => {
  const centerOf = (l: ReturnType<typeof layoutWholeTree>, id: string) =>
    (l.people.find((p) => p.personId === id)!.x) + CARD_W / 2

  const build = () => layoutWholeTree(graphOf(
    ['pgp1', 'pgp2', 'sib1', 'sib2', 'father', 'mgp1', 'mgp2', 'mother', 'focus'],
    [
      // father has two siblings — a larger family than mother's side.
      union({
        unionId: 'p', partnerAId: 'pgp1', partnerBId: 'pgp2',
        childIds: ['sib1', 'father', 'sib2'],
      }),
      // mother is an only child — the bridge with nothing to "steal" toward.
      union({ unionId: 'm', partnerAId: 'mgp1', partnerBId: 'mgp2', childIds: ['mother'] }),
      union({ unionId: 'fm', partnerAId: 'father', partnerBId: 'mother', childIds: ['focus'] }),
    ],
  ), 'focus')

  it('centres the focus under the midpoint of their own two parents', () => {
    const l = build()
    const parentsCenter = (centerOf(l, 'father') + centerOf(l, 'mother')) / 2
    expect(parentsCenter).toBeCloseTo(centerOf(l, 'focus'), 5)
  })

  it("keeps the bridging parent's own ancestors centred on THEM, not orphaned", () => {
    const l = build()
    // mother is an only child, so her parents must centre on exactly her
    // position — the failure mode this guards is mgp1/mgp2 landing centred
    // on nothing, off wherever father's larger family happened to leave them.
    const grandparentsCenter = (centerOf(l, 'mgp1') + centerOf(l, 'mgp2')) / 2
    expect(grandparentsCenter).toBeCloseTo(centerOf(l, 'mother'), 5)
  })

  it("centres father's parents over ALL of father's siblings, not just father", () => {
    const l = build()
    const childLeft = Math.min(centerOf(l, 'sib1'), centerOf(l, 'father'), centerOf(l, 'sib2'))
    const childRight = Math.max(centerOf(l, 'sib1'), centerOf(l, 'father'), centerOf(l, 'sib2'))
    const grandparentsCenter = (centerOf(l, 'pgp1') + centerOf(l, 'pgp2')) / 2
    expect(grandparentsCenter).toBeCloseTo((childLeft + childRight) / 2, 5)
  })

  it("puts father's whole line on the opposite side from mother's whole line", () => {
    const l = build()
    const focusX = centerOf(l, 'focus')
    const fatherSide = Math.sign(centerOf(l, 'father') - focusX)
    // Every card in father's family sits on the same side of the focus as
    // father himself — the fan widens outward, it never re-crosses.
    for (const id of ['pgp1', 'pgp2', 'sib1', 'sib2']) {
      expect(Math.sign(centerOf(l, id) - focusX)).toBe(fatherSide)
    }
    const motherSide = Math.sign(centerOf(l, 'mother') - focusX)
    expect(motherSide).toBe(-fatherSide)
    // Mother is an only child, so her parents straddle her own position with
    // no sibling-span slack — in this graph's exact numbers that puts one of
    // them precisely on the focus's own centre line. That's not a re-cross
    // into father's side, so allow 0 as well as motherSide's sign.
    for (const id of ['mgp1', 'mgp2']) {
      expect((centerOf(l, id) - focusX) * motherSide).toBeGreaterThanOrEqual(0)
    }
  })

  it('still leaves no two cards overlapping', () => {
    const l = build()
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })
})

// The bug this guards: once the focus's own ancestor line is climbed and
// centred, everything else the whole-tree page draws — in-law families,
// cousins joined only by marriage — is unrelated to that line by blood. The
// first version of the climb placed all of it to the right, one branch after
// another, so the focus stayed pinned to the page's left edge regardless of
// how well-centred their own ancestors were.
describe('layoutWholeTree: balancing unrelated branches around a focus', () => {
  const centerOf = (l: ReturnType<typeof layoutWholeTree>, id: string) =>
    (l.people.find((p) => p.personId === id)!.x) + CARD_W / 2

  // Focus has no recorded ancestors, so their own span is just their own
  // card — everything else in the graph is an unrelated branch reached only
  // by the fallback placement, not the climb.
  const graph = (): FamilyGraph => graphOf(
    ['focus', 'gp1', 'gp2', 'gc1', 'gc2', 'gc3', 'm1', 'm2', 'lone1', 'lone2'],
    [
      // The widest branch: a couple with three children.
      union({ unionId: 'big', partnerAId: 'gp1', partnerBId: 'gp2', childIds: ['gc1', 'gc2', 'gc3'] }),
      // A smaller branch: a childless couple.
      union({ unionId: 'med', partnerAId: 'm1', partnerBId: 'm2', childIds: [] }),
      // Two more, each a single person with no recorded family at all.
    ],
  )
  const branches: Record<string, string[]> = {
    big: ['gp1', 'gp2', 'gc1', 'gc2', 'gc3'],
    med: ['m1', 'm2'],
    lone1: ['lone1'],
    lone2: ['lone2'],
  }

  it('places every person exactly once with no overlaps', () => {
    const l = layoutWholeTree(graph(), 'focus')
    expect(l.people.map((p) => p.personId).sort()).toEqual(
      Object.keys(graph().people).sort(),
    )
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  it('keeps each unrelated branch entirely on one side of the focus, never straddling it', () => {
    const l = layoutWholeTree(graph(), 'focus')
    const focusX = centerOf(l, 'focus')
    for (const ids of Object.values(branches)) {
      const signs = ids.map((id) => Math.sign(centerOf(l, id) - focusX))
      expect(new Set(signs).size, `branch ${ids.join(',')} straddles the focus`).toBe(1)
    }
  })

  it('splits branches across both sides instead of piling all of them on one', () => {
    const l = layoutWholeTree(graph(), 'focus')
    const focusX = centerOf(l, 'focus')
    const sideOf = (ids: string[]) => Math.sign(centerOf(l, ids[0]) - focusX)
    const sides = Object.values(branches).map(sideOf)
    expect(new Set(sides).size, 'every unrelated branch landed on the same side').toBe(2)
  })

  it('keeps the two sides within one branch-width of each other', () => {
    const l = layoutWholeTree(graph(), 'focus')
    const focusX = centerOf(l, 'focus')
    const widthOf = (ids: string[]) => {
      const xs = ids.map((id) => l.people.find((p) => p.personId === id)!.x)
      return Math.max(...xs) + CARD_W - Math.min(...xs)
    }
    let leftWidth = 0
    let rightWidth = 0
    let maxWidth = 0
    for (const ids of Object.values(branches)) {
      const width = widthOf(ids)
      maxWidth = Math.max(maxWidth, width)
      if (centerOf(l, ids[0]) - focusX < 0) leftWidth += width
      else rightWidth += width
    }
    expect(Math.abs(leftWidth - rightWidth)).toBeLessThanOrEqual(maxWidth)
  })
})

// A union whose partners are both gone — soft-deleted, or never recorded —
// still has children, so it survives the empty-union filter. It used to render
// a junction at x=88 in the top row: a dot in the corner of the chart with a
// line running to children several generations below it.
describe('layoutWholeTree: a union with no visible partners', () => {
  const orphaned = () => layoutWholeTree(
    graphOf(['a', 'b'], [union({ unionId: 'u', childIds: ['a', 'b'] })]), null,
  )

  it('draws no couple node, because there is no couple to draw', () => {
    const u = orphaned().unions[0]
    expect(u.bar).toBeNull()
    expect(u.junction).toBeNull()
  })

  it('still joins the children, because they are still siblings', () => {
    const u = orphaned().unions[0]
    expect(u.childStubs).toHaveLength(2)
    expect(u.siblingBar).not.toBeNull()
  })

  it('does not strand a marker in the top row', () => {
    const l = orphaned()
    // Both children are the topmost generation; nothing should sit above them.
    const topY = Math.min(...l.people.map((p) => p.y))
    expect(l.people.every((p) => p.y === topY)).toBe(true)
  })
})
