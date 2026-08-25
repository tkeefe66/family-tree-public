import { eq } from 'drizzle-orm'
import { ingestSuggestion } from '../schema'
import type { TenantTx } from '../tenant'
import type { Actor } from './actor'
import { attribution } from './actor'
import { encryptContactValue, decryptContactValue } from '@/lib/crypto/contact-crypto'

export type IngestSuggestion = typeof ingestSuggestion.$inferSelect

export type StoryProposal = {
  targetKind: 'STORY'; prompt: string; title: string | null; bodyText: string
  aboutYear: number | null; isUncertain: boolean
}
export type ContactProposal = {
  targetKind: 'CONTACT'; type: string; rawValue: string; visibility: string
}
export type SuggestionProposal = (StoryProposal | ContactProposal) & { confidence: 'HIGH' | 'MEDIUM' | 'LOW' }

// A CONTACT proposal's rawValue must never sit in proposed_payload as
// plaintext — contact_method.value_encrypted is never plaintext, and a
// pre-approval suggestion holding the same kind of value is bound by the
// same invariant. Everything else in a payload is already non-sensitive
// free text (a story snippet, a contact type/visibility choice).
function sealPayload(p: SuggestionProposal): Record<string, unknown> {
  if (p.targetKind === 'CONTACT') {
    return { targetKind: 'CONTACT', type: p.type, visibility: p.visibility, encryptedValue: encryptContactValue(p.rawValue).toString('base64') }
  }
  return { targetKind: 'STORY', prompt: p.prompt, title: p.title, bodyText: p.bodyText, aboutYear: p.aboutYear, isUncertain: p.isUncertain }
}

// resolved_payload is bound by the same invariant proposed_payload is: a
// contact value is never persisted anywhere unencrypted, including a
// suggested one. The reviewer's edited payload arrives from the review
// screen with a DECRYPTED rawValue (it was rendered from decryptedPayload in
// the first place), so it has to be re-sealed on the way back in — otherwise
// accepting an EDITED contact suggestion writes the plaintext number into
// jsonb, which is exactly what the encryption on createMany exists to stop.
function sealResolvedContactPayload(
  payload: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!payload) return null
  const { rawValue, ...rest } = payload
  // `targetKind: 'CONTACT'` below always overrides whatever `rest.targetKind`
  // holds — this function is only ever called once resolve() has already
  // confirmed the STORED row is CONTACT, so the client's own targetKind is
  // discarded here too, not just used to decide whether to encrypt. Trusting
  // it would let a sealed CONTACT row end up self-labelled STORY, which
  // would misroute it through decryptedPayload's targetKind branch later.
  if (rawValue === undefined || rawValue === null) return { ...rest, targetKind: 'CONTACT' }
  return { ...rest, targetKind: 'CONTACT', encryptedValue: encryptContactValue(String(rawValue)).toString('base64') }
}

export const ingestSuggestionRepo = {
  async createMany(tx: TenantTx, tenantId: string, recordingId: string, proposals: SuggestionProposal[]): Promise<IngestSuggestion[]> {
    if (proposals.length === 0) return []
    return tx.insert(ingestSuggestion).values(proposals.map((p) => ({
      tenantId, recordingId, targetKind: p.targetKind,
      proposedPayload: sealPayload(p), confidence: p.confidence,
    }))).returning()
  },

  async get(tx: TenantTx, id: string): Promise<IngestSuggestion | undefined> {
    const [row] = await tx.select().from(ingestSuggestion).where(eq(ingestSuggestion.id, id))
    return row
  },

  async listForRecording(tx: TenantTx, recordingId: string): Promise<IngestSuggestion[]> {
    return tx.select().from(ingestSuggestion).where(eq(ingestSuggestion.recordingId, recordingId))
  },

  // Decrypts a CONTACT row's value for display; returns a STORY row's
  // payload unchanged (nothing to decrypt).
  async decryptedPayload(row: IngestSuggestion): Promise<Record<string, unknown>> {
    const payload = row.proposedPayload as Record<string, unknown>
    if (payload.targetKind !== 'CONTACT') return payload
    const { encryptedValue, ...rest } = payload
    return { ...rest, rawValue: decryptContactValue(Buffer.from(encryptedValue as string, 'base64')) }
  },

  async resolve(
    tx: TenantTx, id: string, status: 'ACCEPTED' | 'REJECTED',
    resolvedPayload: Record<string, unknown> | null, actor: Actor,
  ): Promise<IngestSuggestion> {
    const { changedBy } = attribution(actor)
    // targetKind is read off the stored row, never taken from the incoming
    // payload: editedPayload is client-supplied, so trusting its own
    // targetKind would let a caller opt out of encryption by omitting it.
    // Sealing here rather than at the call site keeps the repo the single
    // place that knows a CONTACT value must be encrypted at rest, matching
    // createMany above.
    const existing = await this.get(tx, id)
    const payloadToStore = existing?.targetKind === 'CONTACT'
      ? sealResolvedContactPayload(resolvedPayload)
      : resolvedPayload
    const [row] = await tx.update(ingestSuggestion)
      .set({ status, resolvedPayload: payloadToStore, resolvedBy: changedBy, resolvedAt: new Date() })
      .where(eq(ingestSuggestion.id, id))
      .returning()
    return row
  },
}
