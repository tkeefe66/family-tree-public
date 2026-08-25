import { and, desc, eq, inArray } from 'drizzle-orm'
import { lockTenantGraph, type TenantTx } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import {
  revision, appUser, person, personName, familyUnion, childLink, event,
  place, source, contactMethod, story,
} from '@/lib/db/schema'
import { recordRevisions } from '@/lib/db/revisions'
import {
  personRepo, nameRepo, unionRepo, eventRepo, storyRepo, clearPreferredNames, clearPreferredEvents,
  takedownRepo,
  type Person, type PersonName, type FamilyUnion, type ChildLink, type Event, type Story,
} from '@/lib/db/repos'
import { assertNoCycleForUnionPartner } from './graph-guard'
import { assertMarriageAllowedOn } from './marriage-rule'
import { findLiveUnionEvent, LEAVE_MARRIAGE_MESSAGE } from './family'
import {
  runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx,
} from './context'

export type Revision = typeof revision.$inferSelect

const CONTACT_UNDO_ERROR = "Contact changes can't be undone from history"
const WHITELIST_UNDO_ERROR = "This change can't be undone automatically."
export const TAKEDOWN_UNDO_ERROR =
  'This person was removed at their own request. Use Retract takedown instead.'

// ---- per-table column whitelist ----
//
// Only fields listed here can be undone by a dynamic UPDATE. `field` is the
// snake_case DB column name (as stored on revision.field); the caster turns
// the jsonb old_value (string | null | boolean) into the value the drizzle
// column actually expects — every field is a pass-through except the two
// deleted_at columns, which arrive as an ISO string or null and need a real
// Date (or null) to satisfy the timestamp column.
type Caster = (v: unknown) => unknown
const identity: Caster = (v) => v
const toDateOrNull: Caster = (v) => (v === null || v === undefined ? null : new Date(v as string))

const WHITELIST: Record<string, Record<string, Caster>> = {
  person: {
    sex_at_birth: identity, notes: identity, privacy_override: identity, deleted_at: toDateOrNull,
    deleted_by: identity,
    // Task 9's marital-status override is an ordinary person column written
    // through personRepo.update, so it produces a revision and a History row
    // with an Undo button like every other one. Omitting it here made that
    // button the only one on the page that always failed.
    marital_status_override: identity,
  },
  person_name: {
    given: identity, middle: identity, surname: identity, suffix: identity,
    type: identity, is_preferred: identity,
  },
  family_union: {
    partner_a_id: identity, partner_b_id: identity, type: identity, is_current: identity,
  },
  child_link: {
    relationship_to_parent_a: identity, relationship_to_parent_b: identity,
  },
  event: {
    date_qualifier: identity, date_precision: identity, date_start: identity, date_end: identity,
    date_text: identity, place_id: identity, description: identity, is_preferred: identity,
    // Same story as marital_status_override above, one branch later:
    // submitEditFact always sends isUncertain, _updateEvent always folds it
    // into the patch, and eventRepo.update records it as a lone ungrouped
    // revision — so ticking "Not certain about this" on any fact produced an
    // Activity row whose Undo button could only ever fail.
    is_uncertain: identity,
    deleted_at: toDateOrNull, deleted_by: identity,
  },
  story: {
    title: identity, body_text: identity, about_year: identity, is_uncertain: identity,
    deleted_at: toDateOrNull, deleted_by: identity,
  },
}

function toCamel(field: string): string {
  return field.replace(/_([a-z])/g, (_match, c: string) => c.toUpperCase())
}

// jsonb columns need JSON-serializable values; a Date doesn't round-trip on
// its own the way personRepo.softDelete's `.toISOString()` convention shows.
function toJsonValue(v: unknown): unknown {
  return v instanceof Date ? v.toISOString() : v
}

// Rule (T4/T5 carryover): FK checks bypass RLS, so the record a revision
// points at is verified through a tenant-scoped read before it's touched —
// even though the revision row itself was already read through `tx` (RLS
// already proved it belongs to this tenant).
async function getTargetRecord(
  tx: TenantTx, tableName: string, recordId: string,
): Promise<Person | PersonName | FamilyUnion | ChildLink | Event | Story | undefined> {
  switch (tableName) {
    case 'person': return personRepo.get(tx, recordId)
    case 'person_name': return nameRepo.get(tx, recordId)
    case 'family_union': return unionRepo.get(tx, recordId)
    case 'child_link': return unionRepo.getChild(tx, recordId)
    case 'event': return eventRepo.get(tx, recordId)
    case 'story': return storyRepo.get(tx, recordId)
    default: return undefined
  }
}

async function applyFieldUpdate(
  tx: TenantTx, tableName: string, recordId: string, jsKey: string, value: unknown,
): Promise<void> {
  switch (tableName) {
    case 'person':
      await tx.update(person).set({ [jsKey]: value } as Partial<typeof person.$inferInsert>)
        .where(eq(person.id, recordId))
      return
    case 'person_name':
      await tx.update(personName).set({ [jsKey]: value } as Partial<typeof personName.$inferInsert>)
        .where(eq(personName.id, recordId))
      return
    case 'family_union':
      await tx.update(familyUnion).set({ [jsKey]: value } as Partial<typeof familyUnion.$inferInsert>)
        .where(eq(familyUnion.id, recordId))
      return
    case 'child_link':
      await tx.update(childLink).set({ [jsKey]: value } as Partial<typeof childLink.$inferInsert>)
        .where(eq(childLink.id, recordId))
      return
    case 'event':
      await tx.update(event).set({ [jsKey]: value } as Partial<typeof event.$inferInsert>)
        .where(eq(event.id, recordId))
      return
    case 'story':
      await tx.update(story).set({ [jsKey]: value } as Partial<typeof story.$inferInsert>)
        .where(eq(story.id, recordId))
      return
    default:
      throw new Error(`applyFieldUpdate: unreachable table ${tableName}`)
  }
}

