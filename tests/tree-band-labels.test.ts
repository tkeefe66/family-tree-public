import { describe, it, expect } from 'vitest'
import { bandLabelFor } from '@/app/(authed)/t/[slug]/tree/page'

// "Generation 6" tells a screen-reader user nothing about their own family, so
// the whole-tree view names bands by their distance from the viewer. Eight
// branches, most of which a browser test cannot reach without a tree deep
// enough in both directions.

describe('bandLabelFor', () => {
  const label = bandLabelFor(3)

  it('names the viewer’s own row', () => {
    expect(label(3)).toBe('Your generation')
  })

  it('names three generations up by relationship', () => {
    expect(label(2)).toBe("Your parents' generation")
    expect(label(1)).toBe("Your grandparents' generation")
    expect(label(0)).toBe("Your great-grandparents' generation")
  })

  it('names two generations down by relationship', () => {
    expect(label(4)).toBe("Your children's generation")
    expect(label(5)).toBe("Your grandchildren's generation")
  })

  // Past great-grandparents English runs out of comfortable words, and
  // "great-great-great-grandparents" is worse to hear than a count.
  it('counts beyond the range that has a comfortable name', () => {
    expect(bandLabelFor(5)(1)).toBe('4 generations above you')
    expect(label(6)).toBe('3 generations below you')
  })

  // A member who has not been linked to anyone in the tree has no relationship
  // to describe, so the labels say what they can rather than inventing one.
  it('falls back to a plain count when the viewer is not in the tree', () => {
    const plain = bandLabelFor(null)
    expect(plain(0)).toBe('Generation 1')
    expect(plain(5)).toBe('Generation 6')
  })
})
