import type { FamilyUnion } from '@/lib/db/repos'
import { ActionError } from './context'

// The union marriage invariant, in a module of its own so that EVERY writer
// of a union MARRIAGE event can reach it.
//
// It started in family.ts, which is still where most of its callers live. It
// moved here when _addEvent (person.ts) turned out to be a writer too: family.ts
// already imports _createPerson/requireLivePerson from person.ts, so a
// back-import would close a cycle — the same one-way dependency person.ts's
// requireLivePerson header records ("person.ts cannot import from family.ts").
// Duplicating the rule, or reaching for a dynamic import, would both give up
// the one property that makes it worth having: one place to change it.
//
// family.ts re-exports it under its old name so existing importers and the
// design docs that name it there keep working.

/** A MARRIAGE event belongs to a MARRIAGE union — the one place that rule
 * is written down.
 *
 * Without it, a PARTNERSHIP (or UNKNOWN) union can carry a MARRIAGE event and
 * the profile states two contradictory things about one relationship at once:
 * the union line reads "Married 1962" (rendered from the event) while the
 * summary reads "Partnered" (derived from union.type — see
 * deriveMaritalStatus, which keys off the type and never looks at events).
 *
 * Refused rather than dropped, and refused rather than coerced: see the Task 8
 * fix report. Dropping discards something the user typed with no signal;
 * coercing the union to MARRIAGE would overwrite an explicit choice made in
 * the adjacent field, writing a claim nobody asserted.
 *
 * All three writers of a union MARRIAGE event call this:
 *   - `_addSpouse` (family.ts), on its input, before taking a lock;
 *   - `_setUnionEvent` (family.ts), on the union it just read;
 *   - `_addEvent` (person.ts), on the union its UNION branch just read — the
 *     generic add-a-fact path, whose `subjectType` and `type` both come from
 *     the caller, so it can name a wedding on any union it is handed.
 * Callers decide WHEN a marriage is being claimed (the three have different
 * input shapes); the condition and the message live only here.
 *
 * Also called by undo.ts (Task 9 fix round 1): restoring a soft-deleted union
 * MARRIAGE event re-asserts a wedding through a raw column write, which is
 * the same claim by a fourth door and so asks this same question. */
export function assertMarriageAllowedOn(unionType: FamilyUnion['type']): void {
  if (unionType !== 'MARRIAGE') {
    throw new ActionError('A marriage date or place only applies to a marriage.')
  }
}
