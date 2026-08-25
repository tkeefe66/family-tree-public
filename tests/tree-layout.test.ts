import { describe, it, expect } from 'vitest'
import { layoutTree, computeFrame, CARD_W, CARD_H, MIN_SCALE } from '@/lib/domain/tree-layout'
import type { TreeGraph, TreeUnion } from '@/lib/db/queries/profile'

// Pure-function tests: no database, no fixture. The graphs are written out by
// hand so each case says exactly what shape it is about.

const card = (id: string) => ({ id, displayName: id, lifespan: '', sexAtBirth: 'U' as const })

const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})

const graphOf = (ids: string[], over: Partial<TreeGraph>): TreeGraph => ({
  focusId: ids[0],
  people: Object.fromEntries(ids.map((id) => [id, card(id)])),
  grandparentUnions: [], parentUnions: [], focusUnions: [], ...over,
})

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H

describe('layoutTree', () => {
  it('a lone focus person is placed, and is the anchor', () => {
    const l = layoutTree(graphOf(['me'], {}))
    expect(l.people).toHaveLength(1)
    expect(l.people[0].personId).toBe('me')
    expect(l.people[0].isFocus).toBe(true)
    expect(l.anchor.x).toBe(l.people[0].x + CARD_W / 2)
  })

  it('no two person nodes overlap, across every band', () => {
    const l = layoutTree(graphOf(
      ['me', 'sis', 'bro', 'mum', 'dad', 'gran', 'gramps', 'wife', 'kid1', 'kid2'],
      {
        grandparentUnions: [union({ unionId: 'gu', partnerAId: 'gran', partnerBId: 'gramps', childIds: ['mum'] })],
        parentUnions: [union({ unionId: 'pu', partnerAId: 'mum', partnerBId: 'dad', childIds: ['sis', 'me', 'bro'] })],
        focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['kid1', 'kid2'] })],
      },
    ))
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  it('each person appears exactly once even when they are in two unions', () => {
    // The cousin-marriage shape: one grandparent union produced both parents.
    const l = layoutTree(graphOf(['me', 'mum', 'dad', 'gran', 'gramps'], {
      grandparentUnions: [union({ unionId: 'gu', partnerAId: 'gran', partnerBId: 'gramps', childIds: ['mum', 'dad'] })],
      parentUnions: [union({ unionId: 'pu', partnerAId: 'mum', partnerBId: 'dad', childIds: ['me'] })],
    }))
    const ids = l.people.map((p) => p.personId)
    expect(ids).toEqual([...new Set(ids)])
    expect(new Set(ids)).toEqual(new Set(['me', 'mum', 'dad', 'gran', 'gramps']))
  })

  it("a union's bar spans exactly its two partners, and its junction is the midpoint", () => {
    const l = layoutTree(graphOf(['me', 'wife'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife' })],
    }))
    const u = l.unions[0]
    const [a, b] = ['me', 'wife'].map((id) => l.people.find((p) => p.personId === id)!)
    expect(u.bar).not.toBeNull()
    expect(u.bar!.x1).toBe(Math.min(a.x, b.x) + CARD_W)
    expect(u.bar!.x2).toBe(Math.max(a.x, b.x))
    expect(u.junction!.x).toBe((u.bar!.x1 + u.bar!.x2) / 2)
  })

  it('a union with one visible partner has no bar and puts its junction under that card', () => {
    const l = layoutTree(graphOf(['me', 'kid'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', childIds: ['kid'] })],
    }))
    const u = l.unions[0]
    const me = l.people.find((p) => p.personId === 'me')!
    expect(u.bar).toBeNull()
    expect(u.junction!.x).toBe(me.x + CARD_W / 2)
  })

  it('a single child produces a straight drop, not a zero-width sibling bar', () => {
    const l = layoutTree(graphOf(['me', 'wife', 'kid'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['kid'] })],
    }))
    const u = l.unions[0]
    expect(u.siblingBar).toBeNull()
    expect(u.childStubs).toHaveLength(1)
    expect(u.childStubs[0].x).toBe(u.junction!.x)
  })

  it("every child's stub lands within its union's sibling bar", () => {
    const l = layoutTree(graphOf(['me', 'wife', 'a', 'b', 'c'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['a', 'b', 'c'] })],
    }))
    const u = l.unions[0]
    expect(u.siblingBar).not.toBeNull()
    expect(u.childStubs).toHaveLength(3)
    for (const s of u.childStubs) {
      expect(s.x).toBeGreaterThanOrEqual(u.siblingBar!.x1)
      expect(s.x).toBeLessThanOrEqual(u.siblingBar!.x2)
    }
  })

  it("two unions' children do not overlap each other", () => {
    const l = layoutTree(graphOf(['me', 'w1', 'w2', 'a', 'b', 'c'], {
      focusUnions: [
        union({ unionId: 'u1', partnerAId: 'me', partnerBId: 'w1', childIds: ['a', 'b'] }),
        union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'w2', childIds: ['c'] }),
      ],
    }))
    const kids = ['a', 'b', 'c'].map((id) => l.people.find((p) => p.personId === id)!)
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        expect(overlaps(kids[i], kids[j])).toBe(false)
      }
    }
  })

  it('bounds enclose every card, with the origin normalised to zero', () => {
    const l = layoutTree(graphOf(['me', 'w1', 'w2', 'a'], {
      focusUnions: [
        union({ unionId: 'u1', partnerAId: 'me', partnerBId: 'w1', childIds: ['a'] }),
        union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'w2' }),
      ],
    }))
    expect(Math.min(...l.people.map((p) => p.x))).toBe(0)
    expect(Math.min(...l.people.map((p) => p.y))).toBe(0)
    expect(l.width).toBeGreaterThanOrEqual(Math.max(...l.people.map((p) => p.x)) + CARD_W)
    expect(l.height).toBeGreaterThanOrEqual(Math.max(...l.people.map((p) => p.y)) + CARD_H)
  })

  // Every drop leaves its junction straight down. A slanting drop is exactly
  // the ambiguity a drawn chart is supposed to remove, so the sibling bar has
  // to reach the junction even when the couple could not be centred over their
  // children.
  it('the drop from every junction is vertical — the sibling bar reaches it', () => {
    const l = layoutTree(graphOf(['me', 'w1', 'w2', 'a', 'b', 'c', 'd'], {
      focusUnions: [
        union({ unionId: 'u1', partnerAId: 'me', partnerBId: 'w1', childIds: ['a', 'b', 'c'] }),
        union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'w2', childIds: ['d'] }),
      ],
    }))
    for (const u of l.unions) {
      if (u.childStubs.length === 0) continue
      if (u.siblingBar) {
        expect(u.siblingBar.x1).toBeLessThanOrEqual(u.junction!.x)
        expect(u.siblingBar.x2).toBeGreaterThanOrEqual(u.junction!.x)
      } else {
        // No bar is only legitimate when the single child sits dead under it.
        expect(u.childStubs[0].x).toBe(u.junction!.x)
      }
    }
  })

  it("a single recorded parent's children still hang from a vertical drop", () => {
    // The junction is pinned under the one card, so it cannot move to follow
    // the children — the bar has to come to it instead.
    const l = layoutTree(graphOf(['me', 'a', 'b'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', childIds: ['a', 'b'] })],
    }))
    const u = l.unions[0]
    expect(u.bar).toBeNull()
    expect(u.siblingBar).not.toBeNull()
    expect(u.siblingBar!.x1).toBeLessThanOrEqual(u.junction!.x)
    expect(u.siblingBar!.x2).toBeGreaterThanOrEqual(u.junction!.x)
  })

  it('a tree with no ancestors starts at the top, not two empty bands down', () => {
    const l = layoutTree(graphOf(['me', 'kid'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', childIds: ['kid'] })],
    }))
    expect(l.people.find((p) => p.isFocus)!.y).toBe(0)
    expect(l.unions[0].junction!.y).toBe(CARD_H / 2)
  })

  it('ignores ids the graph has no card for rather than placing a ghost', () => {
    // buildTreeUnions nulls unresolved partner slots, but a childId whose
    // person vanished between reads would still arrive here. Drawing a card
    // for it would render an empty box with no name.
    const g = graphOf(['me', 'wife'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['ghost'] })],
    })
    const l = layoutTree(g)
    expect(l.people.map((p) => p.personId).sort()).toEqual(['me', 'wife'])
    expect(l.unions[0].childStubs).toHaveLength(0)
  })
})

