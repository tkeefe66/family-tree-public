// tests/marital-status.test.ts
import { describe, it, expect } from 'vitest'
import { deriveMaritalStatus, deriveUnionStatus, type UnionFacts } from '@/lib/domain/marital-status'

const union = (o: Partial<UnionFacts> = {}): UnionFacts => ({
  type: 'MARRIAGE', isCurrent: true, deletedAt: null,
  partnerHasDeath: false, hasDivorceEvent: false, ...o,
})

describe('deriveMaritalStatus', () => {
  // The most important case in this file. A tree that guesses "single" will be
  // wrong about everyone who simply hasn't been filled in yet — which, early
  // on, is nearly everyone.
  it('is UNKNOWN with no unions, never SINGLE', () => {
    expect(deriveMaritalStatus([], null)).toBe('UNKNOWN')
  })

  it('is MARRIED for a current marriage', () => {
    expect(deriveMaritalStatus([union()], null)).toBe('MARRIED')
  })

  it('is PARTNERED for a current partnership', () => {
    expect(deriveMaritalStatus([union({ type: 'PARTNERSHIP' })], null)).toBe('PARTNERED')
  })

  it('is WIDOWED when the partner in a current marriage has died', () => {
    expect(deriveMaritalStatus([union({ partnerHasDeath: true })], null)).toBe('WIDOWED')
  })

  it('ranks WIDOWED above MARRIED', () => {
    expect(deriveMaritalStatus(
      [union(), union({ partnerHasDeath: true })], null)).toBe('WIDOWED')
  })

  it('is DIVORCED for a union no longer current', () => {
    expect(deriveMaritalStatus([union({ isCurrent: false })], null)).toBe('DIVORCED')
  })

  it('is DIVORCED when a divorce event exists, even if is_current was never toggled', () => {
    expect(deriveMaritalStatus([union({ hasDivorceEvent: true })], null)).toBe('DIVORCED')
  })

  it('prefers a current marriage over an older divorced one — remarriage', () => {
    expect(deriveMaritalStatus(
      [union({ isCurrent: false }), union()], null)).toBe('MARRIED')
  })

  it('ignores soft-deleted unions entirely', () => {
    expect(deriveMaritalStatus([union({ deletedAt: new Date() })], null)).toBe('UNKNOWN')
  })

  it('lets an override win over the tree', () => {
    expect(deriveMaritalStatus([union()], 'SINGLE')).toBe('SINGLE')
    expect(deriveMaritalStatus([], 'MARRIED')).toBe('MARRIED')
  })
})

describe('deriveUnionStatus', () => {
  it('a live current union with no divorce and no death is CURRENT', () => {
    expect(deriveUnionStatus(union())).toBe('CURRENT')
  })

  it('a divorce event makes it DIVORCED even while is_current is still true', () => {
    expect(deriveUnionStatus(union({ hasDivorceEvent: true }))).toBe('DIVORCED')
  })

  it('a dead partner makes it WIDOWED', () => {
    expect(deriveUnionStatus(union({ partnerHasDeath: true }))).toBe('WIDOWED')
  })

  // The reverse of deriveMaritalStatus's precedence, and deliberately so: at
  // person level "widowed" is the better word for someone's present state, but
  // at union level the question is how THIS union ended, and a divorced couple
  // where one later dies ended in divorce.
  it('divorce outranks death at union level', () => {
    expect(deriveUnionStatus(union({ hasDivorceEvent: true, partnerHasDeath: true })))
      .toBe('DIVORCED')
  })

  it('is_current false with nothing else recorded is ENDED', () => {
    expect(deriveUnionStatus(union({ isCurrent: false }))).toBe('ENDED')
  })
})
