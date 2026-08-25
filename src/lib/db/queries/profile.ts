import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import {
  childLink, event, familyUnion, person, personName, place, source,
} from '../schema'
import type { TenantTx } from '../tenant'
import type {
  ChildLink, Event, FamilyUnion, Person, PersonName, Place, Source,
} from '../repos'
import { takedownRepo } from '../repos'
import { formatDateFields, formatLifespan } from '@/lib/domain/date-display'
import {
  deriveMaritalStatus, deriveUnionStatus, isDerived,
  type MaritalStatus, type UnionFacts, type UnionStatus,
} from '@/lib/domain/marital-status'

export type PersonCard = {
  id: string
  displayName: string
  lifespan: string
  sexAtBirth: Person['sexAtBirth']
}

// sexAtBirth carries the column's full enum, unnarrowed. It used to be
// collapsed to M/F/U here because the only reader (the profile summary)
// could render nothing else; that reader now labels every value
// (GENDER_SUMMARY_LABEL in app/(authed)/person/labels.ts), so collapsing
// would be pure data loss — a person saved as NONBINARY would read back as
// "Gender not recorded". Widening the type is also what makes the label map
// exhaustive at tsc: a new enum member breaks the Record, not the display.

/** Display-ready marriage line for a union ("married 1998 in Dublin"). Both
 * halves are optional because the capture-first rule lets either one exist
 * alone — a MARRIAGE event is only written when at least one was given. */
export type MarriageDetails = {
  dateText: string | null
  placeText: string | null
}

export type PersonBundle = {
  person: Person
  names: PersonName[]
  events: Event[]
  eventPlaces: Record<string, Place>
  eventSources: Record<string, Source>
  maritalStatus: MaritalStatus
  maritalStatusIsDerived: boolean
  maidenName: string | null
  ownUnions: {
    union: FamilyUnion
    partner: PersonCard | null
    marriage: MarriageDetails | null
    children: { card: PersonCard; link: ChildLink }[]
  }[]
  parentUnions: {
    union: FamilyUnion
    parents: PersonCard[]
    siblings: PersonCard[]
  }[]
}

/** One union, kept whole. Both partner slots are positional and either may be
 * null: an ancestor union has no focus person in it, so there is no "the other
 * partner" to be relative to, and a partner may simply never have been
 * recorded.
 *
 * A slot holds an id ONLY when that person resolved to a visible card. A
 * soft-deleted partner nulls their slot rather than leaving a dangling id,
 * because the chart looks every id up in TreeGraph.people and must never come
 * back empty.
 *
 * `type` rides along for the maiden-name prompt: offering "did their name
 * change?" only makes sense for a MARRIAGE union, and a recorded `marriage`
 * (date/place) is NOT a reliable proxy for that — a MARRIAGE union with
 * neither field filled in has `marriage: null` too (capture-first: no event is
 * written when both are blank; see marriageDetailsFor). */
export type TreeUnion = {
  unionId: string
  partnerAId: string | null
  partnerBId: string | null
  marriage: MarriageDetails | null
  type: FamilyUnion['type']
  status: UnionStatus
  /** Ordered. The chart places children left-to-right in this order. */
  childIds: string[]
}

/** The focus view as a graph rather than four flat rows.
 *
 * Parentage is an edge — person X appears in union U's childIds — which is
 * exactly what a drawn connector needs, and exactly what the flat
 * parents/grandparents/siblings arrays this replaced destroyed: they could say
 * who the grandparents were but not which pair produced which parent.
 *
 * People are stored once, by id. A person can appear in two unions in the same
 * band (a parent who is also a partner in a cousin marriage); the by-id map
 * makes "one person, one node" a property of the data instead of a rule every
 * reader has to remember. It is also what replaces the explicit dedupe() the
 * flat arrays needed — see tests/profile-queries.test.ts's 4-grandparents
 * assertion, which now reads off the grandparent unions. */
export type TreeGraph = {
  focusId: string
  people: Record<string, PersonCard>
  grandparentUnions: TreeUnion[]
  parentUnions: TreeUnion[]
  focusUnions: TreeUnion[]
}

export type FocusBundle = {
  focus: PersonCard
  maritalStatus: MaritalStatus
  maritalStatusIsDerived: boolean
  maidenName: string | null
  graph: TreeGraph
}

// ---- PersonCard assembly ----

// Assertion-preference selection shared with the name/event repos: prefer the
// row flagged is_preferred, else fall back to the first row (createdAt order).
// Exported for the person-details page (Task 9): the same fallback rule
// picks the "primary" fact within a same-type group of competing
// assertions, and the page title's display name, without re-deriving the
// rule outside the query layer.
export function pickPreferred<T extends { isPreferred: boolean }>(rows: T[]): T | null {
  return rows.find((r) => r.isPreferred) ?? rows[0] ?? null
}

