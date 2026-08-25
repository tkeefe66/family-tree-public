// src/lib/domain/marital-status.ts

/** Derived from the tree, never stored — a stored status silently disagrees
 * with reality the moment a spouse is added. The one exception is an explicit
 * human assertion (see `override`), which covers what the tree cannot know:
 * a marriage whose spouse isn't recorded, or "single" as a positive fact. */
export type MaritalStatus =
  | 'SINGLE' | 'MARRIED' | 'PARTNERED' | 'WIDOWED' | 'DIVORCED' | 'UNKNOWN'

export type UnionFacts = {
  type: 'MARRIAGE' | 'PARTNERSHIP' | 'UNKNOWN'
  isCurrent: boolean
  deletedAt: Date | null
  partnerHasDeath: boolean
  hasDivorceEvent: boolean
}

export function deriveMaritalStatus(
  unions: UnionFacts[], override: MaritalStatus | null,
): MaritalStatus {
  if (override !== null) return override

  const live = unions.filter((u) => u.deletedAt === null)
  const current = live.filter((u) => u.isCurrent && !u.hasDivorceEvent)

  // Widowhood outranks marriage: the union is still current, but describing
  // someone whose spouse has died as "married" is the wrong word.
  if (current.some((u) => u.type === 'MARRIAGE' && u.partnerHasDeath)) return 'WIDOWED'
  if (current.some((u) => u.type === 'MARRIAGE')) return 'MARRIED'
  if (current.some((u) => u.type === 'PARTNERSHIP')) return 'PARTNERED'

  // Only reached when nothing is current — a remarriage is MARRIED above, not
  // DIVORCED here, even though the earlier union still ended.
  if (live.some((u) => !u.isCurrent || u.hasDivorceEvent)) return 'DIVORCED'

  // Deliberately NOT 'SINGLE'. Absence of unions is absence of data.
  return 'UNKNOWN'
}

/** True when the status shown came from the tree rather than a human. The UI
 * says which, so an override that contradicts the tree is visible rather than
 * quietly winning. */
export function isDerived(override: MaritalStatus | null): boolean {
  return override === null
}

/** How a single union stands, as opposed to what the person's overall status
 * is. Reads the same four facts deriveMaritalStatus reads, kept per-union
 * instead of reduced across the whole set — which is what the tree chart needs
 * to draw one union's line differently from another's. */
export type UnionStatus = 'CURRENT' | 'DIVORCED' | 'WIDOWED' | 'ENDED'

/** Precedence is deliberately the opposite of deriveMaritalStatus's. There,
 * widowhood outranks marriage because "married" is the wrong word for someone
 * whose spouse has died. Here the question is not what to call the person but
 * how this union ended, and a couple who divorced before one of them died
 * ended in divorce.
 *
 * ENDED is is_current=false with nothing on record saying why: a partnership
 * that simply ended, or a marriage whose divorce was never entered. */
export function deriveUnionStatus(facts: UnionFacts): UnionStatus {
  if (facts.hasDivorceEvent) return 'DIVORCED'
  if (facts.partnerHasDeath) return 'WIDOWED'
  if (!facts.isCurrent) return 'ENDED'
  return 'CURRENT'
}