// MARRIAGE INVARIANT (Task 9, extended by its fix round 1). "A recorded
// wedding and a non-marriage union must never coexist" is one invariant with
// TWO undoable sides, and undo can walk in from either — applyFieldUpdate is
// a raw column write, so neither _updateUnion's guard nor
// assertMarriageAllowedOn binds it, and the Activity feed puts an Undo button
// on every revision unconditionally.
//
//   Door 1 — the union moves away from MARRIAGE. Undoing a
//   PARTNERSHIP → MARRIAGE type change while a wedding is on record. Newly
//   reachable because Task 2 made `type` editable at all; before that, no
//   type revision existed to undo.
//
//   Door 2 — the marriage event moves back. Clear the wedding (soft-deletes
//   the event), legitimately retype the union to PARTNERSHIP now that no
//   marriage is recorded, then undo the event's soft delete. Every step is a
//   real user action; the last one restores a MARRIAGE event onto a
//   PARTNERSHIP union. Found by fix-round-1 review with a probe, not by
//   enumerating writers — the enumeration was of `family_union.type` writers
//   and this door never touches that column.
//
// Both land on the same displayed contradiction ("Married 1962" over
// "Partnered"), so both refuse here, keyed off the value being RESTORED
// rather than off where the column currently sits: staleness (checked before
// this on both paths) has already proven the column still holds new_value,
// and keying on the destination is what stops 'UNKNOWN' being a hole to walk
// through alongside 'PARTNERSHIP'.
//
// Deliberately narrow on both sides. Door 1 is scoped to `type` — is_current
// carries no such rule, since a relationship can end without a divorce ever
// being recorded. Door 2 is scoped to a UNION-subject MARRIAGE event — a
// restored DIVORCE event is ordinary (a partnership can end too), and a
// person-subject event has no union to contradict.
//
// The questions are asked elsewhere, never restated here: findLiveUnionEvent
// + LEAVE_MARRIAGE_MESSAGE (family.ts) for door 1, and assertMarriageAllowedOn
// (marriage-rule.ts — the same predicate _addSpouse, _setUnionEvent and
// _addEvent ask before writing a wedding) for door 2.
async function assertUndoPreservesMarriage(
  tx: TenantTx, tableName: string, recordId: string, target: unknown,
  field: string, value: unknown,
): Promise<void> {
  // Door 1: family_union.type leaving MARRIAGE.
  if (tableName === 'family_union' && field === 'type' && value !== 'MARRIAGE') {
    if (await findLiveUnionEvent(tx, recordId, 'MARRIAGE')) {
      throw new ActionError(LEAVE_MARRIAGE_MESSAGE)
    }
    return
  }

  // Door 2: event.deleted_at being cleared — i.e. a soft-deleted event coming
  // back. `value === null` is what makes this a restore rather than a
  // removal; the deleted_at caster (toDateOrNull) yields a Date for the
  // latter, which no rule here is about.
  if (tableName === 'event' && field === 'deleted_at' && value === null) {
    // `target` is the caller's pre-undo snapshot of this very event row —
    // subjectType/subjectId/type are immutable under any undo, so reading
    // them from it is valid. Sanctioned assertion: getTargetRecord returns a
    // union of row types and tableName has already discriminated it.
    const row = target as Event
    if (row.subjectType !== 'UNION' || row.type !== 'MARRIAGE') return
    const union = await unionRepo.get(tx, row.subjectId)
    // Unreadable union under a tenant-scoped read: refuse rather than
    // restore. event.subjectId is polymorphic and not FK-backed, so nothing
    // else proves the union is even in this tenant — the same reasoning
    // _setUnionEvent applies before attaching an event to a union.
    if (!union) throw new ActionError('Record not found')
    assertMarriageAllowedOn(union.type)
  }
}

// ---- listRevisionsFor / listRecentRevisions ----

export async function listRevisionsFor(
  tx: TenantTx, tableName: string, recordId: string,
): Promise<Revision[]> {
  return tx.select().from(revision)
    .where(and(eq(revision.tableName, tableName), eq(revision.recordId, recordId)))
    .orderBy(desc(revision.changedAt))
}

// revision.field values that hold an app_user id rather than domain data.
// Task 4 started recording deleted_by, which put a bare UUID in front of end
// users in the Activity feed; these render as a display name instead, using
// the same app_user join attachChangedByNames already does for changedBy.
const USER_ID_FIELDS = new Set(['deleted_by'])

