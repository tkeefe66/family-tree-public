import type { FamilyUnion } from '@/lib/db/repos'

type MarriageVisibility = {
  selectedType: FamilyUnion['type']
  /** Whether a live MARRIAGE event is on record for this union — presence of
   * the event, not "its date or place text is non-empty". Both columns can be
   * null on a live event, and the guard this rule exists to keep answerable
   * (_updateUnion, via findLiveUnionEvent) judges presence. A caller that
   * sniffs the text instead re-opens the dead end. */
  hasRecordedMarriage: boolean
}

/** Whether to render the Marriage section.
 *
 * Recorded OR selected, not selected alone. Selection alone is what made a
 * refusal a dead end: leaving MARRIAGE with a wedding on record is refused
 * with "clear the marriage date and place first", and hiding the section on
 * the unsaved dropdown change removed the very fields that message points at.
 *
 * The `selected` half still carries the flow this page exists for — a
 * scaffolded UNKNOWN union being marked married and dated in a single save
 * has nothing recorded yet, so it needs the section on selection alone. */
export function shouldShowMarriage(
  { selectedType, hasRecordedMarriage }: MarriageVisibility,
): boolean {
  return selectedType === 'MARRIAGE' || hasRecordedMarriage
}
