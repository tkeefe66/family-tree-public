import { eq, isNull } from 'drizzle-orm'
import { person } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor, type CreatedBy } from './actor'

export type Person = typeof person.$inferSelect
export type PersonCreate = Pick<typeof person.$inferInsert,
  'tenantId' | 'sexAtBirth' | 'notes' | 'privacyOverride'> & CreatedBy
export type PersonPatch = Partial<Pick<Person,
  'sexAtBirth' | 'notes' | 'privacyOverride' | 'mergedIntoId' | 'maritalStatusOverride'>>

export const personRepo = {
  async create(tx: TenantTx, input: PersonCreate): Promise<Person> {
    const [row] = await tx.insert(person)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  async get(tx: TenantTx, id: string): Promise<Person | undefined> {
    const [row] = await tx.select().from(person).where(eq(person.id, id))
    return row
  },

  async update(tx: TenantTx, id: string, patch: PersonPatch, actor: Actor): Promise<Person> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const [after] = await tx.update(person)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(person.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, ...attribution(actor),
    })
    return after
  },

  // `groupId` is optional and defaults to a fresh one. A caller supplies it
  // only when this removal is one step of a larger atomic operation whose
  // other steps must be recognisable as the same act: the takedown cascade
  // passes the group it also stores on takedown.group_id, which is what lets
  // retraction find exactly these revisions and what lets _undoRevision refuse
  // an undo of this removal. Ordinary removals pass nothing and are unchanged.
  async softDelete(tx: TenantTx, id: string, actor: Actor, groupId?: string): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const deletedAt = new Date()
    await tx.update(person).set({ deletedAt, deletedBy: actorId(actor) }).where(eq(person.id, id))
    // deleted_at and deleted_by are written together and must move together
    // on undo — the same "fields that must move together" problem
    // revision.group_id was built for (see schema.ts). Without the group,
    // undoing the removal restored deleted_at and left a live person carrying
    // a stale deleted_by, the Activity feed grew a second row showing a raw
    // user UUID with its own Undo button, and undo's graph lock (which keys
    // on deleted_at) was skipped for the other half.
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: {
        deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
        deletedBy: before.deletedBy ?? null,
      },
      after: { deletedAt: deletedAt.toISOString(), deletedBy: actorId(actor) },
      ...attribution(actor), groupId: groupId ?? crypto.randomUUID(),
    })
  },

  /** Put deleted_at/deleted_by back to a specific prior pair.
   *
   *  Distinct from "restore" because the target is not always null: a takedown
   *  of an already-removed person overwrote a real removal, and retracting it
   *  must restore THAT removal rather than making the person live. The caller
   *  supplies the pair, read from the cascade's own revision `before` values.
   *
   *  The two columns move together in one group, exactly as softDelete's do
   *  and for the reason its comment gives. */
  async restoreRemoval(
    tx: TenantTx, id: string, actor: Actor,
    to: { deletedAt: string | null; deletedBy: string | null },
  ): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const deletedAt = to.deletedAt === null ? null : new Date(to.deletedAt)
    await tx.update(person).set({ deletedAt, deletedBy: to.deletedBy }).where(eq(person.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: {
        deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
        deletedBy: before.deletedBy ?? null,
      },
      after: { deletedAt: to.deletedAt, deletedBy: to.deletedBy },
      ...attribution(actor), groupId: crypto.randomUUID(),
    })
  },

  async list(tx: TenantTx): Promise<Person[]> {
    return tx.select().from(person).where(isNull(person.deletedAt))
  },

  /** Does this tenant hold anybody at all? RLS on `tx` is what scopes it.
   *
   *  A `limit(1)` existence check rather than `(await list(tx)).length > 0`:
   *  the only caller (the standalone-creation guard in actions/person.ts)
   *  runs on every create and needs one bit, not every person in the tree
   *  decrypted-nothing-but-still-transferred. LIVE only, matching list() —
   *  a tree whose people have all been removed has nobody to attach a new
   *  person to, so it is empty for the guard's purposes. */
  async hasAnyLive(tx: TenantTx): Promise<boolean> {
    const [row] = await tx.select({ id: person.id }).from(person)
      .where(isNull(person.deletedAt)).limit(1)
    return row !== undefined
  },
}