export function displayNameFor(names: PersonName[]): string {
  const preferred = pickPreferred(names)
  if (!preferred) return 'Unnamed person'
  const full = [preferred.given, preferred.surname].filter(Boolean).join(' ').trim()
  return full || 'Unnamed person'
}

function lifespanFor(events: Event[]): string {
  const birth = pickPreferred(events.filter((e) => e.type === 'BIRTH'))
  const death = pickPreferred(events.filter((e) => e.type === 'DEATH'))
  return formatLifespan(birth, death)
}

function dedupe(ids: (string | null)[]): string[] {
  return [...new Set(ids.filter((id): id is string => id !== null))]
}

// ---- batched loaders (fixed query count regardless of person-set size) ----

async function loadNamesByPersonIds(tx: TenantTx, ids: string[]): Promise<Map<string, PersonName[]>> {
  const map = new Map<string, PersonName[]>()
  if (ids.length === 0) return map
  const rows = await tx.select().from(personName)
    .where(inArray(personName.personId, ids))
    .orderBy(personName.createdAt)
  for (const row of rows) {
    const list = map.get(row.personId) ?? []
    list.push(row)
    map.set(row.personId, list)
  }
  return map
}

// Card assembly only ever reads BIRTH/DEATH for the lifespan string — narrow
// the query to those types rather than fetching every event on the person.
async function loadPersonLifeEventsByIds(tx: TenantTx, ids: string[]): Promise<Map<string, Event[]>> {
  const map = new Map<string, Event[]>()
  if (ids.length === 0) return map
  const rows = await tx.select().from(event)
    .where(and(
      eq(event.subjectType, 'PERSON'),
      inArray(event.subjectId, ids),
      inArray(event.type, ['BIRTH', 'DEATH']),
      isNull(event.deletedAt),
    ))
    .orderBy(event.createdAt)
  for (const row of rows) {
    const list = map.get(row.subjectId) ?? []
    list.push(row)
    map.set(row.subjectId, list)
  }
  return map
}

/** Rows to display cards, batching names and events for the whole set.
 *
 * Exported because three callers now need it: listPeople, loadCardMap and
 * getFamilyGraph. src/lib/db/queries/union.ts reimplemented it while it was
 * private — docs/FOLLOWUPS-union-editing.md calls that the highest-value
 * cleanup on its list — which meant adding a field to PersonCard required
 * remembering two places. */
export async function buildCards(tx: TenantTx, peopleRows: Person[]): Promise<PersonCard[]> {
  const ids = peopleRows.map((p) => p.id)
  // Sequential, not Promise.all: a transaction is bound to a single pg
  // connection, so concurrent queries on the same tx would interleave.
  const namesMap = await loadNamesByPersonIds(tx, ids)
  const eventsMap = await loadPersonLifeEventsByIds(tx, ids)
  return peopleRows.map((p) => ({
    id: p.id,
    displayName: displayNameFor(namesMap.get(p.id) ?? []),
    lifespan: lifespanFor(eventsMap.get(p.id) ?? []),
    sexAtBirth: p.sexAtBirth,
  }))
}

// Batched card lookup for an arbitrary set of person ids (partners, children,
// parents, siblings, grandparents, …). Soft-deleted people are silently
// dropped from the returned map — callers filter their id lists through it.
async function loadCardMap(tx: TenantTx, ids: (string | null)[]): Promise<Map<string, PersonCard>> {
  const uniqueIds = dedupe(ids)
  if (uniqueIds.length === 0) return new Map()
  const peopleRows = await tx.select().from(person)
    .where(and(inArray(person.id, uniqueIds), isNull(person.deletedAt)))
  const cards = await buildCards(tx, peopleRows)
  return new Map(cards.map((c) => [c.id, c]))
}

async function loadOwnUnions(tx: TenantTx, personId: string): Promise<FamilyUnion[]> {
  return tx.select().from(familyUnion)
    .where(and(
      or(eq(familyUnion.partnerAId, personId), eq(familyUnion.partnerBId, personId)),
      isNull(familyUnion.deletedAt),
    ))
    .orderBy(familyUnion.createdAt)
}

