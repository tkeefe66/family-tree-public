import { describe, it, expect } from 'vitest'
import { nextStepPath, NEXT_STEPS } from '@/app/(authed)/t/[slug]/person/[id]/add/[relation]/_components/relation'

// The distinction this pins is a correctness one, not a cosmetic one: "add
// another sibling" must attach to the person the form started from, while
// "add their spouse" must attach to the person just created. Swapping those
// silently files people into the wrong family.

const SLUG = 'keefe'
const FROM = 'from-person-id'
const ADDED = 'added-person-id'

describe('nextStepPath', () => {
  it('finishing goes back to where you started, carrying the new person', () => {
    expect(nextStepPath(SLUG, '', 'sibling', FROM, ADDED))
      .toBe(`/t/${SLUG}/person/${FROM}?added=${ADDED}`)
  })

  it('"add another" repeats against the SAME person, not the new one', () => {
    expect(nextStepPath(SLUG, 'same', 'sibling', FROM, ADDED))
      .toBe(`/t/${SLUG}/person/${FROM}/add/sibling?added=${ADDED}`)
  })

  it('"add another" keeps the relation it was invoked with', () => {
    expect(nextStepPath(SLUG, 'same', 'child', FROM, ADDED))
      .toBe(`/t/${SLUG}/person/${FROM}/add/child?added=${ADDED}`)
  })

  it('every other step moves to the person just created', () => {
    expect(nextStepPath(SLUG, 'spouse', 'parent', FROM, ADDED))
      .toBe(`/t/${SLUG}/person/${ADDED}/add/spouse?added=${ADDED}`)
    expect(nextStepPath(SLUG, 'child', 'sibling', FROM, ADDED))
      .toBe(`/t/${SLUG}/person/${ADDED}/add/child?added=${ADDED}`)
  })

  it('every step carries the new person, so the next form can confirm the save', () => {
    for (const step of NEXT_STEPS) {
      expect(nextStepPath(SLUG, step, 'sibling', FROM, ADDED)).toContain(`added=${ADDED}`)
    }
  })

  // The redirect target has to name the tree, and every branch has to name it —
  // this function used to build tenant-less `/person/...` strings, which is a
  // 404 on two of the three branches and a wrong-tree landing on none of them
  // only because there was one tree. Asserted over NEXT_STEPS rather than the
  // three cases above so a branch added later cannot skip the prefix.
  it('every step stays inside the tree it was called for', () => {
    for (const step of NEXT_STEPS) {
      expect(nextStepPath(SLUG, step, 'sibling', FROM, ADDED)).toMatch(/^\/t\/keefe\//)
    }
  })
})