describe('computeFrame', () => {
  const chart = (width: number, height: number) => ({
    width, height, anchor: { x: width / 2, y: height / 2 },
  })

  it('fits a small chart and centres it, without magnifying past 1:1', () => {
    const f = computeFrame(chart(400, 300), { width: 1200, height: 800 })
    expect(f.scale).toBe(1)
    expect(f.offset.x).toBe(400)
    expect(f.offset.y).toBe(250)
  })

  it('scales a chart that is wider than the viewport down to fit', () => {
    const f = computeFrame(chart(2000, 400), { width: 1064, height: 800 })
    // (1064 - 64) / 2000
    expect(f.scale).toBeCloseTo(0.5, 5)
    expect(f.offset.x).toBeCloseTo(32, 5)
  })

  it('fits on whichever axis binds — height, not just width', () => {
    const f = computeFrame(chart(400, 2000), { width: 1200, height: 1064 })
    expect(f.scale).toBeCloseTo(0.5, 5)
  })

  // A tree this wide cannot be fitted without taking the names below the point
  // of being readable, so the fit is abandoned rather than honoured. Not a
  // hypothetical: the Sullivan fixture takes this path on any 390px phone.
  it('stops shrinking at MIN_SCALE and centres the focus person on the axis that overflows', () => {
    const wide = { width: 20000, height: 800, anchor: { x: 15000, y: 400 } }
    const f = computeFrame(wide, { width: 1000, height: 2000 })
    expect(f.scale).toBe(MIN_SCALE)
    // x overflows (20000 * 0.4 = 8000 > 1000), so it centres on the anchor.
    expect(f.offset.x).toBe(1000 / 2 - 15000 * MIN_SCALE)
    // y does NOT overflow (800 * 0.4 = 320 < 2000), so the chart is centred
    // rather than shoved into a corner with a screenful of empty paper above.
    expect(f.offset.y).toBe((2000 - 320) / 2)
  })

  it('centres the focus person on both axes when both overflow', () => {
    const huge = { width: 20000, height: 20000, anchor: { x: 15000, y: 9000 } }
    const f = computeFrame(huge, { width: 1000, height: 800 })
    expect(f.offset.x).toBe(1000 / 2 - 15000 * MIN_SCALE)
    expect(f.offset.y).toBe(800 / 2 - 9000 * MIN_SCALE)
  })

  it('never returns a scale below MIN_SCALE, however extreme the mismatch', () => {
    for (const w of [5000, 50_000, 500_000]) {
      const f = computeFrame(chart(w, 800), { width: 390, height: 500 })
      expect(f.scale).toBeGreaterThanOrEqual(MIN_SCALE)
    }
  })

  // 390px with the chart's own 176px cards: the phone case.
  it('a two-generation chart still fits on a 390px phone viewport', () => {
    const f = computeFrame(chart(520, 400), { width: 390, height: 500 })
    expect(f.scale).toBeGreaterThanOrEqual(MIN_SCALE)
    expect(f.scale).toBeLessThan(1)
  })

  // The bug this guards: a lopsided whole-tree chart (a long run of siblings
  // on one side of the focus person) still fits whole, but box-centring its
  // bounding box has nothing to do with where the reader's own card sits —
  // it can land pinned against an edge. Off-centre anchor, generous slack
  // (fit lands at 1, chart nowhere near either viewport dimension), so there
  // is room to move the chart without cropping anything.
  it('biases toward an off-centre anchor when the whole chart still fits', () => {
    const f = computeFrame(
      { width: 600, height: 300, anchor: { x: 100, y: 150 } },
      { width: 1200, height: 800 },
    )
    expect(f.scale).toBe(1)
    // Box-centring would give (1200-600)/2 = 300; this must differ from that
    // and instead put the anchor at the viewport's horizontal centre.
    expect(f.offset.x).toBe(500)
    expect(f.offset.x + 100 * f.scale).toBe(600) // anchor lands at viewport centre
    // y already had room on both sides of centre, so it is unaffected by the
    // clamp bounds below FRAME_PAD, unlike x's forced push.
  })

  // Same idea, but the anchor sits so close to the chart's edge that
  // perfectly centring it would push the chart's far edge off-screen. The
  // clamp must win: the whole chart stays visible with at least FRAME_PAD of
  // margin, even though that leaves the anchor short of dead centre.
  it('clamps the anchor bias so the whole chart never gets cropped', () => {
    const f = computeFrame(
      { width: 600, height: 300, anchor: { x: 0, y: 150 } },
      { width: 1200, height: 800 },
    )
    expect(f.scale).toBe(1)
    // Ideal would be 1200/2 - 0 = 600, which would push the chart's right
    // edge to 1200 — no margin at all. Clamped to leave FRAME_PAD (32) on
    // the right instead: 1200 - 600 - 32 = 568.
    expect(f.offset.x).toBe(568)
    // The whole chart is still on-screen, margin intact on both sides.
    expect(f.offset.x).toBeGreaterThanOrEqual(32)
    expect(f.offset.x + 600).toBeLessThanOrEqual(1200 - 32)
  })
})

// Same case in the focused view: an ancestor couple both soft-deleted leaves a
// union with children and no partners to draw.
describe('layoutTree: a union with no visible partners', () => {
  it('draws no couple node but still joins the children', () => {
    const l = layoutTree(graphOf(['me', 'sib'], {
      parentUnions: [union({ unionId: 'pu', childIds: ['me', 'sib'] })],
    }))
    const u = l.unions[0]
    expect(u.bar).toBeNull()
    expect(u.junction).toBeNull()
    expect(u.childStubs).toHaveLength(2)
    expect(u.siblingBar).not.toBeNull()
  })
})
