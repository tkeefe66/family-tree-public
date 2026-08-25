import { describe, it, expect } from 'vitest'
import { renderGedcomDate } from '@/lib/gedcom/date'

const f = (over: object) => ({
  dateQualifier: 'EXACT' as const, datePrecision: 'DAY' as const,
  dateStart: null, dateEnd: null, dateText: null, ...over,
})

describe('renderGedcomDate', () => {
  it('EXACT day', () => {
    expect(renderGedcomDate(f({ dateStart: '1917-03-04' }))).toBe('4 MAR 1917')
  })
  it('EXACT year precision', () => {
    expect(renderGedcomDate(f({ datePrecision: 'YEAR', dateStart: '1924-01-01' }))).toBe('1924')
  })
  it('EXACT month precision', () => {
    expect(renderGedcomDate(f({ datePrecision: 'MONTH', dateStart: '1924-06-01' }))).toBe('JUN 1924')
  })
  it('ABOUT year', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01' }))).toBe('ABT 1850')
  })
  it('BEFORE year', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01' }))).toBe('BEF 1900')
  })
  it('AFTER day', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'AFTER', dateStart: '1901-03-31' }))).toBe('AFT 31 MAR 1901')
  })
  it('BETWEEN years', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1870-01-01', dateEnd: '1874-12-31',
    }))).toBe('BET 1870 AND 1874')
  })
  it('UNKNOWN with text becomes an interpreted phrase', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'UNKNOWN', dateText: 'born at sea, year unknown' })))
      .toBe('(born at sea, year unknown)')
  })
  it('nothing renderable returns null', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'UNKNOWN' }))).toBeNull()
  })
  it('newline and multi-space text collapses to single-spaced phrase', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'UNKNOWN',
      dateText: 'born  at\n  sea,  year  unknown',
    }))).toBe('(born at sea, year unknown)')
  })
  it('text containing parens renders with square brackets', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'UNKNOWN',
      dateText: 'abt 1850 (guess)',
    }))).toBe('(abt 1850 [guess])')
  })
  it('50-char text truncates to 35 chars inside parens', () => {
    const longText = 'this is a very long date text that exceeds limit'
    expect(renderGedcomDate(f({
      dateQualifier: 'UNKNOWN',
      dateText: longText,
    }))).toBe('(this is a very long date text that )')
  })
  it('whitespace-only dateText returns null', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'UNKNOWN',
      dateText: '   \n\t  ',
    }))).toBeNull()
  })
  it('BETWEEN with dateEnd null and dateStart YEAR falls back to AFT', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'BETWEEN',
      datePrecision: 'YEAR',
      dateStart: '1870-01-01',
      dateEnd: null,
    }))).toBe('AFT 1870')
  })
})