async function loadChildLinksByUnionIds(tx: TenantTx, unionIds: string[]): Promise<Map<string, ChildLink[]>> {
  const map = new Map<string, ChildLink[]>()
  if (unionIds.length === 0) return map
  // Ordered, and it matters. The chart lays siblings out left to right in this
  // order, so an unordered read makes the picture rearrange itself between page
  // loads — Postgres is under no obligation to return these rows consistently,
  // and it did not: the focus person sorted ahead of her own siblings, leaving
  // her partners drawn between them.
  //
  // `id` is the tiebreaker rather than decoration. now() is TRANSACTION-scoped
  // in Postgres, so every child added in one transaction — a whole seeded
  // family, an import — shares a created_at to the microsecond, and ordering on
  // it alone leaves those rows exactly as unordered as before. The uuid gives
  // an arbitrary order, but an arbitrary STABLE one, which is what the chart
  // needs. Birth order would be better still and is not recoverable here: it
  // would mean sorting on each child's BIRTH event, which this loader does not
  // read. Worth doing; not this change.
  const rows = await tx.select().from(childLink)
    .where(inArray(childLink.unionId, unionIds))
    .orderBy(childLink.createdAt, childLink.id)
  for (const row of rows) {
    const list = map.get(row.unionId) ?? []
    list.push(row)
    map.set(row.unionId, list)
  }
  return map
}

// Unions in which `personId` appears as a CHILD (i.e. that person's parent
// unions), batched: one child_link scan + one family_union scan regardless
// of how many parent unions exist.
async function loadParentUnions(tx: TenantTx, personId: string): Promise<FamilyUnion[]> {
  const links = await tx.select().from(childLink).where(eq(childLink.personId, personId))
  if (links.length === 0) return []
  const unionIds = dedupe(links.map((l) => l.unionId))
  const unions = await tx.select().from(familyUnion)
    .where(and(inArray(familyUnion.id, unionIds), isNull(familyUnion.deletedAt)))
    .orderBy(familyUnion.createdAt)
  return unions
}

function partnerIdOf(union: FamilyUnion, personId: string): string | null {
  return union.partnerAId === personId ? union.partnerBId : union.partnerAId
}

// ---- marital status, marriage details, maiden name ----

type UnionEventIndex = {
  /** unionId -> the preferred MARRIAGE event, when one was recorded. */
  marriageByUnion: Map<string, Event>
  /** unionIds carrying at least one live DIVORCE event. */
  divorcedUnionIds: Set<string>
}

// Marriage and divorce live on the UNION (subjectType 'UNION', subjectId =
// union id), never on a partner — a marriage is a property of the pair. One
// query covers every union in the set: a per-union lookup would be O(unions)
// round-trips on a transaction that can only run them one at a time anyway.
//
// Excludes any union where EITHER partner is under a LIVE takedown (Task 8b
// §R3/R4-adjacent finding — not in the original §3.6 audit). The wedding
// date and place are a fact about the couple, not solely about the partner
// who asked to leave: `isEmptyUnion` keeps drawing a union with children even
// after Task 8's card-nulling hides the taken-down partner's slot, so without
// this the tree chart still captions the node "Married 1962 · St Mary's,
// Boston" — identifying the removed partner through the date, the place, and
// whichever partner is still shown. An ORDINARY soft delete is unaffected,
// same exception `loadPeopleWithDeath` and `cardFor` (union.ts) already make.
async function loadUnionEvents(tx: TenantTx, unionIds: string[]): Promise<UnionEventIndex> {
  const divorcedUnionIds = new Set<string>()
  const marriageByUnion = new Map<string, Event>()
  if (unionIds.length === 0) return { marriageByUnion, divorcedUnionIds }

  const unionRows = await tx.select({
    id: familyUnion.id, partnerAId: familyUnion.partnerAId, partnerBId: familyUnion.partnerBId,
  }).from(familyUnion).where(inArray(familyUnion.id, unionIds))
  const partnerIds = dedupe(unionRows.flatMap((u) => [u.partnerAId, u.partnerBId]))
  const takenDown = await takedownRepo.liveForMany(tx, partnerIds)
  const liveUnionIds = unionRows
    .filter((u) => !(u.partnerAId !== null && takenDown.has(u.partnerAId))
      && !(u.partnerBId !== null && takenDown.has(u.partnerBId)))
    .map((u) => u.id)
  if (liveUnionIds.length === 0) return { marriageByUnion, divorcedUnionIds }

  const rows = await tx.select().from(event)
    .where(and(
      eq(event.subjectType, 'UNION'),
      inArray(event.subjectId, liveUnionIds),
      inArray(event.type, ['MARRIAGE', 'DIVORCE']),
      isNull(event.deletedAt),
    ))
    .orderBy(event.createdAt)

  const marriages = new Map<string, Event[]>()
  for (const row of rows) {
    if (row.type === 'DIVORCE') {
      divorcedUnionIds.add(row.subjectId)
      continue
    }
    const list = marriages.get(row.subjectId) ?? []
    list.push(row)
    marriages.set(row.subjectId, list)
  }
  // Competing assertions again: several sources may each claim a wedding
  // date, so the union shows the preferred one under the same rule names and
  // facts use elsewhere in this file.
  for (const [unionId, list] of marriages) {
    const preferred = pickPreferred(list)
    if (preferred) marriageByUnion.set(unionId, preferred)
  }
  return { marriageByUnion, divorcedUnionIds }
}

