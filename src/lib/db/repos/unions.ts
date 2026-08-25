import { eq } from 'drizzle-orm'
import { familyUnion, childLink } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor, type CreatedBy } from './actor'

export type FamilyUnion = typeof familyUnion.$inferSelect
export type FamilyUnionCreate = Pick<typeof familyUnion.$inferInsert,
  'tenantId' | 'partnerAId' | 'partnerBId' | 'type'> & CreatedBy
export type FamilyUnionPatch = Partial<Pick<FamilyUnion, 'partnerAId' | 'partnerBId' | 'type' | 'isCurrent'>>

export type ChildLink = typeof childLink.$inferSelect
export type ChildLinkCreate = Pick<typeof childLink.$inferInsert,
  'tenantId' | 'unionId' | 'personId' | 'relationshipToParentA' | 'relationshipToParentB'> & CreatedBy
export type ChildLinkPatch = Partial<Pick<ChildLink, 'relationshipToParentA' | 'relationshipToParentB'>>

export const unionRepo = {
  async create(tx: TenantTx, input: FamilyUnionCreate): Promise<FamilyUnion> {
    const [row] = await tx.insert(familyUnion)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  // No deletedAt filter, deliberately, and load-bearing: undo.ts's event-restore
  // guard reads the union to judge its TYPE, and a filter here would turn a
  // soft-deleted union into "not found" and refuse the wrong way. Callers that
  // need a live union check `deletedAt` themselves (see _updateUnion) — same
  // arrangement, and same reason, as personRepo.get / requireLivePerson.
  async get(tx: TenantTx, id: string): Promise<FamilyUnion | undefined> {
    const [row] = await tx.select().from(familyUnion).where(eq(familyUnion.id, id))
    return row
  },

  async update(tx: TenantTx, id: string, patch: FamilyUnionPatch, actor: Actor): Promise<FamilyUnion> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`family_union ${id} not found in tenant scope`)
    const [after] = await tx.update(familyUnion)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(familyUnion.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'family_union', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, ...attribution(actor),
    })
    return after
  },

  async addChild(tx: TenantTx, input: ChildLinkCreate): Promise<ChildLink> {
    const [row] = await tx.insert(childLink)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  async getChild(tx: TenantTx, id: string): Promise<ChildLink | undefined> {
    const [row] = await tx.select().from(childLink).where(eq(childLink.id, id))
    return row
  },

  // Undo (Task 6) is the first caller that edits relationship fields after
  // creation — addChild only ever sets them at insert time. Same
  // read-before-write + recordRevisions shape as familyUnion.update above.
  async updateChild(tx: TenantTx, id: string, patch: ChildLinkPatch, actor: Actor): Promise<ChildLink> {
    const before = await this.getChild(tx, id)
    if (!before) throw new Error(`child_link ${id} not found in tenant scope`)
    const [after] = await tx.update(childLink)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(childLink.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'child_link', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, ...attribution(actor),
    })
    return after
  },
}