function asUserId(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

function formatValue(v: unknown, field: string, nameById: Map<string, string>): string {
  // '' counts as empty too: rows predating the blank-text normalization still
  // hold empty strings, and rendering one as nothing produced "Details: → (empty)".
  if (v === null || v === undefined || v === '') return '(empty)'
  if (USER_ID_FIELDS.has(field)) return nameById.get(String(v)) ?? '(unknown)'
  return String(v)
}

// The feed is read by relatives, not by whoever wrote the schema. Keys cover
// every whitelisted column above — the only fields an undo can move — plus a
// few that are merely recordable (story.prompt), since a revision renders here
// whether or not it can be undone. The fallback exists so a newly added column
// degrades to "Some new field" rather than leaking snake_case; a test pins the
// whitelist half so the next new column is caught rather than degraded.
const FIELD_LABELS: Record<string, string> = {
  sex_at_birth: 'Sex at birth', notes: 'Notes', privacy_override: 'Privacy',
  deleted_at: 'Removed', deleted_by: 'Removed by',
  // "Marital status", not the auto-degraded "Marital status override": the
  // column name carries a distinction (override vs. derived) that only the
  // schema cares about — to a reader of the feed it is just the status.
  // The VALUE still renders as the raw enum (WIDOWED), matching how
  // sex_at_birth already reads (U → F): formatValue has no enum-humanising
  // mechanism, and the display labels that would supply one live in
  // src/app/.../labels.ts, which this layer must not import.
  marital_status_override: 'Marital status',
  given: 'Given name', middle: 'Middle name', surname: 'Surname', suffix: 'Suffix',
  type: 'Type', is_preferred: 'Preferred',
  partner_a_id: 'First partner', partner_b_id: 'Second partner', is_current: 'Current',
  relationship_to_parent_a: 'Relationship to first parent',
  relationship_to_parent_b: 'Relationship to second parent',
  date_text: 'Date', date_qualifier: 'Date qualifier', date_precision: 'Date precision',
  date_start: 'Start date', date_end: 'End date',
  place_id: 'Place', description: 'Details',
  // The five columns migration 0010 added, plus the two story columns the
  // table had all along and nothing had ever written until this branch. Left
  // out, the fallback degraded them to "Is uncertain" / "Body text" /
  // "About year" — schema words in a feed relatives read. "Not certain" and
  // "Memory" match what the forms that write them actually say.
  is_uncertain: 'Not certain', prompt: 'Prompt',
  title: 'Title', body_text: 'Memory', about_year: 'About what year',
}

function labelFor(field: string): string {
  const known = FIELD_LABELS[field]
  if (known) return known
  const spaced = field.replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

function summarize(r: Revision, nameById: Map<string, string>): string {
  if (r.redacted) return 'contact updated'
  const before = formatValue(r.oldValue, r.field, nameById)
  const after = formatValue(r.newValue, r.field, nameById)
  return `${labelFor(r.field)}: ${before} → ${after}`
}

export type RevisionSummary = Revision & {
  summary: string
  changedByName: string | null
  /** Whether the row this revision describes is still there.
   *
   * A soft delete leaves the row, so undoing one is normal and this stays
   * true. It goes false only for a HARD delete — an admin reset, an importer
   * clearing up — after which the history entry is still true and worth
   * showing, but there is nothing left to undo it onto. The Activity feed uses
   * this to stop offering a button that can only fail. */
  recordExists: boolean
  /** Whether this revision is part of a person's LIVE takedown removal —
   *  i.e. `_undoRevision`'s takedown guard would refuse to undo it.
   *
   *  isUndoOffered is a pure synchronous predicate (kept that way
   *  deliberately — see AGENTS.md), but "is this a takedown" needs a
   *  database read (`takedownRepo.liveForMany`), so the read happens here,
   *  in the async listers, and the answer rides along as a plain boolean the
   *  predicate can just look at. Only ever true for a `tableName === 'person'`
   *  row — the guard it mirrors is scoped the same way. False for a
   *  RETRACTED takedown, matching the guard's own `liveFor*` (not
   *  "a row exists") reading. */
  takenDown: boolean
  /** WHICH record this revision is about, named — the person removed, the
   *  account whose access changed. Null where the table has no name to show.
   *
   *  The Activity feed had no subject at all. Every row named the ACTOR and
   *  nothing else, twice over for a removal: `summarizeGroup` renders
   *  "Removed by Tom Keefe" and the byline underneath renders "— Tom Keefe".
   *  So the feed answered "who did it" in duplicate and never "to whom",
   *  while offering an Undo button for a change the reader could not
   *  identify. Undoing from that page was a guess.
   *
   *  Deliberately NOT masked for a person under a live takedown. This page is
   *  CURATOR-only (activity/page.tsx's own gate), the change log is stated to
   *  retain the name (spec §3.6, and the /privacy copy says so), and the
   *  values beside it already spell it out — `Given name: Anna → Anne`
   *  renders regardless. Masking only the subject would be theatre next to
   *  that, and would take the audit trail away from the one role that needs
   *  it. Recorded as D25 in docs/DEFERRALS-single-user.md. */
  subject: string | null
}

/** Whether the Activity feed should OFFER an Undo for this row, or disable it.
 *
 *  This is the same gate _undoRevision applies before it does anything else,
 *  hoisted so the page can ask it up front. Keep the two in step: every
 *  condition here must correspond to a refusal down there, or the button
 *  becomes a promise the action breaks. tests/undo.test.ts pins them against
 *  each other on real revision rows rather than on the constants.
 *
 *  - `recordExists` — a HARD delete (an admin reset, an importer clearing up)
 *    leaves a true history entry with no row to act on. Already gated.
 *  - `contact_method` / `redacted` — added after the address review. Contact
 *    removal is SOFT, so recordExists stays true, so the old gate let the
 *    button through on every contact revision; pressing it always failed with
 *    CONTACT_UNDO_ERROR. It cannot succeed by construction: a contact
 *    revision is written with `redact: true`, so old_value/new_value are null
 *    and there is no value left in history to restore. Disabling it is the
 *    honest rendering — see ContactForm's confirm dialog, which had to stop
 *    promising the same restore.
 *  - `takenDown` — Task 6. A removal performed as a takedown cannot be undone
 *    by any surface; without this, the feed would offer Undo on exactly the
 *    revision `_undoRevision`'s takedown guard refuses. */
export function isUndoOffered(
  r: Pick<RevisionSummary, 'recordExists' | 'tableName' | 'redacted' | 'takenDown'>,
): boolean {
  return r.recordExists && r.tableName !== 'contact_method' && !r.redacted && !r.takenDown
}

/** Collapses a newest-first revision list so each non-null group_id renders
 * as ONE row with ONE Undo button, positioned where its first member fell.
 *
 * A grouped write (a date re-parse's five columns, a soft delete's
 * deleted_at/deleted_by pair) is one logical edit and undoes atomically —
 * so rendering it as N rows with N buttons meant clicking any one of them
 * undid the whole group and left the other N-1 hard-erroring with "This has
 * changed since that edit". The representative keeps the first member's own
 * id, which is all the Undo button needs: any member routes through
 * _undoRevisionGroup. Grouped by group_id rather than by adjacency because
 * members of one group share a changed_at exactly (Postgres freezes now()
 * per transaction), so their relative order in the result is not guaranteed.
 *
 * Presentation only — every caller that needs a specific member (the details
 * page's removal banner, say) reads the uncollapsed list. */
export function collapseRevisionGroups(rows: RevisionSummary[]): RevisionSummary[] {
  const out: RevisionSummary[] = []
  const positionOf = new Map<string, number>()
  const membersOf = new Map<string, RevisionSummary[]>()
  for (const r of rows) {
    if (r.groupId === null) {
      out.push(r)
      continue
    }
    const at = positionOf.get(r.groupId)
    if (at === undefined) {
      positionOf.set(r.groupId, out.length)
      membersOf.set(r.groupId, [r])
      out.push(r)
    } else {
      membersOf.get(r.groupId)?.push(r)
    }
  }
  // Summarize only once the whole group is known — the headline field is not
  // necessarily the member that arrived first.
  for (const [groupId, at] of positionOf) {
    const members = membersOf.get(groupId) ?? []
    out[at] = { ...out[at], summary: summarizeGroup(members) }
  }
  return out
}

/** One sentence for one logical edit.
 *
 * Listing every column a grouped write touched spelled out the schema's
 * derivations in snake_case and buried the single line a reader cares about.
 * Nothing is hidden by picking a headline: the undo is atomic over the whole
 * group either way, so a row that says "Date: X → Y" still restores all five
 * date columns when clicked. */
function summarizeGroup(members: RevisionSummary[]): string {
  const deletedAt = members.find((r) => r.field === 'deleted_at')
  if (deletedAt && members.some((r) => r.field === 'deleted_by')) {
    // The actor is NOT repeated here. It used to read "Removed by <actor>",
    // written when this string was the only place a name appeared. The one
    // surface that renders it — the Activity feed — already prints
    // "<when> — <actor>" directly underneath, so the row said who twice and,
    // until `subject` existed, never said to whom. The remover still reaches
    // the reader, through changedByName; what left is the duplicate.
    //
    // (The other caller, listPersonHistory, uses only the revision's id to
    // build the details page's removal banner — it never renders this string,
    // so nothing else loses a name by this.)
    return deletedAt.newValue === null ? 'Restored' : 'Removed'
  }

  const dateText = members.find((r) => r.field === 'date_text')
  if (dateText) return dateText.summary

  return members.map((r) => r.summary).join('; ')
}

// The revision read stays on the tenant-scoped `tx` (RLS enforces the
// tenant boundary); changedBy -> app_user.display_name is an infra join
// (app_user has no RLS/tenant_id) done separately on the plain `db` handle,
// same pattern as tenantMembers() in src/lib/auth/current.ts. Two queries on
// two different connections, run sequentially (never Promise.all a single
// tx) — the second only needs the first's ids. Shared by listRecentRevisions
// and listPersonHistory below so the join logic lives in exactly one place.
/** The drizzle table behind each `revision.table_name`.
 *
 * An explicit map rather than interpolating the stored name into SQL. The names
 * are written by this codebase and should always be one of these, which is
 * exactly why an unchecked interpolation is the wrong thing to leave lying
 * around — and this way the lookup is typed, so a table renamed in the schema
 * breaks the build instead of silently matching nothing. */
const REVISION_TABLES = {
  person, person_name: personName, family_union: familyUnion, child_link: childLink,
  place, event, source, contact_method: contactMethod,
} as const

/** Which of `rows`' targets are known to be GONE — checked and not found.
 *
 * Absence, not presence, because a table this map cannot check is not evidence
 * that its record vanished. Returning "present" and hiding the difference was
 * the first version's mistake: a membership revision, whose table is
 * deliberately absent from REVISION_TABLES, read as deleted and the Activity
 * feed hid the very audit entry it was supposed to show. */
async function loadMissingRecordIds(
  tx: TenantTx, rows: Revision[],
): Promise<Set<string>> {
  const byTable = new Map<keyof typeof REVISION_TABLES, Set<string>>()
  for (const r of rows) {
    if (!(r.tableName in REVISION_TABLES)) continue
    const key = r.tableName as keyof typeof REVISION_TABLES
    const set = byTable.get(key) ?? new Set<string>()
    set.add(r.recordId)
    byTable.set(key, set)
  }

  const missing = new Set<string>()
  for (const [name, ids] of byTable) {
    const table = REVISION_TABLES[name]
    const hits = await tx.select({ id: table.id }).from(table)
      .where(inArray(table.id, [...ids]))
    const found = new Set(hits.map((h) => h.id))
    for (const id of ids) if (!found.has(id)) missing.add(id)
  }
  return missing
}

async function attachChangedByNames(tx: TenantTx, rows: Revision[]): Promise<RevisionSummary[]> {
  const missing = await loadMissingRecordIds(tx, rows)
  // Task 6: which of these rows' persons are under a LIVE takedown right
  // now — one batched call (same shape as loadMissingRecordIds above),
  // scoped to tableName === 'person' rows since that's the only table the
  // undo guard this mirrors ever refuses. liveForMany, not liveFor per row:
  // this is the list page, and a query per row here is the same mistake
  // liveForMany's own doc comment (repos/takedown.ts) already warns against.
  const personIds = [...new Set(
    rows.filter((r) => r.tableName === 'person').map((r) => r.recordId),
  )]
  const takenDownPersonIds = await takedownRepo.liveForMany(tx, personIds)
  // changedBy, plus the values of any USER_ID_FIELDS revision — one lookup
  // serves both the "— Actor" byline and the value rendering in summarize().
  const ids: (string | null)[] = rows.map((r) => r.changedBy)
  for (const r of rows) {
    // A membership revision's recordId IS an app_user id, so it joins the
    // same lookup and gives that row a subject for free.
    if (r.tableName === 'membership') ids.push(r.recordId)
    if (!USER_ID_FIELDS.has(r.field)) continue
    ids.push(asUserId(r.oldValue), asUserId(r.newValue))
  }
  const userIds = [...new Set(ids.filter((id): id is string => id !== null))]
  const users = userIds.length > 0
    ? await db.select({ id: appUser.id, displayName: appUser.displayName })
      .from(appUser).where(inArray(appUser.id, userIds))
    : []
  const nameById = new Map(users.map((u) => [u.id, u.displayName]))

  // The subject of each row. Two tables can name one: `person` (the record
  // IS a person) and `membership` (its recordId is the app_user id — see
  // _removeMember and the takedown cascade, both of which write it that way).
  // Everything else keeps null rather than guessing.
  //
  // On `tx` and batched, for the same reason liveForMany is: this is the list
  // page, and a lookup per row is a query per row.
  const subjectNames = personIds.length > 0
    ? await tx.select({
      personId: personName.personId,
      given: personName.given,
      surname: personName.surname,
    }).from(personName).where(and(
      inArray(personName.personId, personIds),
      eq(personName.isPreferred, true),
    ))
    : []
  const personNameById = new Map(
    subjectNames.map((n) => [
      n.personId,
      [n.given, n.surname].filter(Boolean).join(' ') || 'Unnamed person',
    ]),
  )

  function subjectOf(r: Revision): string | null {
    if (r.tableName === 'person') return personNameById.get(r.recordId) ?? 'Unnamed person'
    if (r.tableName === 'membership') return nameById.get(r.recordId) ?? null
    return null
  }

  return rows.map((r) => ({
    ...r,
    summary: summarize(r, nameById),
    changedByName: r.changedBy ? (nameById.get(r.changedBy) ?? null) : null,
    recordExists: !missing.has(r.recordId),
    takenDown: r.tableName === 'person' && takenDownPersonIds.has(r.recordId),
    subject: subjectOf(r),
  }))
}

export async function listRecentRevisions(tx: TenantTx, limit = 50): Promise<RevisionSummary[]> {
  const rows = await tx.select().from(revision).orderBy(desc(revision.changedAt)).limit(limit)
  return attachChangedByNames(tx, rows)
}

// Task 9 person-details history: per the brief, kept simple — every
// revision whose record_id is the person's own id, one of their name ids,
// or one of their event ids, newest first. Union revisions (a marriage
// event, say) surface on the union's partners' pages instead, not here —
// scoping to these three id sets is what keeps that boundary. record_id
// alone (no table_name filter) is enough: ids are UUIDs generated
// independently per table, so a collision across person / person_name /
// event is not a real possibility.
export async function listPersonHistory(tx: TenantTx, recordIds: string[]): Promise<RevisionSummary[]> {
  if (recordIds.length === 0) return []
  const rows = await tx.select().from(revision)
    .where(inArray(revision.recordId, recordIds))
    .orderBy(desc(revision.changedAt))
  return attachChangedByNames(tx, rows)
}

// ---- grouped undo (Task 5 / audit-dataloss #4) ----
//
// Undoes every revision sharing `rev.groupId` as one atomic unit, applying
// the same guards `_undoRevision` applies to a single field — staleness
// per member (not just the clicked revision), the whitelist check, and the
// family_union cycle check — before writing anything. Two producers assign a
// groupId today (eventRepo.update's five date columns; the deleted_at/
// deleted_by pair written by personRepo.softDelete and eventRepo.softDelete),
// but this is written generically against `revision.group_id` rather than
// hardcoded to either, since that's the actual interface undo.ts owns.
//
// `members` is read by the caller (_undoRevision) rather than here, because
// the lock decision depends on which fields the group actually contains.
async function _undoRevisionGroup(
  ctx: MemberCtx, tx: TenantTx, rev: Revision, members: Revision[],
): Promise<{ undone: true }> {
  // Defensive: every producer of group_id today writes one table/record per
  // group (eventRepo.update's date-field split). Verify rather than assume —
  // a future write path touching group_id incorrectly must not silently mix
  // fields from different records into one "atomic" undo.
  for (const m of members) {
    if (m.tableName !== rev.tableName || m.recordId !== rev.recordId) {
      throw new ActionError('This history entry is part of a group that spans more than one record — cannot undo automatically.')
    }
  }

  const fields = WHITELIST[rev.tableName]
  if (!fields || members.some((m) => !(m.field in fields))) {
    throw new ActionError(WHITELIST_UNDO_ERROR)
  }

  const target = await getTargetRecord(tx, rev.tableName, rev.recordId)
  if (!target) throw new ActionError('Record not found')
  const targetRec = target as Record<string, unknown>

  // STALENESS, checked for every member against the SAME pre-undo snapshot
  // (one read, before any writes) — every column must still hold its own
  // new_value, exactly like the single-field path, just applied group-wide
  // per the Task 3/5 interface note: a later, independent edit to any one of
  // the five columns must refuse the whole group rather than silently
  // clobber it.
  for (const m of members) {
    const jsKey = toCamel(m.field)
    const current = toJsonValue(targetRec[jsKey]) ?? null
    if (JSON.stringify(current) !== JSON.stringify(m.newValue ?? null)) {
      throw new ActionError(
        'This has changed since that edit — undo the newer change first.',
      )
    }
  }

  // Compute every restore value up front (cast(oldValue) per member) before
  // touching the row — same "read everything, then write everything" shape
  // as the staleness pass above.
  const restores = members.map((m) => ({
    m, jsKey: toCamel(m.field), value: fields[m.field](m.oldValue),
  }))

  // CYCLE (audit-dag F4), mirrored from the single-field path. Not reachable
  // today (group_id is never assigned to family_union revisions), but kept
  // so this function stays correct if that ever changes rather than
  // silently reopening the hole applyFieldUpdate creates.
  for (const { m, value } of restores) {
    if (rev.tableName === 'family_union'
      && (m.field === 'partner_a_id' || m.field === 'partner_b_id')
      && value !== null) {
      await assertNoCycleForUnionPartner(tx, m.recordId, value as string)
    }
  }

  // MARRIAGE INVARIANT (see assertUndoPreservesMarriage). Unlike the cycle
  // check above, this one is LIVE on this path, not defensive symmetry:
  // eventRepo.softDelete groups its deleted_at/deleted_by pair, so restoring
  // a cleared wedding — door 2 — arrives here and nowhere else today. Door 1
  // (family_union.type) stays unreachable in a group for now and is covered
  // by the same call. Checked for every member before the first write, so a
  // refusal writes nothing.
  for (const { m, value } of restores) {
    await assertUndoPreservesMarriage(tx, rev.tableName, m.recordId, target, m.field, value)
  }

  for (const { jsKey, value } of restores) {
    await applyFieldUpdate(tx, rev.tableName, rev.recordId, jsKey, value)
  }

  // DEMOTION-RESTORE INVARIANT (task-4 fix round 1), mirrored per group
  // member — fix round 1 review flagged that keeping the cycle check above
  // but dropping this one was an asymmetric defense-in-depth gap: both are
  // equally unreachable today (group_id is never assigned to an
  // is_preferred or family_union revision — eventRepo.update only ever
  // groups the five date columns), but a future path that ever DOES group
  // an is_preferred revision would otherwise silently reopen
  // audit-dataloss Critical 1/2 the same way the single-field path's
  // block (above, in _undoRevision) exists to prevent. `target` is the one
  // pre-undo snapshot read for the whole group; its scope fields
  // (personId / subjectType+subjectId+type) don't change under any of
  // these updates, only is_preferred could, so it's still valid to read
  // them from it here.
  for (const { m, value } of restores) {
    if (m.field === 'is_preferred' && value === true) {
      if (rev.tableName === 'person_name') {
        const { personId, tenantId: rowTenantId } = target as PersonName
        await clearPreferredNames(tx, personId, rowTenantId, ctx.user.id, rev.recordId)
      } else if (rev.tableName === 'event') {
        const { subjectType, subjectId, type, tenantId: rowTenantId } = target as Event
        await clearPreferredEvents(tx, subjectType, subjectId, type, rowTenantId, ctx.user.id, rev.recordId)
      }
    }
  }

  // Append-only revision log, one call covering the whole group. The undo's
  // own revisions get a FRESH group_id (not rev.groupId) — see report for
  // the reasoning: undoing a grouped edit is itself one grouped edit, and a
  // stray attempt to "undo the undo" of a single field later must be
  // refused/grouped for the exact same data-integrity reason the original
  // edit was.
  const undoGroupId = crypto.randomUUID()
  const before: Record<string, unknown> = {}
  const after: Record<string, unknown> = {}
  for (const { m, jsKey, value } of restores) {
    before[jsKey] = m.newValue
    after[jsKey] = toJsonValue(value)
  }
  await recordRevisions(tx, {
    tenantId: ctx.tenantId, tableName: rev.tableName, recordId: rev.recordId,
    before, after, changedBy: ctx.user.id, reason: `undo:${rev.id}`, groupId: undoGroupId,
  })

  return { undone: true }
}

// ---- undoRevisionAction ----

export type UndoRevisionInput = { revisionId: string }

async function _undoRevision(
  ctx: MemberCtx, tx: TenantTx, input: UndoRevisionInput,
): Promise<{ undone: true }> {
  // Curator-only, and enforced HERE rather than on the Activity page.
  //
  // D2 in docs/DEFERRALS-single-user.md recorded from 2026-08-14 that the
  // curator-only boundary lived entirely in activity/page.tsx's notFound().
  // That page gate is not the control: `submitUndo` in
  // t/[slug]/_components/undo-actions.ts is a 'use server' export and so an
  // independently reachable POST, and person/[id]/details hands a MEMBER a
  // live revisionId through the removal banner. A link is not a permission,
  // and neither is a page.
  //
  // Resolved as "undo is administration, not editing" on 2026-08-18 —
  // docs/FOLLOWUPS-held-decisions.md §2 laid out the fork and this is the
  // curator side of it. The competing reading (undo is editing, so relax the
  // page instead) would have closed D8 but required rewording the /members
  // copy that had just shipped and widening the tree-wide audit log to every
  // member. D8 therefore stands: a member still cannot undo their own
  // mistake, which is a known limitation and not an oversight.
  //
  // First statement in the function on purpose: it must refuse before the
  // read below and long before any write, so a refused member cannot move a
  // row even inside a transaction that would later roll back.
  if (ctx.role !== 'CURATOR') {
    throw new ActionError('Only a curator can undo changes in this tree.')
  }

  // Tenant-scoped read: RLS on `revision` (via `tx`) is what actually proves
  // this revision belongs to ctx.tenantId — an unscoped read could return
  // any tenant's row.
  const [rev] = await tx.select().from(revision).where(eq(revision.id, input.revisionId))
  if (!rev) throw new ActionError('Revision not found')

  if (rev.tableName === 'contact_method' || rev.redacted) {
    throw new ActionError(CONTACT_UNDO_ERROR)
  }

  // A removal performed as a takedown cannot be undone by ANY surface, ever.
  //
  // Here rather than in isUndoOffered, which governs the Activity feed only:
  // the button that actually restores a removed person is on the details page,
  // built straight from findRemovalRevision (details/page.tsx:30-35), which
  // never consults it — and this action is an independently reachable POST
  // (D2). Hiding the button is presentation; this is the guarantee.
  //
  // isUndoOffered also could not host it: it is a pure synchronous predicate
  // over three fields, and knowing "this group is a takedown" needs a database
  // read. AGENTS.md asks that the pure-predicate property be preserved.
  //
  // Before the group fan-out (below) so one check covers both this
  // single-field path and _undoRevisionGroup, and both the deleted_at and
  // deleted_by halves of a removal — the takedown row stores the cascade's
  // group_id, so any member of it is recognised by the same lookup.
  //
  // liveForGroup, not "a row exists for this group": a RETRACTED takedown
  // must leave the person's history undoable again, or retraction would
  // freeze the record forever. takedownRepo is the only reader of the
  // takedown table by design (repos/takedown.ts) — this reads through it
  // rather than inlining a second query against that table.
  if (rev.groupId !== null && rev.tableName === 'person') {
    const live = await takedownRepo.liveForGroup(tx, rev.groupId)
    if (live) throw new ActionError(TAKEDOWN_UNDO_ERROR)
  }

  // GROUPED UNDO (Task 5 / audit-dataloss #4). A date re-parse writes five
  // revisions (date_qualifier/date_precision/date_start/date_end/date_text)
  // tagged with a shared group_id (eventRepo.update) because the "all five
  // move together" comment above is a real invariant, not just a save-time
  // convenience — undoing date_text alone would leave the structured fields
  // contradicting it. A soft delete groups its deleted_at/deleted_by pair
  // for the same reason. Any revision in the group routes the whole undo
  // through _undoRevisionGroup, which undoes every member atomically.
  //
  // The members are read HERE, before the lock, and passed down. That
  // ordering is deliberate and safe: `revision` is append-only (the DB
  // rejects UPDATE even for admin), so this read is not half of any
  // check-then-write and nothing about it can go stale. It has to come first
  // because the lock decision below depends on which fields the undo will
  // actually apply, not on which row the user happened to click.
  // Tenant-scoped either way (RLS via `tx`, same as the `rev` read above).
  const members = rev.groupId !== null
    ? await tx.select().from(revision).where(eq(revision.groupId, rev.groupId))
    : [rev]

  // Task 7: an undo that touches the graph (a family_union/child_link
  // column, or restoring a soft-deleted person — the queries/graph-guard.ts
  // header explains why a removed person can reappear as a cycle) is a
  // check-then-write against that same graph, so it needs the same
  // per-tenant serialization as family.ts's builders. Evaluated over every
  // member, not just the clicked revision: _undoRevisionGroup applies all of
  // them, so clicking the deleted_by half of a removal must take the same
  // lock as clicking the deleted_at half. Taken before any read of the
  // target row — the staleness read, the cycle check and the group's
  // per-member staleness pass all come after this.
  // `event` is here for the same reason as family_union: restoring a
  // soft-deleted MARRIAGE event is judged against the union's type (door 2
  // below), so it is a check-then-write on the same invariant and races a
  // concurrent _updateUnion exactly as _setUnionEvent does. Scoped to
  // deleted_at because that is the only event field whose undo consults the
  // union at all — a date or place undo cannot break the rule.
  const targetsGraph = rev.tableName === 'family_union'
    || rev.tableName === 'child_link'
    || (rev.tableName === 'event' && members.some((m) => m.field === 'deleted_at'))
    || (rev.tableName === 'person' && members.some((m) => m.field === 'deleted_at'))
  if (targetsGraph) {
    await lockTenantGraph(tx, ctx.tenantId)
  }

  if (rev.groupId !== null) {
    return _undoRevisionGroup(ctx, tx, rev, members)
  }

  const fields = WHITELIST[rev.tableName]
  if (!fields || !(rev.field in fields)) {
    throw new ActionError(WHITELIST_UNDO_ERROR)
  }

  const target = await getTargetRecord(tx, rev.tableName, rev.recordId)
  if (!target) throw new ActionError('Record not found')

  const cast = fields[rev.field]
  const value = cast(rev.oldValue)
  const jsKey = toCamel(rev.field)

  // STALENESS (audit-dag F5). Undo restores old_value, so it is only correct
  // while the column still holds new_value. Without this, undoing an old
  // revision silently clobbers every later edit to that field. `target` is
  // documented as the sanctioned `as Record<string, unknown>` escape here —
  // getTargetRecord's return type is a real-row union with no index
  // signature, and jsKey is a dynamically-derived camelCase column name.
  const currentRaw = (target as Record<string, unknown>)[jsKey]
  const current = toJsonValue(currentRaw) ?? null
  if (JSON.stringify(current) !== JSON.stringify(rev.newValue ?? null)) {
    throw new ActionError(
      'This has changed since that edit — undo the newer change first.',
    )
  }

  // CYCLE (audit-dag F4). applyFieldUpdate is a raw table write that bypasses
  // the family actions, so partner-slot restores must be re-checked here or
  // every guard in family.ts is reachable around via undo.
  if (rev.tableName === 'family_union'
    && (rev.field === 'partner_a_id' || rev.field === 'partner_b_id')
    && value !== null) {
    await assertNoCycleForUnionPartner(tx, rev.recordId, value as string)
  }

  // MARRIAGE INVARIANT — see assertUndoPreservesMarriage above. Sits with the
  // cycle check, after staleness and before the write, because it is the same
  // kind of thing: a family.ts rule that the raw column write below would
  // otherwise route around, checked under the file's "check everything, then
  // write everything" convention so a refusal leaves the row untouched.
  //
  // Door 1 is reachable here (a type change is a lone, ungrouped revision).
  // Door 2 is not, today: every producer of an event deleted_at revision
  // groups it with deleted_by, so an event restore lands in
  // _undoRevisionGroup instead. Guarded on both paths anyway, on the same
  // reasoning the cycle and demotion-restore checks are mirrored — the
  // whitelist admits event.deleted_at as a single field, and eventRepo.update
  // would emit an ungrouped one for any future caller that put deletedAt in a
  // patch.
  await assertUndoPreservesMarriage(tx, rev.tableName, rev.recordId, target, rev.field, value)

  await applyFieldUpdate(tx, rev.tableName, rev.recordId, jsKey, value)

  // DEMOTION-RESTORE INVARIANT (task-4 fix round 1). Undoing a
  // person_name/event is_preferred demotion (a revision whose old_value is
  // true) restores this record's is_preferred to true via the raw column
  // write above — applyFieldUpdate bypasses nameRepo.add/setPreferred and
  // eventRepo.create, so it never re-runs the sibling-demotion those paths
  // depend on to hold "at most one preferred" per scope. Without this, undo
  // can leave two rows preferred at once — silently breaking the exact
  // invariant clearPreferredNames/clearPreferredEvents exist to protect.
  // Restoring to false is not a promotion — no invariant to protect there,
  // so that path is deliberately left alone. `target` is the pre-undo
  // snapshot read above; its scope fields (personId / subjectType+subjectId+
  // type) don't change under this update, only is_preferred does, so it's
  // still valid to read them from it here.
  if (rev.field === 'is_preferred' && value === true) {
    if (rev.tableName === 'person_name') {
      const { personId, tenantId: rowTenantId } = target as PersonName
      await clearPreferredNames(tx, personId, rowTenantId, ctx.user.id, rev.recordId)
    } else if (rev.tableName === 'event') {
      const { subjectType, subjectId, type, tenantId: rowTenantId } = target as Event
      await clearPreferredEvents(tx, subjectType, subjectId, type, rowTenantId, ctx.user.id, rev.recordId)
    }
  }

  // Append-only revision log (DB rejects UPDATE on `revision` even for the
  // admin role) — an undo is recorded as a brand-new revision, never a
  // mutation of the one it undoes. That's also what makes undoing an undo
  // just work: the new row's old_value is the pre-undo value, so undoing it
  // again re-applies the original change.
  await recordRevisions(tx, {
    tenantId: ctx.tenantId, tableName: rev.tableName, recordId: rev.recordId,
    before: { [jsKey]: rev.newValue },
    after: { [jsKey]: toJsonValue(value) },
    changedBy: ctx.user.id,
    reason: `undo:${input.revisionId}`,
  })

  return { undone: true }
}

export async function undoRevisionAction(
  slug: string, input: UndoRevisionInput,
): Promise<ActionResult<{ undone: true }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _undoRevision(ctx, tx, input)))
}

// Test-only re-export: the pure internal, driven directly with a hand-built
// ctx inside withTenant() — same pattern as tests/actions-person.test.ts.
// WHITELIST and FIELD_LABELS ride along so a test can assert the second
// covers the first; both stay module-private in intent (nothing in src
// imports them).
export { _undoRevision, WHITELIST, FIELD_LABELS }
