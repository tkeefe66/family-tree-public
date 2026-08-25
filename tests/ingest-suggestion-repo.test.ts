import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo, type SuggestionProposal } from '@/lib/db/repos/ingest-suggestions'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'suggestion-repo-t') RETURNING id`)
  return res.rows[0].id
}
async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeAppUser(): Promise<string> {
  const res = await adminQuery(`INSERT INTO app_user (email, display_name) VALUES ('test@example.com', 'Test User') RETURNING id`)
  return res.rows[0].id
}

describe('ingestSuggestionRepo', () => {
  let tenantId: string, recordingId: string, appUserId: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantId = await makeTenant()
    const personId = await makePerson(tenantId)
    const sourceId = await makeSource(tenantId)
    appUserId = await makeAppUser()
    recordingId = await withTenant(tenantId, (tx) => recordingRepo.create(tx, {
      tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: 60, createdBy: appUserId,
    })).then((r) => r.id)
  })

  it('creates a mix of STORY and CONTACT suggestions, encrypting the contact value at rest', async () => {
    const proposals: SuggestionProposal[] = [
      { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null, isUncertain: false, confidence: 'HIGH' },
      { targetKind: 'CONTACT', type: 'PHONE_MOBILE', rawValue: '6175550148', visibility: 'MEMBERS', confidence: 'MEDIUM' },
    ]
    const rows = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, proposals))
    expect(rows).toHaveLength(2)

    const contactRow = rows.find((r) => r.targetKind === 'CONTACT')!
    // The raw phone number must never appear in the stored jsonb.
    expect(JSON.stringify(contactRow.proposedPayload)).not.toContain('6175550148')

    const decrypted = await ingestSuggestionRepo.decryptedPayload(contactRow)
    expect(decrypted.rawValue).toBe('6175550148')
  })

  it('resolve() marks status, resolvedBy, resolvedAt and stores resolvedPayload only when provided', async () => {
    const [row] = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, [
      { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Original text', aboutYear: null, isUncertain: false, confidence: 'HIGH' },
    ]))

    const accepted = await withTenant(tenantId, (tx) => ingestSuggestionRepo.resolve(
      tx, row.id, 'ACCEPTED', { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Edited text', aboutYear: null, isUncertain: false }, appUserId,
    ))
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.resolvedBy).toBe(appUserId)
    expect(accepted.resolvedAt).toBeTruthy()
    expect((accepted.resolvedPayload as { bodyText: string }).bodyText).toBe('Edited text')
  })

  // The mirror of the proposedPayload check above. resolve() is handed the
  // reviewer's edited payload, which for a CONTACT card holds a DECRYPTED
  // rawValue (the review screen rendered it from decryptedPayload), so it has
  // to be re-sealed on the way in — a contact value is never persisted
  // anywhere unencrypted, including a suggested one.
  it('resolve() encrypts an edited CONTACT payload at rest, never storing the raw value', async () => {
    const [row] = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, [
      { targetKind: 'CONTACT', type: 'PHONE_MOBILE', rawValue: '6175550148', visibility: 'MEMBERS', confidence: 'MEDIUM' },
    ]))

    const accepted = await withTenant(tenantId, (tx) => ingestSuggestionRepo.resolve(
      tx, row.id, 'ACCEPTED',
      { targetKind: 'CONTACT', type: 'PHONE_MOBILE', visibility: 'MEMBERS', rawValue: '6175550199' },
      appUserId,
    ))

    const stored = JSON.stringify(accepted.resolvedPayload)
    expect(stored).not.toContain('6175550199')
    expect(stored).not.toContain('rawValue')
    expect((accepted.resolvedPayload as { encryptedValue: string }).encryptedValue).toBeTruthy()
    expect((accepted.resolvedPayload as { type: string }).type).toBe('PHONE_MOBILE')

    // Sealed with the same primitive proposedPayload uses, so the stored form
    // is readable back through decryptedPayload's own scheme.
    const reread = await ingestSuggestionRepo.decryptedPayload(
      { proposedPayload: accepted.resolvedPayload } as typeof accepted,
    )
    expect(reread.rawValue).toBe('6175550199')
  })

  // targetKind is taken from the stored row, not from the payload — otherwise
  // a client could opt out of encryption just by omitting it.
  it('resolve() seals a CONTACT payload even when the incoming payload claims otherwise', async () => {
    const [row] = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, [
      { targetKind: 'CONTACT', type: 'EMAIL', rawValue: 'a@example.com', visibility: 'MEMBERS', confidence: 'LOW' },
    ]))

    const accepted = await withTenant(tenantId, (tx) => ingestSuggestionRepo.resolve(
      tx, row.id, 'ACCEPTED',
      { targetKind: 'STORY', type: 'EMAIL', visibility: 'MEMBERS', rawValue: 'b@example.com' },
      appUserId,
    ))
    expect(JSON.stringify(accepted.resolvedPayload)).not.toContain('b@example.com')
  })
})
