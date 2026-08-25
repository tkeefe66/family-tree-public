type EventLike = { type: string; dateStart: string | null; deletedAt: Date | null; subjectId: string }
type PersonLike = { privacyOverride: 'DEFAULT' | 'ALWAYS_HIDE' | 'ALWAYS_SHOW' }

export type LivingStatus = {
  presumedLiving: boolean
  isMinor: boolean
  suppress: boolean
  hideEntirely: boolean
}

function yearsAgo(dateStart: string, today: Date): number {
  return (today.getTime() - new Date(dateStart).getTime()) / (365.25 * 24 * 3600 * 1000)
}

export function computeLivingStatus(input: {
  person: PersonLike; events: EventLike[]; today: Date
}): LivingStatus {
  const active = input.events.filter((e) => e.deletedAt === null)
  const hasDeath = active.some((e) => e.type === 'DEATH' || e.type === 'BURIAL')

  // Collect all birth dates to ensure order-independence and privacy-conservative logic.
  // Conflicting birth assertions must err toward suppression — if ANY asserted birth
  // date implies living/minor, treat the person as living/minor. Deterministic and safer.
  const birthDates = active
    .filter((e) => e.type === 'BIRTH' && e.dateStart !== null)
    .map((e) => e.dateStart as string)

  const presumedLiving = !hasDeath && (birthDates.length === 0 || birthDates.some((d) => yearsAgo(d, input.today) < 100))
  const isMinor = presumedLiving && birthDates.some((d) => yearsAgo(d, input.today) < 18)

  const hideEntirely = input.person.privacyOverride === 'ALWAYS_HIDE'
  const suppress = hideEntirely ||
    (presumedLiving && input.person.privacyOverride !== 'ALWAYS_SHOW')

  return { presumedLiving, isMinor, suppress, hideEntirely }
}