// Which of these people have a live DEATH event — one query for the whole
// partner set, feeding UnionFacts.partnerHasDeath (what separates WIDOWED
// from MARRIED). Deliberately not filtered by the partner's own
// person.deleted_at: soft-deleting a person does not soft-delete their
// unions, and while the union stands, the fact that ended it still holds.
// A soft-deleted DEATH event, by contrast, is a retracted assertion and must
// not count.
//
// The ONE exception (Task 8b, not in §3.6's original audit): a partner under
// a LIVE takedown is excluded before the query runs, so their DEATH event can
// no longer make a surviving spouse read "Widowed" — a fact whose only source
// is the removed person's own record. An ORDINARY soft delete is unaffected;
// the comment above still holds for it, which is why this filters on
// takedown specifically and not on deleted_at.
async function loadPeopleWithDeath(tx: TenantTx, ids: (string | null)[]): Promise<Set<string>> {
  const uniqueIds = dedupe(ids)
  if (uniqueIds.length === 0) return new Set()
  const takenDown = await takedownRepo.liveForMany(tx, uniqueIds)
  const liveIds = uniqueIds.filter((id) => !takenDown.has(id))
  if (liveIds.length === 0) return new Set()
  const rows = await tx.select({ subjectId: event.subjectId }).from(event)
    .where(and(
      eq(event.subjectType, 'PERSON'),
      inArray(event.subjectId, liveIds),
      eq(event.type, 'DEATH'),
      isNull(event.deletedAt),
    ))
  return new Set(rows.map((r) => r.subjectId))
}

// deriveMaritalStatus is pure and trusts these flags — computing them from
// real rows is this layer's job, not the derivation's.
function unionFactsFor(
  unions: FamilyUnion[], personId: string, deaths: Set<string>, divorced: Set<string>,
): UnionFacts[] {
  return unions.map((u) => {
    // Either slot may hold the person being derived for, and the other slot
    // may be NULL (a union whose partner was never recorded) — a partner who
    // isn't in the tree can't have a death event.
    const partnerId = partnerIdOf(u, personId)
    return {
      type: u.type,
      isCurrent: u.isCurrent,
      deletedAt: u.deletedAt,
      partnerHasDeath: partnerId !== null && deaths.has(partnerId),
      hasDivorceEvent: divorced.has(u.id),
    }
  })
}

// Maiden name is derived, never stored: it only exists when the name someone
// goes by today is a MARRIED name AND a birth name records a *different*
// surname. A same-surname marriage yields null, not '' — the UI branches on
// presence, and an empty string would render an empty label.
function maidenNameFor(names: PersonName[]): string | null {
  const preferred = pickPreferred(names)
  if (!preferred) return null
  // A MARRIED name must EXIST, but it need not be the one on display. It used
  // to have to be, which broke the moment someone had both a married name and
  // a nickname: the nickname is what they go by, so the née silently vanished.
  //
  // Existence is still required, and is what separates a maiden name from any
  // other reason two rows disagree about a surname — an anglicisation, a
  // religious name, a spelling correction.
  if (!names.some((n) => n.type === 'MARRIED')) return null
  const birth = pickPreferred(names.filter((n) => n.type === 'BIRTH'))
  const birthSurname = birth?.surname?.trim() ?? ''
  if (birthSurname === '' || birthSurname === (preferred.surname?.trim() ?? '')) return null
  return birthSurname
}

function marriageDetailsFor(
  row: Event | undefined, places: Record<string, Place>,
): MarriageDetails | null {
  if (!row) return null
  // formatDateFields returns '' for an event recorded with a place but no
  // date; null keeps "absent" a single representable state for the UI.
  return {
    dateText: formatDateFields(row) || null,
    placeText: (row.placeId ? places[row.placeId]?.rawText : null) ?? null,
  }
}

// ---- public queries ----

