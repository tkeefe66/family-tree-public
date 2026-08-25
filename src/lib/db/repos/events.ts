import { and, eq, isNull } from 'drizzle-orm'
import { event } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor, type CreatedBy } from './actor'

export type Event = typeof event.$inferSelect
export type EventCreate = Pick<typeof event.$inferInsert,
  'tenantId' | 'subjectType' | 'subjectId' | 'type' | 'dateQualifier' | 'datePrecision' |
  'dateStart' | 'dateEnd' | 'dateText' | 'placeId' | 'fromPlaceId' | 'description' | 'isPreferred' |
  'isUncertain' | 'sourceId'> & CreatedBy
// `isPreferred` is deliberately NOT settable here (audit-dataloss C1/C2).
// update() below is a raw `.set`, so it would bypass clearPreferredEvents and
// silently leave two rows preferred in one scope — and unlike the undo path,
// which re-runs the demotion explicitly, nothing would fail. Promotion goes
// through eventRepo.create or, for a restore, undo.ts's demotion-restore
// block. Leaving it out makes a future caller a compile error rather than a
// silent invariant break.
export type EventPatch = Partial<Pick<Event,
  'dateQualifier' | 'datePrecision' | 'dateStart' | 'dateEnd' | 'dateText' |
  'placeId' | 'fromPlaceId' | 'description' | 'sourceId' | 'isUncertain'>>

// The five columns a date re-parse always replaces together (see
// dateFieldsFor in lib/domain/date-display.ts). update() below uses this set to
// split a patch's revisions into a grouped batch (these keys, tagged with
// the caller's groupId) and an ungrouped batch (everything else) — so an
// update that touches a date AND something unrelated (e.g. description) in
// the same call never tags the unrelated field with the date group.
const DATE_FIELD_KEYS = new Set<keyof EventPatch>([
  'dateQualifier', 'datePrecision', 'dateStart', 'dateEnd', 'dateText',
])

function pick<T extends object>(obj: T, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = {}
  for (const k of keys) out[k] = obj[k]
  return out
}

// Demotes every currently-preferred event for a (subjectType, subjectId,
// type) scope (except `exceptId`) and records one revision per demoted row —
// see clearPreferredNames in names.ts for why a bare UPDATE here would be a
// silent, un-undoable loss (audit-dataloss Critical 1/2). Scope matches the
// per-type semantics above: a person's preferred BIRTH and preferred DEATH
// are independent, so this never touches events of a different type.
// Exported for undo.ts: restoring an event.is_preferred revision to `true`
// is itself a promotion (a raw column write via applyFieldUpdate, bypassing
// create() above) and must re-run this same sibling-demotion or the "at most
// one preferred per scope" invariant silently breaks.
export async function clearPreferredEvents(
  tx: TenantTx, subjectType: Event['subjectType'], subjectId: string, type: Event['type'],
  tenantId: string, actor: Actor, exceptId?: string,
): Promise<void> {
  const demoted = await tx.select().from(event).where(
    and(
      eq(event.subjectType, subjectType),
      eq(event.subjectId, subjectId),
      eq(event.type, type),
      eq(event.isPreferred, true),
    ),
  )
  for (const row of demoted) {
    if (row.id === exceptId) continue
    await tx.update(event).set({ isPreferred: false }).where(eq(event.id, row.id))
    await recordRevisions(tx, {
      tenantId, tableName: 'event', recordId: row.id,
      before: { isPreferred: true }, after: { isPreferred: false }, ...attribution(actor),
    })
  }
}

export const eventRepo = {
  // Assertion-preference pattern (see nameRepo.add): a subject may have many
  // events of the same type (conflicting birth-date assertions, say), but at
  // most one is preferred per (subjectType, subjectId, type). Inserting a new
  // preferred event first clears is_preferred on that subject's other events
  // of the SAME type, in the same transaction — unlike names, the scope is
  // per-type, not per-subject, since a person's preferred BIRTH and preferred
  // DEATH are independent.
  async create(tx: TenantTx, input: EventCreate): Promise<Event> {
    if (input.isPreferred) {
      await clearPreferredEvents(
        tx, input.subjectType, input.subjectId, input.type, input.tenantId, input.createdBy,
      )
    }
    const [row] = await tx.insert(event)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  async get(tx: TenantTx, id: string): Promise<Event | undefined> {
    const [row] = await tx.select().from(event).where(eq(event.id, id))
    return row
  },

  // `groupId`, when given, tags only the date-field revisions in `patch`
  // (see DATE_FIELD_KEYS) — a caller that also changed e.g. description in
  // the same call still gets that as an independently-undoable revision.
  // Callers only ever pass groupId when `patch` actually touches a date
  // field (see _updateEvent); it's silently ignored otherwise.
  async update(tx: TenantTx, id: string, patch: EventPatch, actor: Actor, groupId?: string): Promise<Event> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`event ${id} not found in tenant scope`)
    const [after] = await tx.update(event)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(event.id, id)).returning()

    const patchKeys = Object.keys(patch) as (keyof EventPatch)[]
    const dateKeys = patchKeys.filter((k) => DATE_FIELD_KEYS.has(k))
    const restKeys = patchKeys.filter((k) => !DATE_FIELD_KEYS.has(k))
    const beforeRec = before as Record<string, unknown>
    const patchRec = patch as Record<string, unknown>

    if (dateKeys.length > 0) {
      await recordRevisions(tx, {
        tenantId: before.tenantId, tableName: 'event', recordId: id,
        before: pick(beforeRec, dateKeys), after: pick(patchRec, dateKeys),
        ...attribution(actor), groupId,
      })
    }
    if (restKeys.length > 0) {
      await recordRevisions(tx, {
        tenantId: before.tenantId, tableName: 'event', recordId: id,
        before: pick(beforeRec, restKeys), after: pick(patchRec, restKeys), ...attribution(actor),
      })
    }
    return after
  },

  async softDelete(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`event ${id} not found in tenant scope`)
    const deletedAt = new Date()
    await tx.update(event).set({ deletedAt, deletedBy: actorId(actor) }).where(eq(event.id, id))
    // Grouped for the same reason as personRepo.softDelete — see the comment
    // there.
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'event', recordId: id,
      before: {
        deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
        deletedBy: before.deletedBy ?? null,
      },
      after: { deletedAt: deletedAt.toISOString(), deletedBy: actorId(actor) },
      ...attribution(actor), groupId: crypto.randomUUID(),
    })
  },

  async list(tx: TenantTx): Promise<Event[]> {
    return tx.select().from(event).where(isNull(event.deletedAt))
  },
}
