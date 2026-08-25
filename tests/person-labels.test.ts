// tests/person-labels.test.ts
import { describe, it, expect } from 'vitest'
import {
  GENDER_OPTIONS, GENDER_LABEL, GENDER_SUMMARY_LABEL, parseGender,
  MARITAL_STATUS_OPTIONS, MARITAL_STATUS_LABEL, maritalStatusText,
  displayNameWithMaiden, unionLine, type Gender,
} from '@/app/(authed)/t/[slug]/person/labels'
import type { MaritalStatus } from '@/lib/domain/marital-status'

// The full sex_at_birth enum, written out literally rather than imported
// from the schema: this is the list the UI claims to handle, and it has to
// be asserted against the column independently or the test just agrees with
// whatever the code already does.
const ALL_GENDERS: Gender[] = ['M', 'F', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U']
const ALL_STATUSES: MaritalStatus[] = [
  'SINGLE', 'MARRIED', 'PARTNERED', 'WIDOWED', 'DIVORCED', 'UNKNOWN',
]

describe('gender labels', () => {
  it('offers every value the column can hold', () => {
    expect([...GENDER_OPTIONS].sort()).toEqual([...ALL_GENDERS].sort())
  })

  it('labels every value in both maps, with no blanks', () => {
    for (const g of ALL_GENDERS) {
      expect(GENDER_LABEL[g], g).toBeTruthy()
      expect(GENDER_SUMMARY_LABEL[g], g).toBeTruthy()
    }
    expect(Object.keys(GENDER_LABEL).sort()).toEqual([...ALL_GENDERS].sort())
    expect(Object.keys(GENDER_SUMMARY_LABEL).sort()).toEqual([...ALL_GENDERS].sort())
  })

  it('never shows the raw enum name to a reader', () => {
    for (const g of ALL_GENDERS) {
      expect(GENDER_LABEL[g], g).not.toBe(g)
      expect(GENDER_SUMMARY_LABEL[g], g).not.toBe(g)
    }
  })

  it('differs from the choice label only for U, which is about the record', () => {
    for (const g of ALL_GENDERS.filter((x) => x !== 'U')) {
      expect(GENDER_SUMMARY_LABEL[g], g).toBe(GENDER_LABEL[g])
    }
    expect(GENDER_LABEL.U).toBe('Unknown')
    expect(GENDER_SUMMARY_LABEL.U).toBe('Gender not recorded')
  })
})

describe('parseGender', () => {
  // The regression this whole task turned on: readSex used to be
  // `value === 'M' || value === 'F' ? value : 'U'` in two separate action
  // files, so picking Non-binary saved U with no error anywhere. Every
  // widened value gets its own assertion, not a representative sample.
  it('passes through every value the column can hold', () => {
    for (const g of ALL_GENDERS) {
      expect(parseGender(g), g).toBe(g)
    }
    expect(parseGender('NONBINARY')).toBe('NONBINARY')
    expect(parseGender('OTHER')).toBe('OTHER')
    expect(parseGender('UNDISCLOSED')).toBe('UNDISCLOSED')
  })

  it('falls back to U for anything a form field could otherwise smuggle in', () => {
    expect(parseGender(null)).toBe('U')
    expect(parseGender('')).toBe('U')
    expect(parseGender('m')).toBe('U') // case-sensitive: the enum is uppercase
    expect(parseGender('nonbinary')).toBe('U')
    expect(parseGender('DROP TABLE person')).toBe('U')
  })
})

describe('marital status labels', () => {
  it('offers every status, labelled, with no blanks', () => {
    expect([...MARITAL_STATUS_OPTIONS].sort()).toEqual([...ALL_STATUSES].sort())
    expect(Object.keys(MARITAL_STATUS_LABEL).sort()).toEqual([...ALL_STATUSES].sort())
    for (const s of ALL_STATUSES) expect(MARITAL_STATUS_LABEL[s], s).toBeTruthy()
  })

  it('says so when a human overrode the tree', () => {
    expect(maritalStatusText('MARRIED', true)).toBe('Married')
    expect(maritalStatusText('MARRIED', false)).toBe('Married (set manually)')
    expect(maritalStatusText('WIDOWED', true)).toBe('Widowed')
  })

  // A bare "Unknown" under someone's name reads as a claim about them; the
  // absence of data is a claim about the record.
  it('phrases UNKNOWN as an absent record, not as a status', () => {
    expect(maritalStatusText('UNKNOWN', true)).toBe('Marital status not recorded')
    expect(maritalStatusText('UNKNOWN', false)).toBe('Marital status not recorded (set manually)')
  })

  it('gives every status a non-empty line in both derivation states', () => {
    for (const s of ALL_STATUSES) {
      expect(maritalStatusText(s, true), s).toBeTruthy()
      expect(maritalStatusText(s, false), s).toContain('(set manually)')
    }
  })
})

describe('displayNameWithMaiden', () => {
  it('appends the maiden name when there is one', () => {
    expect(displayNameWithMaiden('Mary Keefe', 'Sullivan')).toBe('Mary Keefe (née Sullivan)')
  })

  it('leaves the name untouched when there is not', () => {
    expect(displayNameWithMaiden('Mary Keefe', null)).toBe('Mary Keefe')
  })
})

describe('unionLine', () => {
  it('prefers the marriage over the partner name', () => {
    expect(unionLine({ dateText: '1962', placeText: "St Mary's, Boston" }, 'Anna Rossi'))
      .toBe("Married 1962 · St Mary's, Boston")
  })

  it('renders either half alone as a sentence', () => {
    expect(unionLine({ dateText: '1962', placeText: null }, 'Anna Rossi')).toBe('Married 1962')
    expect(unionLine({ dateText: null, placeText: 'Dublin' }, 'Anna Rossi')).toBe('Married at Dublin')
  })

  it('falls back to the partner when no marriage was recorded', () => {
    expect(unionLine(null, 'Anna Rossi')).toBe('With Anna Rossi')
  })

  // Both of these are reachable today: a union with an empty partner slot,
  // and — the case that caught an earlier review — a WIDOWED person whose
  // deceased spouse was soft-deleted, leaving a live union with no partner
  // card. Neither may render "With undefined".
  it('stands up with no partner to name', () => {
    expect(unionLine(null, null)).toBe('Partner not recorded')
    expect(unionLine({ dateText: null, placeText: null }, null)).toBe('Partner not recorded')
    expect(unionLine({ dateText: '1962', placeText: null }, null)).toBe('Married 1962')
  })
})
