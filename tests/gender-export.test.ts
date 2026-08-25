import { describe, it, expect } from 'vitest'
import { gedcomSex } from '@/lib/gedcom/export'

describe('gedcomSex', () => {
  // GEDCOM's SEX tag admits only M/F/U. Emitting anything else produces a file
  // other genealogy tools misread, so non-binary values map to U — lossy, but
  // honest. This mapping is the one place that can silently corrupt an export,
  // so every value gets its own case rather than a representative sample.
  it('passes M and F through unchanged', () => {
    expect(gedcomSex('M')).toBe('M')
    expect(gedcomSex('F')).toBe('F')
  })

  it('maps every non-binary value to U', () => {
    expect(gedcomSex('NONBINARY')).toBe('U')
    expect(gedcomSex('OTHER')).toBe('U')
    expect(gedcomSex('UNDISCLOSED')).toBe('U')
    expect(gedcomSex('U')).toBe('U')
  })

  it('never emits a value outside the GEDCOM set', () => {
    const all = ['M', 'F', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U'] as const
    for (const v of all) expect(['M', 'F', 'U']).toContain(gedcomSex(v))
  })
})
