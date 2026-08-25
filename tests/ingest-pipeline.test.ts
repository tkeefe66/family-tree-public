import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { adminQuery, resetDomainTables } from './helpers/db'

vi.mock('@/lib/backup/r2', () => ({ getFromR2: vi.fn().mockResolvedValue(Buffer.from('fake audio')) }))
vi.mock('@/lib/ingest/transcribe', () => ({ transcribeAudio: vi.fn() }))
vi.mock('@/lib/ingest/extract', () => ({ extractSuggestions: vi.fn() }))

import { transcribeAudio } from '@/lib/ingest/transcribe'
import { extractSuggestions } from '@/lib/ingest/extract'
import { runIngestPipeline } from '@/lib/ingest/pipeline'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'pipeline-t') RETURNING id`)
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
// recording.created_by is uuid NOT NULL — a literal like 'test-user' fails
// with invalid-uuid-syntax, not a logic error (same fix as recording-repo.test.ts
// and ingest-suggestions tests in Tasks 3/4). Seed a real app_user row instead.
async function makeAppUser(): Promise<string> {
  const res = await adminQuery(`INSERT INTO app_user (email, display_name) VALUES ('pipeline-test@example.com', 'Pipeline Test') RETURNING id`)
  return res.rows[0].id
}

describe('runIngestPipeline', () => {
  let tenantId: string, recordingId: string

  beforeEach(async () => {
    // vi.restoreAllMocks() in afterEach does not clear call history for a
    // vi.fn() defined inside a vi.mock() factory (there's no "original"
    // implementation to restore to) — without this, the over-the-cap test
    // below sees calls accumulated from earlier tests in this file and its
    // "extractSuggestions was never called" assertion fails on stale counts.
    vi.clearAllMocks()
    await resetDomainTables()
    tenantId = await makeTenant()
    const personId = await makePerson(tenantId)
    const sourceId = await makeSource(tenantId)
    const appUserId = await makeAppUser()
    recordingId = await withTenant(tenantId, (tx) => recordingRepo.create(tx, {
      tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: null, createdBy: appUserId,
    })).then((r) => r.id)
  })

  afterEach(() => vi.restoreAllMocks())

  it('happy path: transcribes, extracts, writes suggestions, and marks READY_FOR_REVIEW', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'She loved bingo.', durationSeconds: 30 })
    vi.mocked(extractSuggestions).mockResolvedValue([
      { targetKind: 'STORY', confidence: 'HIGH', prompt: 'FUN', title: null, bodyText: 'Bingo', aboutYear: null, isUncertain: false },
    ])

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('READY_FOR_REVIEW')
    expect(final!.transcript).toBe('She loved bingo.')

    const suggestions = await withTenant(tenantId, (tx) => ingestSuggestionRepo.listForRecording(tx, recordingId))
    expect(suggestions).toHaveLength(1)
  })

  it('zero suggestions is READY_FOR_REVIEW, not FAILED', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: '...', durationSeconds: 5 })
    vi.mocked(extractSuggestions).mockResolvedValue([])

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('READY_FOR_REVIEW')
  })

  it('a transcription failure marks the recording FAILED with the error message, never throws', async () => {
    vi.mocked(transcribeAudio).mockRejectedValue(new Error('Transcription failed (429): rate limited'))

    await expect(runIngestPipeline(tenantId, recordingId)).resolves.toBeUndefined()

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.errorMessage).toContain('rate limited')
  })

  it('an extraction failure marks the recording FAILED, preserving the transcript already written', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'partial transcript', durationSeconds: 10 })
    vi.mocked(extractSuggestions).mockRejectedValue(new Error('extraction exploded'))

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.transcript).toBe('partial transcript')
  })

  it('a recording over the 30-minute cap is marked FAILED without ever calling extractSuggestions', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'a very long transcript', durationSeconds: 31 * 60 })

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.errorMessage).toMatch(/30-minute limit/i)
    expect(extractSuggestions).not.toHaveBeenCalled()
  })

  it('a failure in the catch block\'s own recovery write is swallowed, not rethrown', async () => {
    vi.mocked(transcribeAudio).mockRejectedValue(new Error('Transcription failed (429): rate limited'))
    // recordingRepo.markFailed is a real (non-mocked) module export, so
    // spyOn — not vi.mock — wraps it for one rejecting call and can be
    // restored afterward by the afterEach's restoreAllMocks().
    const markFailedSpy = vi.spyOn(recordingRepo, 'markFailed').mockRejectedValueOnce(new Error('db connection lost'))
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // The whole point of the nested try/catch: even when the recovery write
    // itself throws, runIngestPipeline must still resolve, never reject —
    // this is what a detached, un-.catch()ed caller (Task 11) depends on.
    await expect(runIngestPipeline(tenantId, recordingId)).resolves.toBeUndefined()

    expect(markFailedSpy).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(recordingId), expect.any(Error),
    )
  })
})
