import { describe, it, expect } from 'vitest'
import { buildBigFamilyGraph } from '@/lib/fixtures/big-tree'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { CARD_W } from '@/lib/domain/tree-layout'

// Two ceilings, and they are different numbers: where the layout stops being
// FAST, and where the fitted view stops being READABLE. The second arrives
// first. Measured, then written into docs/GATE-whole-tree-view.md.

describe('whole-tree layout at scale', () => {
  for (const size of [100, 500, 1000]) {
    it(`lays out ~${size} people, and reports its cost`, () => {
      const g = buildBigFamilyGraph(size)
      const t0 = performance.now()
      const l = layoutWholeTree(g, null)
      const ms = performance.now() - t0
      const fit = 1280 / l.width
      console.log(
        `${Object.keys(g.people).length} people: ${ms.toFixed(1)}ms | `
        + `${Math.round(l.width)}x${Math.round(l.height)} units | `
        + `fit-to-1280 scale ${fit.toFixed(3)} | `
        + `name height at fit ${(18 * fit).toFixed(1)}px`)
      expect(l.people).toHaveLength(Object.keys(g.people).length)
    })
  }

  // A budget, not a benchmark: this exists so a change that makes the layout
  // quadratic fails rather than merely feeling slow.
  it('stays under 2 seconds for 1000 people', () => {
    const g = buildBigFamilyGraph(1000)
    const t0 = performance.now()
    layoutWholeTree(g, null)
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('still places every card without overlap at 500 people', () => {
    const l = layoutWholeTree(buildBigFamilyGraph(500), null)
    const byRow = new Map<number, number[]>()
    for (const p of l.people) {
      const list = byRow.get(p.y) ?? []
      list.push(p.x)
      byRow.set(p.y, list)
    }
    for (const xs of byRow.values()) {
      xs.sort((a, b) => a - b)
      for (let i = 1; i < xs.length; i++) {
        expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(CARD_W)
      }
    }
  })
})
