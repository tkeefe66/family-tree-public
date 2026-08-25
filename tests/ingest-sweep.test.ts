import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { sweepStuckRecordings } from '@/lib/ingest/sweep'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(slug: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', $1) RETURNING id`, [slug])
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
// recording.created_by is uuid NOT NULL, not plain text — a literal string
// like 'u' fails with an invalid-uuid-syntax error. Seed a real app_user row
// and use its id, matching tests/recording-repo.test.ts's makeAppUser().
async function makeAppUser(email: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO app_user (email, display_name) VALUES ($1, 'Test User') RETURNING id`, [email])
  return res.rows[0].id
}

describe('sweepStuckRecordings', () => {
  beforeEach(() => resetDomainTables())

  it('marks a stuck recording FAILED across tenants, and leaves a fresh one alone', async () => {
    const tenantA = await makeTenant('sweep-a')
    const tenantB = await makeTenant('sweep-b')
    const personA = await makePerson(tenantA)
    const sourceA = await makeSource(tenantA)
    const personB = await makePerson(tenantB)
    const sourceB = await makeSource(tenantB)
    const userA = await makeAppUser('sweep-a@example.com')
    const userB = await makeAppUser('sweep-b@example.com')

    const stuckId = await withTenant(tenantA, async (tx) => {
      const r = await recordingRepo.create(tx, { tenantId: tenantA, personId: personA, sourceId: sourceA, audioR2Key: 'a', durationSeconds: null, createdBy: userA })
      await recordingRepo.markTranscribing(tx, r.id)
      await tx.execute(sql`UPDATE recording SET updated_at = now() - interval '30 minutes' WHERE id = ${r.id}`)
      return r.id
    })
    const freshId = await withTenant(tenantB, async (tx) => {
      const r = await recordingRepo.create(tx, { tenantId: tenantB, personId: personB, sourceId: sourceB, audioR2Key: 'b', durationSeconds: null, createdBy: userB })
      await recordingRepo.markTranscribing(tx, r.id)
      return r.id
    })

    const swept = await sweepStuckRecordings(15)
    expect(swept.map((s) => s.recordingId)).toEqual([stuckId])

    const stuckAfter = await withTenant(tenantA, (tx) => recordingRepo.get(tx, stuckId))
    expect(stuckAfter!.status).toBe('FAILED')
    expect(stuckAfter!.errorMessage).toMatch(/timed out/i)

    const freshAfter = await withTenant(tenantB, (tx) => recordingRepo.get(tx, freshId))
    expect(freshAfter!.status).toBe('TRANSCRIBING')
  })
})