// Shared by getPersonBundle (live people only) and getPersonBundleForDetails
// (Task 9: the details page must still render a soft-deleted person — facts,
// names, and history all survive a soft delete, only visibility changes —
// so it needs the exact same bundle assembly, just reached without the
// isNull(deletedAt) gate on the initial row lookup).
async function assemblePersonBundle(tx: TenantTx, personRow: Person): Promise<PersonBundle> {
  const personId = personRow.id

  // Sequential, not Promise.all: a transaction is bound to a single pg
  // connection, so concurrent queries on the same tx would interleave.
  const names = await tx.select().from(personName)
    .where(eq(personName.personId, personId)).orderBy(personName.createdAt)
  const events = await tx.select().from(event)
    .where(and(eq(event.subjectType, 'PERSON'), eq(event.subjectId, personId), isNull(event.deletedAt)))
    .orderBy(event.createdAt)
  const ownUnionRows = await loadOwnUnions(tx, personId)
  const parentUnionRows = await loadParentUnions(tx, personId)

  // Marital status inputs: two fixed queries for the whole union set, not two
  // per union. Still sequential — same shared-connection rule as above.
  const ownUnionIds = ownUnionRows.map((u) => u.id)
  const ownPartnerIds = ownUnionRows.map((u) => partnerIdOf(u, personId))
  const { marriageByUnion, divorcedUnionIds } = await loadUnionEvents(tx, ownUnionIds)
  const partnersWithDeath = await loadPeopleWithDeath(tx, ownPartnerIds)

  // Marriage places ride along in the person's own place lookup rather than
  // costing a second round-trip: eventPlaces is a by-id index, so the extra
  // rows are invisible to callers that only look up their own events.
  const placeIds = dedupe([
    ...events.map((e) => e.placeId),
    ...events.map((e) => e.fromPlaceId),
    ...[...marriageByUnion.values()].map((e) => e.placeId),
  ])
  const placeRows = placeIds.length
    ? await tx.select().from(place).where(inArray(place.id, placeIds))
    : []
  const eventPlaces: Record<string, Place> = Object.fromEntries(placeRows.map((p) => [p.id, p]))

  // Source attribution for competing assertions (Task 9 Facts section: "Also
  // recorded: 1924 (per As told by Aunt Mary)") — batched the same way as
  // eventPlaces above, not a per-event lookup.
  const sourceIds = dedupe(events.map((e) => e.sourceId))
  const sourceRows = sourceIds.length
    ? await tx.select().from(source).where(inArray(source.id, sourceIds))
    : []
  const eventSources: Record<string, Source> = Object.fromEntries(sourceRows.map((s) => [s.id, s]))

  // own unions: partners + children, batched.
  const ownChildLinksByUnion = await loadChildLinksByUnionIds(tx, ownUnionIds)
  const ownChildIds = [...ownChildLinksByUnion.values()].flat().map((l) => l.personId)
  const ownCardMap = await loadCardMap(tx, [...ownPartnerIds, ...ownChildIds])

  const ownUnions = ownUnionRows.map((u) => {
    const partnerId = partnerIdOf(u, personId)
    const partner = partnerId ? ownCardMap.get(partnerId) ?? null : null
    const links = ownChildLinksByUnion.get(u.id) ?? []
    const children = links
      .map((link) => {
        const card = ownCardMap.get(link.personId)
        return card ? { card, link } : null
      })
      .filter((x): x is { card: PersonCard; link: ChildLink } => x !== null)
    return { union: u, partner, marriage: marriageDetailsFor(marriageByUnion.get(u.id), eventPlaces), children }
  })

  // parent unions: parents + siblings, batched.
  const parentUnionIds = parentUnionRows.map((u) => u.id)
  const siblingLinksByUnion = await loadChildLinksByUnionIds(tx, parentUnionIds)
  const parentIds = parentUnionRows.flatMap((u) => [u.partnerAId, u.partnerBId])
  const siblingIds = [...siblingLinksByUnion.values()].flat()
    .map((l) => l.personId)
    .filter((id) => id !== personId)
  const parentCardMap = await loadCardMap(tx, [...parentIds, ...siblingIds])

  const parentUnions = parentUnionRows.map((u) => {
    const parents = dedupe([u.partnerAId, u.partnerBId])
      .map((id) => parentCardMap.get(id))
      .filter((c): c is PersonCard => c !== undefined)
    const links = siblingLinksByUnion.get(u.id) ?? []
    const siblings = dedupe(links.map((l) => l.personId).filter((id) => id !== personId))
      .map((id) => parentCardMap.get(id))
      .filter((c): c is PersonCard => c !== undefined)
    return { union: u, parents, siblings }
  })

  const facts = unionFactsFor(ownUnionRows, personId, partnersWithDeath, divorcedUnionIds)

  return {
    person: personRow, names, events, eventPlaces, eventSources,
    maritalStatus: deriveMaritalStatus(facts, personRow.maritalStatusOverride),
    maritalStatusIsDerived: isDerived(personRow.maritalStatusOverride),
    maidenName: maidenNameFor(names),
    ownUnions, parentUnions,
  }
}

export async function getPersonBundle(tx: TenantTx, personId: string): Promise<PersonBundle | null> {
  const [personRow] = await tx.select().from(person)
    .where(and(eq(person.id, personId), isNull(person.deletedAt)))
  if (!personRow) return null
  return assemblePersonBundle(tx, personRow)
}

