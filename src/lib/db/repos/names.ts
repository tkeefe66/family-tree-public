import { and, eq } from 'drizzle-orm'
import { personName } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor, type CreatedBy } from './actor'

export type PersonName = typeof personName.$inferSelect
export type PersonNameCreate = Pick<typeof personName.$inferInsert,
  'tenantId' | 'personId' | 'type' | 'given' | 'middle' | 'surname' | 'suffix' | 'isPreferred' | 'sourceId'> & CreatedBy

/** The five fields a correction may touch. `isPreferred` is excluded on
 *  purpose — see update()'s note — as are personId and tenantId, which would
 *  move a name to another person or another tree rather than correct it. */
export type PersonNamePatch = Partial<Pick<typeof personName.$inferInsert,
  'type' | 'given' | 'middle' | 'surname' | 'suffix'>>

// Demotes every currently-preferred name for a person (except `exceptId`,
// used by setPreferred to skip the row about to be promoted) and records one
// revision per demoted row. Demotion is a real, undoable change — recording
// it is what keeps the "which assertion was preferred" history from vanishing
// (audit-dataloss Critical 1/2): a bare UPDATE here would silently erase it.
// Exported for undo.ts: restoring a person_name.is_preferred revision to
// `true` is itself a promotion (it's a raw column write via applyFieldUpdate,
// which bypasses add()/setPreferred() above) and must re-run this same
// sibling-demotion or the "at most one preferred" invariant silently breaks.
export async function clearPreferredNames(
  tx: TenantTx, personId: string, tenantId: string, actor: Actor, exceptId?: string,
): Promise<void> {
  const demoted = await tx.select().from(personName).where(
    and(eq(personName.personId, personId), eq(personName.isPreferred, true)),
  )
  for (const row of demoted) {
    if (row.id === exceptId) continue
    await tx.update(personName).set({ isPreferred: false }).where(eq(personName.id, row.id))
    await recordRevisions(tx, {
      tenantId, tableName: 'person_name', recordId: row.id,
      before: { isPreferred: true }, after: { isPreferred: false }, ...attribution(actor),
    })
  }
}

export const nameRepo = {
  async get(tx: TenantTx, id: string): Promise<PersonName | undefined> {
    const [row] = await tx.select().from(personName).where(eq(personName.id, id))
    return row
  },

  // Assertion-preference pattern (reused by later phase-1 assertion work): a
  // person may have many names, but at most one is preferred. Inserting a new
  // preferred name first clears is_preferred on that person's other names, in
  // the same transaction, so the invariant holds without a DB-level constraint.
  async add(tx: TenantTx, input: PersonNameCreate): Promise<PersonName> {
    if (input.isPreferred) {
      await clearPreferredNames(tx, input.personId, input.tenantId, input.createdBy)
    }
    const [row] = await tx.insert(personName)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  /** Corrects an existing name in place.
   *
   *  Deliberately does NOT touch is_preferred — promotion is setPreferred's
   *  job, and it carries the sibling-demotion the "at most one preferred"
   *  invariant depends on. Letting a field patch flip it would bypass that.
   *
   *  Only the keys present in `patch` are written, so a caller correcting a
   *  given name cannot blank a surname it never mentioned. recordRevisions
   *  compares before/after and writes nothing for a field that did not move,
   *  which is what keeps "saved without changing anything" out of the Activity
   *  feed. undo.ts's WHITELIST has covered these five columns on person_name
   *  since it was written; this is the edit path they were waiting for. */
  async update(tx: TenantTx, id: string, patch: PersonNamePatch, actor: Actor): Promise<PersonName> {
    const [before] = await tx.select().from(personName).where(eq(personName.id, id))
    if (!before) throw new Error(`person_name ${id} not found in tenant scope`)

    const [after] = await tx.update(personName).set({ ...patch, updatedAt: new Date() })
      .where(eq(personName.id, id)).returning()

    // `after: patch`, not the returned row — recordRevisions iterates the keys
    // of `after`, so passing the whole row would compare every column and the
    // patch is exactly the set the caller asked to change. Same idiom as
    // personRepo.update.
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person_name', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, ...attribution(actor),
    })
    return after
  },

  // Promotes an existing name to preferred: clears is_preferred on the
  // person's other names (same invariant as add(), applied on update rather
  // than insert), then flips the target — recorded as a revision since this
  // is an edit to an existing row, not a create.
  async setPreferred(tx: TenantTx, nameId: string, actor: Actor): Promise<PersonName> {
    const [before] = await tx.select().from(personName).where(eq(personName.id, nameId))
    if (!before) throw new Error(`person_name ${nameId} not found in tenant scope`)
    await clearPreferredNames(tx, before.personId, before.tenantId, actor, nameId)
    const [after] = await tx.update(personName).set({ isPreferred: true })
      .where(eq(personName.id, nameId)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person_name', recordId: nameId,
      before: { isPreferred: before.isPreferred }, after: { isPreferred: true }, ...attribution(actor),
    })
    return after
  },
}
