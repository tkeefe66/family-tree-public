import { describe, it, expect } from 'vitest'
import { shouldShowMarriage } from '@/app/(authed)/t/[slug]/union/visibility'

describe('the Marriage section is visible when', () => {
  it('the user has selected Married, even with nothing recorded yet', () => {
    // The headline flow: a scaffolded UNKNOWN union being married and dated in
    // one save needs somewhere to type the date before anything is stored.
    expect(shouldShowMarriage({ selectedType: 'MARRIAGE', hasRecordedMarriage: false })).toBe(true)
  })

  it('a marriage is recorded and Married is still selected', () => {
    expect(shouldShowMarriage({ selectedType: 'MARRIAGE', hasRecordedMarriage: true })).toBe(true)
  })

  // The bug. Selecting a non-marriage type used to hide the section, so the
  // refusal ("clear the marriage date and place first") pointed at fields that
  // were no longer on screen and the user could not act on it.
  it('a marriage is recorded but the user has selected something else', () => {
    expect(shouldShowMarriage({ selectedType: 'PARTNERSHIP', hasRecordedMarriage: true })).toBe(true)
    expect(shouldShowMarriage({ selectedType: 'UNKNOWN', hasRecordedMarriage: true })).toBe(true)
  })

  // hasRecordedMarriage means "a live MARRIAGE event exists", never "its text
  // is non-empty". A live event with a null date AND a null place is reachable
  // (clear the date, set the place, then undo the place revision on its own —
  // eventRepo.update groups the five date columns, so the place revision is
  // individually undoable), and _updateUnion's guard sees it whatever its
  // columns say. So the section must still render, with the fields blank,
  // because that refusal names them.
  //
  // NOTE ON WHAT THIS PINS: the rule, not the caller. UnionForm once derived
  // this input as `marriageDate !== '' || marriagePlace !== ''`, which reports
  // false for exactly this event — and no assertion here can catch that,
  // because the wrong value arrives already computed. What guards the caller
  // is the prop's type and its doc comment: page.tsx passes `marriage !== null`
  // straight through, mirroring hasDivorce, so there is no derivation left to
  // get wrong. Catching a regression there needs a render test of UnionForm.
  it('a marriage is recorded with neither a date nor a place', () => {
    expect(shouldShowMarriage({ selectedType: 'PARTNERSHIP', hasRecordedMarriage: true })).toBe(true)
  })
})

describe('the Marriage section is hidden when', () => {
  it('nothing is recorded and the union is not a marriage', () => {
    expect(shouldShowMarriage({ selectedType: 'PARTNERSHIP', hasRecordedMarriage: false })).toBe(false)
    expect(shouldShowMarriage({ selectedType: 'UNKNOWN', hasRecordedMarriage: false })).toBe(false)
  })
})