// Task 9: the details page's soft-deleted-person banner ("This person was
// removed — Undo?") needs the person's full bundle (facts/names/history
// still render — nothing is destroyed by a soft delete) even when
// deletedAt is set, so unlike getPersonBundle above this skips the
// isNull(deletedAt) gate on the initial lookup. Every other call site
// (focus tree, card assembly, listPeople) must keep using getPersonBundle /
// getFocusBundle, which stay soft-delete-filtered exactly as before.
//
// It now also reports whether the person is under a LIVE takedown, because the
// page must gate on that: this function's whole reason for skipping the
// liveness filter is so the removal banner can render the record behind it,
// and for a takedown that record is exactly what must not render. The page
// decides what to show; this reports the fact. Returning the bundle even for a
// taken-down person is deliberate — the curator's retract control needs it.
export async function getPersonBundleForDetails(
  tx: TenantTx, personId: string,
): Promise<{ bundle: PersonBundle | null; takenDown: boolean }> {
  const [personRow] = await tx.select().from(person).where(eq(person.id, personId))
  if (!personRow) return { bundle: null, takenDown: false }
  const takenDown = (await takedownRepo.liveFor(tx, personId)) !== undefined
  return { bundle: await assemblePersonBundle(tx, personRow), takenDown }
}

// A union carries no information when it has no children AND fewer than two
// visible partners. That is the "Partner not recorded" group with nothing under
// it: it asserts only that the focus person exists, which the page already
// says in its own title.
//
// "Fewer than two", not "both slots empty" — the phrasing that looks right and
// is wrong. In the focus person's own unions slot A holds the focus person, so
// the naive rule never fires precisely where it is most needed.
//
// A union with children and one partner is NOT empty and stays: single-parent
// families and soft-deleted spouses are both real records whose children must
// remain reachable. A union with two partners and no children also stays — the
// marriage is itself the information.
//
// Nothing is deleted here. This decides only what the chart draws;
// getPersonBundle.ownUnions still returns every union, so a hidden one stays
// reachable and deletable from the details and union pages.
function isEmptyUnion(u: TreeUnion): boolean {
  const visible = [u.partnerAId, u.partnerBId].filter((id) => id !== null).length
  return u.childIds.length === 0 && visible < 2
}

// WIDOWED is decided by EITHER partner having died, not by one nominated slot.
//
// This used to consult whichever slot was not the focus person, which is right
// for that person's own unions and wrong everywhere else: with no focus person
// to be relative to, it fell through to slot A, so a union whose slot-B partner
// had died read as CURRENT. Which slot holds whom is an accident of how the row
// was written, and the question here is about the union — did it end in death —
// not about one of the two people in it.
//
// deriveMaritalStatus still asks the focus-relative question separately, via
// unionFactsFor. This is only the union's own display status.
function buildTreeUnions(
  rows: FamilyUnion[],
  childLinksByUnion: Map<string, ChildLink[]>,
  cardMap: Map<string, PersonCard>,
  marriageByUnion: Map<string, Event>,
  places: Record<string, Place>,
  deaths: Set<string>,
  divorced: Set<string>,
): TreeUnion[] {
  // Null out any slot whose person is not visible, so every id that survives
  // is guaranteed to resolve in TreeGraph.people.
  const slot = (id: string | null) => (id !== null && cardMap.has(id) ? id : null)
  return rows.map((u) => {
    const partners = [u.partnerAId, u.partnerBId].filter((id): id is string => id !== null)
    return {
      unionId: u.id,
      partnerAId: slot(u.partnerAId),
      partnerBId: slot(u.partnerBId),
      marriage: marriageDetailsFor(marriageByUnion.get(u.id), places),
      type: u.type,
      status: deriveUnionStatus({
        type: u.type,
        isCurrent: u.isCurrent,
        deletedAt: u.deletedAt,
        partnerHasDeath: partners.some((id) => deaths.has(id)),
        hasDivorceEvent: divorced.has(u.id),
      }),
      childIds: dedupe((childLinksByUnion.get(u.id) ?? []).map((l) => l.personId))
        .filter((id) => cardMap.has(id)),
    }
  }).filter((u) => !isEmptyUnion(u))
}

/** Every person and every union in the tenant, for the whole-tree view.
 *
 * Deliberately unfiltered on people: someone entered but not yet connected to
 * anyone still appears, and the layout draws them as a single-card island. A
 * view that claims to show the whole family must not quietly drop the people
 * you have not linked up yet.
 *
 * Unions ARE filtered, by the same isEmptyUnion rule the focus view uses — a
 * union with no children and fewer than two visible partners records nothing.
 *
 * This is what the focus bundle structurally cannot give you. getFocusBundle
 * walks a fixed four bands out from one person, so an aunt, an uncle or a
 * cousin is not merely off-screen there, it is never loaded. */
export type FamilyGraph = {
  people: Record<string, PersonCard>
  unions: TreeUnion[]
}

