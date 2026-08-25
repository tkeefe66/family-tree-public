import { describe, it, expect } from 'vitest'
import { formatDateFields, formatLifespan, parseFreeDate } from '@/lib/domain/date-display'
import type { DateFieldsLike } from '@/lib/domain/date-display'

const f = (over: Partial<DateFieldsLike>): DateFieldsLike => ({
  dateQualifier: 'EXACT', datePrecision: 'DAY',
  dateStart: null, dateEnd: null, dateText: null, ...over,
})

describe('formatDateFields', () => {
  it('EXACT day', () => {
    expect(formatDateFields(f({ dateStart: '1923-05-11' }))).toBe('11 May 1923')
  })
  it('EXACT month', () => {
    expect(formatDateFields(f({ datePrecision: 'MONTH', dateStart: '1923-05-01' }))).toBe('May 1923')
  })
  it('EXACT year', () => {
    expect(formatDateFields(f({ datePrecision: 'YEAR', dateStart: '1923-01-01' }))).toBe('1923')
  })
  it('ABOUT', () => {
    expect(formatDateFields(f({ dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01' }))).toBe('abt. 1850')
  })
  it('BEFORE', () => {
    expect(formatDateFields(f({ dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01' }))).toBe('bef. 1900')
  })
  it('AFTER', () => {
    expect(formatDateFields(f({ dateQualifier: 'AFTER', dateStart: '1901-03-31' }))).toBe('aft. 31 Mar 1901')
  })
  it('BETWEEN uses an en dash', () => {
    const result = formatDateFields(f({
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1870-01-01', dateEnd: '1874-12-31',
    }))
    expect(result).toBe('bet. 1870–1874')
  })
  it('UNKNOWN renders verbatim dateText', () => {
    expect(formatDateFields(f({ dateQualifier: 'UNKNOWN', dateText: 'born at sea, year unknown' })))
      .toBe('born at sea, year unknown')
  })
  it('UNKNOWN with no dateText renders empty string', () => {
    expect(formatDateFields(f({ dateQualifier: 'UNKNOWN', dateText: null }))).toBe('')
  })
})

describe('formatLifespan', () => {
  it('year-only birth and death', () => {
    const birth = f({ datePrecision: 'YEAR', dateStart: '1850-01-01' })
    const death = f({ datePrecision: 'YEAR', dateStart: '1917-01-01' })
    expect(formatLifespan(birth, death)).toBe('1850–1917')
  })
  it('living / no death shows b. prefix', () => {
    const birth = f({ datePrecision: 'YEAR', dateStart: '1990-01-01' })
    expect(formatLifespan(birth, null)).toBe('b. 1990')
  })
  it('no birth shows d. prefix', () => {
    const death = f({ datePrecision: 'YEAR', dateStart: '1917-01-01' })
    expect(formatLifespan(null, death)).toBe('d. 1917')
  })
  it('neither birth nor death is empty string', () => {
    expect(formatLifespan(null, null)).toBe('')
  })
  it('ABOUT birth renders abt. prefix on the lifespan', () => {
    const birth = f({ dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01' })
    const death = f({ datePrecision: 'YEAR', dateStart: '1917-01-01' })
    expect(formatLifespan(birth, death)).toBe('abt. 1850–1917')
  })
  it('formatLifespan uses only the birth qualifier (documented limitation)', () => {
    // formatLifespan derives its qualifier prefix solely from the birth
    // record; an ABOUT death qualifier is silently dropped from the
    // rendered lifespan. This is a known, deliberate limitation (not a
    // bug) — captured here so downstream UI tasks inherit it knowingly
    // rather than rediscovering it.
    const birth = f({ datePrecision: 'YEAR', dateStart: '1850-01-01' })
    const death = f({ dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1917-01-01' })
    expect(formatLifespan(birth, death)).toBe('1850–1917')
  })
})

describe('parseFreeDate', () => {
  it('bare year -> EXACT/YEAR', () => {
    expect(parseFreeDate('1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1923-01-01', dateEnd: null,
    })
  })

  it('month name + year -> EXACT/MONTH', () => {
    expect(parseFreeDate('may 1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: '1923-05-01', dateEnd: null,
    })
  })
  it('MM/YYYY -> EXACT/MONTH', () => {
    expect(parseFreeDate('05/1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: '1923-05-01', dateEnd: null,
    })
  })

  it('ISO date -> EXACT/DAY', () => {
    expect(parseFreeDate('1923-05-11')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1923-05-11', dateEnd: null,
    })
  })
  it('M/D/YYYY -> EXACT/DAY', () => {
    expect(parseFreeDate('5/11/1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1923-05-11', dateEnd: null,
    })
  })
  it('"11 may 1923" -> EXACT/DAY', () => {
    expect(parseFreeDate('11 may 1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1923-05-11', dateEnd: null,
    })
  })

  it('abt/about/circa/c. all parse to ABOUT/YEAR', () => {
    const expected = { dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01', dateEnd: null }
    expect(parseFreeDate('abt 1850')).toEqual(expected)
    expect(parseFreeDate('abt. 1850')).toEqual(expected)
    expect(parseFreeDate('about 1850')).toEqual(expected)
    expect(parseFreeDate('circa 1850')).toEqual(expected)
    expect(parseFreeDate('c. 1850')).toEqual(expected)
  })

  it('bef/before parse to BEFORE/YEAR', () => {
    const expected = { dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01', dateEnd: null }
    expect(parseFreeDate('bef 1900')).toEqual(expected)
    expect(parseFreeDate('before 1900')).toEqual(expected)
  })

  it('aft/after parse to AFTER/YEAR', () => {
    const expected = { dateQualifier: 'AFTER', datePrecision: 'YEAR', dateStart: '1901-01-01', dateEnd: null }
    expect(parseFreeDate('aft 1901')).toEqual(expected)
    expect(parseFreeDate('after 1901')).toEqual(expected)
  })

  it('bet/between with "and", en dash, and hyphen separators -> BETWEEN/YEAR spanning full years', () => {
    const expected = { dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1870-01-01', dateEnd: '1874-12-31' }
    expect(parseFreeDate('bet 1870 and 1874')).toEqual(expected)
    expect(parseFreeDate('between 1870 and 1874')).toEqual(expected)
    expect(parseFreeDate('bet. 1870–1874')).toEqual(expected)
    expect(parseFreeDate('bet 1870-1874')).toEqual(expected)
  })

  it('bet/between with reversed bounds normalizes to chronological order', () => {
    expect(parseFreeDate('between 1874 and 1870')).toEqual({
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1870-01-01', dateEnd: '1874-12-31',
    })
  })

  it('bet/between with equal bounds keeps start and end the same year', () => {
    expect(parseFreeDate('bet 1900-1900')).toEqual({
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1900-01-01', dateEnd: '1900-12-31',
    })
  })

  it('case-insensitive and trims surrounding whitespace', () => {
    expect(parseFreeDate('  ABT 1850  ')).toEqual({
      dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01', dateEnd: null,
    })
    expect(parseFreeDate('MAY 1923')).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: '1923-05-01', dateEnd: null,
    })
  })

  it('unrecognized free text returns null (never blocks saving)', () => {
    expect(parseFreeDate('sometime before her wedding')).toBeNull()
  })

  it('never throws on arbitrary garbage input; result is always null or a valid parse', () => {
    const garbage = [
      '', '   ', 'asdkfjaslkdfj', '1923-13-45', '99/99/9999', '🎉🎉🎉',
      'null', 'undefined', '../../etc/passwd', '<script>alert(1)</script>',
      'a'.repeat(10_000), '\n\t\r', 'NaN', '-1', '1923-05-11-extra',
    ]
    for (const input of garbage) {
      expect(() => parseFreeDate(input)).not.toThrow()
    }
    expect(parseFreeDate('asdkfjaslkdfj')).toBeNull()
    expect(parseFreeDate('')).toBeNull()
    expect(parseFreeDate('   ')).toBeNull()
    expect(parseFreeDate('1923-13-45')).toBeNull()
    expect(parseFreeDate('99/99/9999')).toBeNull()
  })

  it('round-trip sanity: parse then format recovers the qualifier phrasing', () => {
    const parsed = parseFreeDate('abt 1850')
    expect(parsed).not.toBeNull()
    expect(formatDateFields({ ...(parsed as DateFieldsLike), dateText: 'abt 1850' })).toBe('abt. 1850')
  })

  it('month-name table round-trips both directions (may 1923 <-> May 1923)', () => {
    const parsed = parseFreeDate('may 1923')
    expect(parsed).toEqual({
      dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: '1923-05-01', dateEnd: null,
    })
    expect(formatDateFields({ ...(parsed as DateFieldsLike), dateText: null })).toBe('May 1923')
  })
})
