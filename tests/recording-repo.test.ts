import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'recording-repo-t')  RETURNING id`)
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

describe('recordingRepo', () => {
  let tenantId: string, personId: string, sourceId: string, appUserId: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantId = await makeTenant()
    personId = await makePerson(tenantId)
    sourceId = await makeSource(tenantId)
    appUserId = await makeAppUser()
  })

  it('creates a recording in UPLOADED status and moves it through the pipeline states', async () => {
    const row = await withTenant(tenantId, async (tx) => {
      const created = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: null, createdBy: appUserId,
      })
      expect(created.status).toBe('UPLOADED')

      await recordingRepo.markTranscribing(tx, created.id)
      let fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('TRANSCRIBING')

      await recordingRepo.markExtracting(tx, created.id, 'hello world', 42)
      fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('EXTRACTING')
      expect(fetched!.transcript).toBe('hello world')
      expect(fetched!.durationSeconds).toBe(42)

      await recordingRepo.markReadyForReview(tx, created.id)
      fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('READY_FOR_REVIEW')
      return fetched!
    })
    expect(row.id).toBeTruthy()
  })

  it('markFailed records the error message', async () => {
    await withTenant(tenantId, async (tx) => {
      const created = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/b.webm', durationSeconds: null, createdBy: appUserId,
      })
      await recordingRepo.markFailed(tx, created.id, 'transcription timed out')
      const fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('FAILED')
      expect(fetched!.errorMessage).toBe('transcription timed out')
    })
  })

  // markTranscribing is the first write a retry makes. If it left errorMessage
  // in place, a recording that is transcribing again would still be carrying
  // the message from the run that failed, and anything reading that field
  // before the pipeline finishes would show stale error text over a working run.
  it('markTranscribing clears a previous errorMessage as part of the transition', async () => {
    await withTenant(tenantId, async (tx) => {
      const created = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/f.webm', durationSeconds: null, createdBy: appUserId,
      })
      await recordingRepo.markFailed(tx, created.id, 'transcription timed out')
      expect((await recordingRepo.get(tx, created.id))!.errorMessage).toBe('transcription timed out')

      await recordingRepo.markTranscribing(tx, created.id)
      const retried = await recordingRepo.get(tx, created.id)
      expect(retried!.status).toBe('TRANSCRIBING')
      expect(retried!.errorMessage).toBeNull()
    })
  })

  it('listStuckSince returns only recordings updated before the cutoff, in TRANSCRIBING or EXTRACTING', async () => {
    await withTenant(tenantId, async (tx) => {
      const stuck = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/c.webm', durationSeconds: null, createdBy: appUserId,
      })
      await recordingRepo.markTranscribing(tx, stuck.id)
      await tx.execute(sql`UPDATE recording SET updated_at = now() - interval '30 minutes' WHERE id = ${stuck.id}`)

      const fresh = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/d.webm', durationSeconds: null, createdBy: appUserId,
      })
      await recordingRepo.markTranscribing(tx, fresh.id)

      const done = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/e.webm', durationSeconds: null, createdBy: appUserId,
      })
      await recordingRepo.markReadyForReview(tx, done.id)

      const cutoff = new Date(Date.now() - 15 * 60 * 1000)
      const results = await recordingRepo.listStuckSince(tx, cutoff)
      expect(results.map((r) => r.id)).toEqual([stuck.id])
    })
  })
})