export async function getFamilyGraph(tx: TenantTx): Promise<FamilyGraph> {
  // Sequential, not Promise.all: a transaction is bound to a single pg
  // connection, so concurrent queries on the same tx would interleave.
  const peopleRows = await tx.select().from(person).where(isNull(person.deletedAt))
  const cards = await buildCards(tx, peopleRows)
  const cardMap = new Map(cards.map((c) => [c.id, c]))

  const unionRows = await tx.select().from(familyUnion)
    .where(isNull(familyUnion.deletedAt))
    .orderBy(familyUnion.createdAt, familyUnion.id)

  const unionIds = unionRows.map((u) => u.id)
  const childLinks = await loadChildLinksByUnionIds(tx, unionIds)
  const { marriageByUnion, divorcedUnionIds } = await loadUnionEvents(tx, unionIds)
  const deaths = await loadPeopleWithDeath(tx, peopleRows.map((p) => p.id))

  const placeIds = dedupe([...marriageByUnion.values()].map((e) => e.placeId))
  const placeRows = placeIds.length
    ? await tx.select().from(place).where(inArray(place.id, placeIds))
    : []
  const places: Record<string, Place> = Object.fromEntries(placeRows.map((p) => [p.id, p]))

  const unions = buildTreeUnions(
    unionRows, childLinks, cardMap, marriageByUnion, places, deaths, divorcedUnionIds,
  )

  return { people: Object.fromEntries(cardMap), unions }
}

