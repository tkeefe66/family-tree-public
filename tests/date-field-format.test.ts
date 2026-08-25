import { describe, it, expect } from 'vitest'
import { toFreeDateText, pickerTextFor } from '@/lib/domain/date-display'
import { parseFreeDate } from '@/lib/domain/date-display'

describe('toFreeDateText', () => {
  // The picker's only job is to write text the existing parser already
  // understands — it must never become a second date format.
  it('produces text parseFreeDate reads back to the same day', () => {
    const text = toFreeDateText('1989-06-06')
    const parsed = parseFreeDate(text)
    expect(parsed).not.toBeNull()
    expect(parsed?.datePrecision).toBe('DAY')
    expect(String(parsed?.dateStart)).toContain('1989-06-06')
  })

  it('is unambiguous about day and month order', () => {
    // 6 June, not June 6 read as 6 July — spell the month rather than emit 6/6.
    expect(toFreeDateText('1989-06-06')).toMatch(/Jun/i)
    expect(toFreeDateText('1989-06-06')).not.toMatch(/\d+\/\d+/)
  })

  it('returns an empty string for empty input rather than a bogus date', () => {
    expect(toFreeDateText('')).toBe('')
  })
})

describe('pickerTextFor', () => {
  // Pure decision extracted from DateField's picker onChange: given a
  // native <input type="date"> value, what (if anything) should be written
  // into the free-text field. Covers the guard logic a DOM test can't
  // reach in this repo (no jsdom/testing-library installed).
  it('returns the spelled-month text for a real picker value', () => {
    expect(pickerTextFor('1989-06-06')).toBe('6 Jun 1989')
  })

  it('returns null for an empty picker value, so the caller writes nothing', () => {
    // Covers both "picker never touched" and "user cleared the native
    // picker" — neither should blank the free-text field.
    expect(pickerTextFor('')).toBeNull()
  })
})
