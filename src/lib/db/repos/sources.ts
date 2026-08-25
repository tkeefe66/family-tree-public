import { source } from '../schema'
import type { TenantTx } from '../tenant'
import { actorId, type CreatedBy } from './actor'

export type Source = typeof source.$inferSelect
export type SourceCreate = Pick<typeof source.$inferInsert,
  'tenantId' | 'type' | 'title' | 'citation' | 'url' | 'confidence'> & CreatedBy

export const sourceRepo = {
  async create(tx: TenantTx, input: SourceCreate): Promise<Source> {
    const [row] = await tx.insert(source)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },
}
