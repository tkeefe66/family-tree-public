import { describe, it, expect } from 'vitest'
import { computeLivingStatus } from '@/lib/domain/living'

const TODAY = new Date('2026-08-05')
const birth = (dateStart: string | null) =>
  ({ type: 'BIRTH' as const, dateStart, deletedAt: null, subjectId: 'x' })
const death = () => ({ type: 'DEATH' as const, dateStart: null, deletedAt: null, subjectId: 'x' })
const person = (privacyOverride: 'DEFAULT' | 'ALWAYS_HIDE' | 'ALWAYS_SHOW' = 'DEFAULT') => ({ privacyOverride })

describe('computeLivingStatus', () => {
  it('death event means not living, not suppressed', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('1850-01-01'), death()], today: TODAY })
    expect(s).toEqual({ presumedLiving: false, isMinor: false, suppress: false, hideEntirely: false })
  })

  it('no death + recent birth = living, suppressed', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('1990-01-01')], today: TODAY })
    expect(s.presumedLiving).toBe(true)
    expect(s.suppress).toBe(true)
  })

  it('no death + no birth = presumed living (conservative)', () => {
    expect(computeLivingStatus({ person: person(), events: [], today: TODAY }).presumedLiving).toBe(true)
  })

  it('no death + birth 100+ years ago = presumed dead', () => {
    expect(computeLivingStatus({ person: person(), events: [birth('1920-01-01')], today: TODAY }).presumedLiving).toBe(false)
  })

  it('minor: born within 18 years', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('2015-06-01')], today: TODAY })
    expect(s.isMinor).toBe(true)
  })

  it('soft-deleted death event does not count', () => {
    const deleted = { ...death(), deletedAt: new Date() }
    expect(computeLivingStatus({ person: person(), events: [birth('1990-01-01'), deleted], today: TODAY }).presumedLiving).toBe(true)
  })

  it('ALWAYS_SHOW disables suppression for a living person', () => {
    const s = computeLivingStatus({ person: person('ALWAYS_SHOW'), events: [birth('1990-01-01')], today: TODAY })
    expect(s.suppress).toBe(false)
  })

  it('ALWAYS_HIDE hides entirely even when long dead', () => {
    const s = computeLivingStatus({ person: person('ALWAYS_HIDE'), events: [birth('1850-01-01'), death()], today: TODAY })
    expect(s.suppress).toBe(true)
    expect(s.hideEntirely).toBe(true)
  })

  it('multiple births: order-independent presumedLiving (recent + old)', () => {
    // Conflicting births: 1990 (living) and 1920 (not living). Should treat as living (conservative).
    const events1 = [birth('1990-01-01'), birth('1920-01-01')]
    const events2 = [birth('1920-01-01'), birth('1990-01-01')]
    const result1 = computeLivingStatus({ person: person(), events: events1, today: TODAY })
    const result2 = computeLivingStatus({ person: person(), events: events2, today: TODAY })
    expect(result1.presumedLiving).toBe(true)
    expect(result2.presumedLiving).toBe(true)
    expect(result1).toEqual(result2)
  })

  it('multiple births: order-independent isMinor (minor + adult)', () => {
    // Conflicting births: 2015 (minor) and 1990 (adult). Should treat as minor (conservative).
    const events1 = [birth('2015-06-01'), birth('1990-01-01')]
    const events2 = [birth('1990-01-01'), birth('2015-06-01')]
    const result1 = computeLivingStatus({ person: person(), events: events1, today: TODAY })
    const result2 = computeLivingStatus({ person: person(), events: events2, today: TODAY })
    expect(result1.isMinor).toBe(true)
    expect(result2.isMinor).toBe(true)
    expect(result1).toEqual(result2)
  })
})