export async function getFocusBundle(tx: TenantTx, personId: string): Promise<FocusBundle | null> {
  const [personRow] = await tx.select().from(person)
    .where(and(eq(person.id, personId), isNull(person.deletedAt)))
  if (!personRow) return null

  // Sequential, not Promise.all: a transaction is bound to a single pg
  // connection, so concurrent queries on the same tx would interleave.
  const names = await tx.select().from(personName)
    .where(eq(personName.personId, personId)).orderBy(personName.createdAt)
  const events = await tx.select().from(event)
    .where(and(eq(event.subjectType, 'PERSON'), eq(event.subjectId, personId), isNull(event.deletedAt)))
    .orderBy(event.createdAt)
  const ownUnionRows = await loadOwnUnions(tx, personId)
  const parentUnionRows = await loadParentUnions(tx, personId)

  // parents + siblings from the focus person's parent unions. The focus person
  // is NOT filtered out of the sibling set the way the old flat `siblings`
  // array filtered them: the chart draws them among their siblings, as another
  // child of the same union.
  const parentIds = dedupe(parentUnionRows.flatMap((u) => [u.partnerAId, u.partnerBId]))
  const parentUnionIds = parentUnionRows.map((u) => u.id)
  const siblingLinksByUnion = await loadChildLinksByUnionIds(tx, parentUnionIds)
  const siblingIds = dedupe([...siblingLinksByUnion.values()].flat().map((l) => l.personId))

  // grandparents: the parent unions of each parent, batched over the whole parent set.
  const grandChildLinks = parentIds.length
    ? await tx.select().from(childLink).where(inArray(childLink.personId, parentIds))
    : []
  const grandUnionIds = dedupe(grandChildLinks.map((l) => l.unionId))
  const grandUnionRows = grandUnionIds.length
    ? await tx.select().from(familyUnion)
        .where(and(inArray(familyUnion.id, grandUnionIds), isNull(familyUnion.deletedAt)))
    : []
  const grandparentIds = dedupe(grandUnionRows.flatMap((u) => [u.partnerAId, u.partnerBId]))

  // focus's own unions: partners + children.
  const ownUnionIds = ownUnionRows.map((u) => u.id)
  const ownChildLinksByUnion = await loadChildLinksByUnionIds(tx, ownUnionIds)
  const ownPartnerIds = ownUnionRows.map((u) => partnerIdOf(u, personId))
  const ownChildIds = [...ownChildLinksByUnion.values()].flat().map((l) => l.personId)

  // Same two fixed queries as the person bundle. Both halves are used here
  // now: DIVORCE feeds the status derivation, MARRIAGE feeds each union's
  // "Married 1962 · St Mary's, Boston" header on the focus page.
  const { marriageByUnion, divorcedUnionIds } = await loadUnionEvents(tx, ownUnionIds)
  const partnersWithDeath = await loadPeopleWithDeath(tx, ownPartnerIds)

  // Only the marriage events' places — unlike the person bundle, the focus
  // page renders no per-event place of its own, so there is nothing else to
  // batch this with. Skipped entirely when no marriage carries a place.
  const marriagePlaceIds = dedupe([...marriageByUnion.values()].map((e) => e.placeId))
  const marriagePlaceRows = marriagePlaceIds.length
    ? await tx.select().from(place).where(inArray(place.id, marriagePlaceIds))
    : []
  const marriagePlaces: Record<string, Place> = Object.fromEntries(marriagePlaceRows.map((p) => [p.id, p]))

  // The ancestor bands need what the old flat arrays never did: their own
  // child links (to draw a drop from each couple to the parent they produced),
  // their own marriage/divorce events, and their own partner deaths.
  //
  // Grandparent child links come from grandChildLinks, already loaded and
  // already scoped to parentIds — the chart draws a grandparent couple's line
  // down to the focus person's parents, not to their aunts and uncles, who are
  // outside this bundle entirely. No extra query.
  const ancestorChildLinks = new Map(siblingLinksByUnion)
  for (const link of grandChildLinks) {
    const list = ancestorChildLinks.get(link.unionId) ?? []
    list.push(link)
    ancestorChildLinks.set(link.unionId, list)
  }

  const ancestorUnionIds = [...parentUnionIds, ...grandUnionIds]
  const ancestorEvents = await loadUnionEvents(tx, ancestorUnionIds)
  const ancestorDeaths = await loadPeopleWithDeath(tx, [...parentIds, ...grandparentIds])
  const ancestorPlaceIds = dedupe([...ancestorEvents.marriageByUnion.values()].map((e) => e.placeId))
  const ancestorPlaceRows = ancestorPlaceIds.length
    ? await tx.select().from(place).where(inArray(place.id, ancestorPlaceIds))
    : []
  const allPlaces: Record<string, Place> = {
    ...marriagePlaces,
    ...Object.fromEntries(ancestorPlaceRows.map((p) => [p.id, p])),
  }

  const cardMap = await loadCardMap(tx, [
    ...parentIds, ...siblingIds, ...grandparentIds, ...ownPartnerIds, ...ownChildIds,
  ])

  const focus: PersonCard = {
    id: personRow.id,
    displayName: displayNameFor(names),
    lifespan: lifespanFor(events),
    sexAtBirth: personRow.sexAtBirth,
  }
  // The focus person's own card is assembled here from rows already in hand,
  // not fetched — but the chart resolves every id through the same map, so it
  // has to be in it. Set unconditionally: a person with no parent union is not
  // in siblingIds and would otherwise be missing from their own tree.
  cardMap.set(focus.id, focus)

  const facts = unionFactsFor(ownUnionRows, personId, partnersWithDeath, divorcedUnionIds)

  const graph: TreeGraph = {
    focusId: personRow.id,
    people: Object.fromEntries(cardMap),
    grandparentUnions: buildTreeUnions(
      grandUnionRows, ancestorChildLinks, cardMap, ancestorEvents.marriageByUnion,
      allPlaces, ancestorDeaths, ancestorEvents.divorcedUnionIds,
    ),
    parentUnions: buildTreeUnions(
      parentUnionRows, ancestorChildLinks, cardMap, ancestorEvents.marriageByUnion,
      allPlaces, ancestorDeaths, ancestorEvents.divorcedUnionIds,
    ),
    focusUnions: buildTreeUnions(
      ownUnionRows, ownChildLinksByUnion, cardMap, marriageByUnion,
      allPlaces, partnersWithDeath, divorcedUnionIds,
    ),
  }

  return {
    focus,
    maritalStatus: deriveMaritalStatus(facts, personRow.maritalStatusOverride),
    maritalStatusIsDerived: isDerived(personRow.maritalStatusOverride),
    maidenName: maidenNameFor(names),
    graph,
  }
}

// One card, by id — the whole bundle machinery is overkill when all the
// caller wants is a name to put in a sentence. Built for the focus page's
// "just added" banner, whose id comes off the query string: `tx` is
// RLS-scoped, so another tenant's id simply returns null here rather than
// leaking a name, and the isNull(deletedAt) gate means a since-removed
// person does too. The uuid-shape check is the CALLER's job (a malformed id
// is a 22P02 from Postgres, not a null) — see person/[id]/page.tsx.
export async function getPersonCard(tx: TenantTx, personId: string): Promise<PersonCard | null> {
  const [row] = await tx.select().from(person)
    .where(and(eq(person.id, personId), isNull(person.deletedAt)))
  if (!row) return null
  const [card] = await buildCards(tx, [row])
  return card ?? null
}

export async function listPeople(tx: TenantTx): Promise<PersonCard[]> {
  const peopleRows = await tx.select().from(person).where(isNull(person.deletedAt))
  const cards = await buildCards(tx, peopleRows)
  // Stable tie-break on id: displayName alone collides for every unnamed
  // person ('Unnamed person' is the default state for a newly-created
  // person), and without a deterministic secondary key the picker list
  // would reorder across calls for any tenant with more than one of them.
  return cards.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id))
}
