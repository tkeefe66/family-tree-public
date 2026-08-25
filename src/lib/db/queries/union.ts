import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { event, familyUnion, person, place } from '../schema'
import type { TenantTx } from '../tenant'
import type { Event, FamilyUnion, Place } from '../repos'
import { takedownRepo } from '../repos'
import { buildCards, pickPreferred, type PersonCard } from './profile'

/** What one editable union event contributes to the form. `dateText` is the
 * verbatim text the user typed (event.date_text), NOT formatDateFields output:
 * this value is seeded straight back into the input it came from, and passing
 * it through the display formatter would silently rewrite "about 1962" as
 * "abt 1962" on a save that changed nothing. */
export type UnionEventFields = {
  eventId: string
  dateText: string
  placeText: string
}

export type UnionEditBundle = {
  union: FamilyUnion
  partnerA: PersonCard | null
  partnerB: PersonCard | null
  marriage: UnionEventFields | null
  divorce: UnionEventFields | null
}

async function cardFor(tx: TenantTx, personId: string | null): Promise<PersonCard | null> {
  if (!personId) return null
  // Deliberately NOT filtered by deleted_at: the profile work established that
  // a soft-deleted partner still leaves a live union, and the page has to name
  // whoever it can rather than blanking the header. That single difference is
  // the whole reason this cannot call loadCardMap, which imposes the filter.
  //
  // The row-to-card mapping itself is buildCards', not a second copy of it —
  // FOLLOWUPS-union-editing.md flagged the duplicate as its highest-value
  // cleanup, because adding a field to PersonCard meant remembering two places.
  const [row] = await tx.select().from(person).where(eq(person.id, personId))
  if (!row) return null
  // The one exception to "deliberately NOT filtered by deleted_at" above: a
  // person under a LIVE takedown asked to be off this tree, and the union
  // page header is one of the three places their name still reached any
  // MEMBER holding a URL. An ordinary soft delete is unaffected — a removed
  // partner is still named, which is the behaviour the comment above defends.
  if (await takedownRepo.liveFor(tx, personId)) return null
  const [card] = await buildCards(tx, [row])
  return card ?? null
}

function fieldsFor(row: Event | null, places: Record<string, Place>): UnionEventFields | null {
  if (!row) return null
  return {
    eventId: row.id,
    dateText: row.dateText ?? '',
    placeText: (row.placeId ? places[row.placeId]?.rawText : null) ?? '',
  }
}

/** The union page's single read. The unionId comes from the URL, so this read
 * is the tenant boundary — FK checks bypass RLS, and `tx` is RLS-scoped, so a
 * foreign id simply returns null here. A soft-deleted union is refused rather
 * than edited. */
export async function getUnionEditBundle(
  tx: TenantTx, unionId: string,
): Promise<UnionEditBundle | null> {
  const [union] = await tx.select().from(familyUnion)
    .where(and(eq(familyUnion.id, unionId), isNull(familyUnion.deletedAt)))
  if (!union) return null

  // Sequential, not Promise.all: all of these share one tx.
  const eventRows = await tx.select().from(event).where(and(
    eq(event.subjectType, 'UNION'),
    eq(event.subjectId, union.id),
    inArray(event.type, ['MARRIAGE', 'DIVORCE']),
    isNull(event.deletedAt),
  )).orderBy(event.createdAt)

  const placeIds = [...new Set(eventRows.map((e) => e.placeId).filter((id): id is string => id !== null))]
  const placeRows = placeIds.length
    ? await tx.select().from(place).where(inArray(place.id, placeIds))
    : []
  const places: Record<string, Place> = Object.fromEntries(placeRows.map((p) => [p.id, p]))

  const partnerA = await cardFor(tx, union.partnerAId)
  const partnerB = await cardFor(tx, union.partnerBId)

  // Task 8b (R3): cardFor already nulls a taken-down partner's CARD, but the
  // marriage/divorce date and place are facts about the couple, not solely
  // about the partner who left — showing them here, on an editable form any
  // member can reach with the union's URL, still identifies the removed
  // partner through the date, the place, and whichever partner IS still
  // shown. Same takedown-only exception loadUnionEvents (profile.ts) and
  // cardFor above make; an ORDINARY soft delete is unaffected.
  const rawPartnerIds = [union.partnerAId, union.partnerBId]
    .filter((id): id is string => id !== null)
  const anyPartnerTakenDown = rawPartnerIds.length > 0
    && (await takedownRepo.liveForMany(tx, rawPartnerIds)).size > 0

  return {
    union,
    partnerA,
    partnerB,
    marriage: anyPartnerTakenDown
      ? null : fieldsFor(pickPreferred(eventRows.filter((e) => e.type === 'MARRIAGE')), places),
    divorce: anyPartnerTakenDown
      ? null : fieldsFor(pickPreferred(eventRows.filter((e) => e.type === 'DIVORCE')), places),
  }
}

// Task 10: which union pages need revalidatePath after a takedown or a
// retraction. No liveness/takedown filter, deliberately — family_union rows
// keep partnerAId/partnerBId regardless of the person's own deleted_at or any
// takedown row, so this reads the same list whether called just before the
// cascade (person still live) or just after (person already suppressed).
export async function unionIdsForPerson(tx: TenantTx, personId: string): Promise<string[]> {
  const rows = await tx.select({ id: familyUnion.id }).from(familyUnion)
    .where(or(eq(familyUnion.partnerAId, personId), eq(familyUnion.partnerBId, personId)))
  return rows.map((r) => r.id)
}
