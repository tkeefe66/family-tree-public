import { eq, and, lt, inArray } from 'drizzle-orm'
import { recording } from '../schema'
import type { TenantTx } from '../tenant'
import { actorId } from './actor'
import type { CreatedBy } from './actor'

export type Recording = typeof recording.$inferSelect
export type RecordingCreate = Pick<typeof recording.$inferInsert,
  'tenantId' | 'personId' | 'sourceId' | 'audioR2Key' | 'durationSeconds'> & CreatedBy

export const recordingRepo = {
  async create(tx: TenantTx, input: RecordingCreate): Promise<Recording> {
    const [row] = await tx.insert(recording).values({
      tenantId: input.tenantId,
      personId: input.personId,
      sourceId: input.sourceId,
      audioR2Key: input.audioR2Key,
      durationSeconds: input.durationSeconds,
      createdBy: actorId(input.createdBy),
    }).returning()
    return row
  },

  async get(tx: TenantTx, id: string): Promise<Recording | undefined> {
    const [row] = await tx.select().from(recording).where(eq(recording.id, id))
    return row
  },

  // errorMessage is cleared as part of the transition, not left behind: this
  // is the first write a retry makes, and a recording that is transcribing
  // again must not still be carrying the message from the run that failed —
  // anything reading errorMessage before the pipeline finishes would show
  // stale error text over a run that is currently working.
  async markTranscribing(tx: TenantTx, id: string): Promise<void> {
    await tx.update(recording)
      .set({ status: 'TRANSCRIBING', errorMessage: null, updatedAt: new Date() })
      .where(eq(recording.id, id))
  },

  async markExtracting(tx: TenantTx, id: string, transcript: string, durationSeconds: number | null): Promise<void> {
    await tx.update(recording)
      .set({ status: 'EXTRACTING', transcript, durationSeconds, updatedAt: new Date() })
      .where(eq(recording.id, id))
  },

  async markReadyForReview(tx: TenantTx, id: string): Promise<void> {
    await tx.update(recording).set({ status: 'READY_FOR_REVIEW', updatedAt: new Date() }).where(eq(recording.id, id))
  },

  async markFailed(tx: TenantTx, id: string, errorMessage: string): Promise<void> {
    await tx.update(recording)
      .set({ status: 'FAILED', errorMessage, updatedAt: new Date() })
      .where(eq(recording.id, id))
  },

  async listStuckSince(tx: TenantTx, cutoff: Date): Promise<Recording[]> {
    return tx.select().from(recording).where(and(
      inArray(recording.status, ['TRANSCRIBING', 'EXTRACTING']),
      lt(recording.updatedAt, cutoff),
    ))
  },
}
