import { and, eq, isNull } from 'drizzle-orm'
import { story } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import { actorId, attribution, type Actor, type CreatedBy } from './actor'
import { personIsLive } from './contacts'

export type Story = typeof story.$inferSelect
export type StoryPrompt = Story['prompt']
export type StoryCreate = Pick<typeof story.$inferInsert,
  'tenantId' | 'subjectType' | 'subjectId' | 'prompt' | 'title' | 'bodyText'
  | 'aboutYear' | 'isUncertain' | 'authorUserId' | 'audioR2Key' | 'transcript'> & CreatedBy
export type StoryPatch = Partial<Pick<Story, 'title' | 'bodyText' | 'aboutYear' | 'isUncertain'>>

export const storyRepo = {
  // No deletedAt filter, deliberately — undo's getTargetRecord needs to reach a
  // soft-deleted row to restore it. Same rule as personRepo.get; callers that
  // need a live row filter above this (see listForPerson).
  async get(tx: TenantTx, id: string): Promise<Story | undefined> {
    const [row] = await tx.select().from(story).where(eq(story.id, id))
    return row
  },

  async listForPerson(tx: TenantTx, personId: string): Promise<Story[]> {
    // Person liveness, not just story liveness. Stories about a taken-down
    // person are one of the four paths §3.6 found still rendering their name
    // and their memories to any member with the details URL.
    //
    // This is a LIVENESS gate rather than a takedown-specific one (unlike the
    // other three §3.6 paths), and it is a real behaviour change for
    // ORDINARY soft delete too, not just for takedown — correcting an
    // earlier claim here that it wasn't. getPersonBundleForDetails skips the
    // deletedAt gate by design, so the details page's Stories/Personality tab
    // renders for an ordinarily-removed person exactly as it does for a live
    // one (TabBar renders all four tabs unconditionally; the memories fetch
    // in details/page.tsx runs whenever the bundle is non-null, which it is
    // for a soft-deleted person). Before this change, that tab actually
    // rendered their memories. This follows the identical precedent set for
    // contacts in 6c14fb4 ("a removed person's contacts are no longer
    // readable"), for the same undo-safety reasoning: hiding at the read
    // path rather than suppressing rows at delete time keeps restore
    // lossless, with no bookkeeping of which rows a removal touched.
    if (!(await personIsLive(tx, personId))) return []
    return tx.select().from(story)
      .where(and(
        eq(story.subjectType, 'PERSON'),
        eq(story.subjectId, personId),
        isNull(story.deletedAt),
      ))
      .orderBy(story.createdAt)
  },

  // No revision recorded here, matching personRepo.create / eventRepo.create /
  // nameRepo.add / contactRepo.add: recordRevisions diffs a before/after pair,
  // and a fresh insert has no "before" state to diff against.
  async create(tx: TenantTx, input: StoryCreate): Promise<Story> {
    const [row] = await tx.insert(story)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  async update(tx: TenantTx, id: string, patch: StoryPatch, actor: Actor): Promise<Story> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`story ${id} not found in tenant scope`)
    const [after] = await tx.update(story)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(story.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'story', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, ...attribution(actor),
    })
    return after
  },

  async softDelete(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`story ${id} not found in tenant scope`)
    const deletedAt = new Date()
    await tx.update(story).set({ deletedAt, deletedBy: actorId(actor) }).where(eq(story.id, id))
    // deleted_at and deleted_by are written together and must move together on
    // undo — same reasoning as personRepo.softDelete / eventRepo.softDelete.
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'story', recordId: id,
      before: {
        deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
        deletedBy: before.deletedBy ?? null,
      },
      after: { deletedAt: deletedAt.toISOString(), deletedBy: actorId(actor) },
      ...attribution(actor), groupId: crypto.randomUUID(),
    })
  },
}
