import { and, eq } from 'drizzle-orm'
import { place } from '../schema'
import type { TenantTx } from '../tenant'
import { actorId, type CreatedBy } from './actor'

export type Place = typeof place.$inferSelect
export type PlaceCreate = Pick<typeof place.$inferInsert,
  'tenantId' | 'rawText' | 'normalizedName' | 'country'> & CreatedBy

export const placeRepo = {
  async create(tx: TenantTx, input: PlaceCreate): Promise<Place> {
    const [row] = await tx.insert(place)
      .values({ ...input, createdBy: actorId(input.createdBy) }).returning()
    return row
  },

  // Places are shared by exact rawText match within a tenant (event actions'
  // placeText field finds-or-creates) so the same typed-in place string
  // reused across events points at one place row instead of duplicating it.
  async findOrCreate(tx: TenantTx, input: PlaceCreate): Promise<Place> {
    const [existing] = await tx.select().from(place).where(
      and(eq(place.tenantId, input.tenantId), eq(place.rawText, input.rawText)),
    )
    if (existing) return existing
    return this.create(tx, input)
  },
}
