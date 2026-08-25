import { isNull } from 'drizzle-orm'
import {
  person, personName, familyUnion, childLink, event, place, source,
} from '@/lib/db/schema'
import type { TenantTx } from '@/lib/db/tenant'
import type {
  Person, PersonName, FamilyUnion, ChildLink, Event, Place, Source,
} from '@/lib/db/repos'

export type GedcomSnapshot = {
  persons: Person[]; names: PersonName[]; unions: FamilyUnion[];
  childLinks: ChildLink[]; events: Event[]; places: Place[]; sources: Source[];
}

// Deliberately never touches contact_method: GEDCOM exports must not leak
// phone/email/address data regardless of mode.
export async function gatherSnapshot(tx: TenantTx): Promise<GedcomSnapshot> {
  return {
    persons: await tx.select().from(person).where(isNull(person.deletedAt)),
    names: await tx.select().from(personName),
    unions: await tx.select().from(familyUnion).where(isNull(familyUnion.deletedAt)),
    childLinks: await tx.select().from(childLink),
    events: await tx.select().from(event).where(isNull(event.deletedAt)),
    places: await tx.select().from(place),
    sources: await tx.select().from(source),
  }
}
