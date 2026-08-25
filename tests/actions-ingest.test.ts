import { describe, it, expect, vi, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { withTenant } from '@/lib/db/tenant'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { createSession } from '@/lib/auth/sessions'
import { wrapAction, type MemberCtx } from '@/lib/actions/context'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { sourceRepo } from '@/lib/db/repos/sources'
import { storyRepo } from '@/lib/db/repos/stories'
import { contactRepo } from '@/lib/db/repos/contacts'
import { adminQuery, resetDomainTables } from './helpers/db'

vi.mock('@/lib/ingest/pipeline', () => ({ runIngestPipeline: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/ingest/presign', () => ({
  presignAudioUpload: vi.fn().mockResolvedValue({ uploadUrl: 'https://r2.example/put', expiresAt: new Date() }),
}))

import {
  _mintUploadUrl, _confirmRecordingForToken, _retryRecording, _discardRecording, _resolveSuggestion,
} from '@/lib/actions/ingest'
import { runIngestPipeline } from '@/lib/ingest/pipeline'

// Every action below is exercised through its pure internal (hand-built ctx,
// inside withTenant/wrapAction) — same pattern tests/actions-person.test.ts
// and tests/actions-contacts.test.ts use for THEIR internals, and
// tests/actions-story.test.ts uses seedSullivanFixture for. The top-level
// exported *Action functions (mintUploadUrlAction, confirmRecordingAction,
// resolveSuggestionAction) are not called directly here: they read the real
// session cookie via next/headers, which has no request scope in this
// unit-test process — exactly why every actions-*.test.ts file in this repo
// drives the pure internal instead, and why _confirmRecordingForToken (mirrors
// _createPersonForToken / _revealContactForToken) exists as the one place
// that proves the session -> membership -> tenant wiring actually connects.
//
// Actor ids: recording.created_by and ingest_suggestion.resolved_by are `uuid`
// columns, so every actor id used below is either a real app_user row's id
// (memberUserId/curatorUserId, seeded in beforeEach) or omitted entirely —
// never a bare literal like 'test-user'.

let fixture: SullivanRefs
let memberUserId: string
let curatorUserId: string
let memberCtx: MemberCtx
let curatorCtx: MemberCtx

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')
  fixture = await seedSullivanFixture()

  const mu = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('ingest-member@example.com', 'Member') RETURNING id`)
  memberUserId = mu.rows[0].id
  const cu = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('ingest-curator@example.com', 'Curator') RETURNING id`)
  curatorUserId = cu.rows[0].id

  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
    [fixture.tenantId, memberUserId, fixture.people.emma],
  )
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
    [fixture.tenantId, curatorUserId],
  )

  const [memberUser] = await db.select().from(appUser).where(eq(appUser.id, memberUserId))
  const [curatorUser] = await db.select().from(appUser).where(eq(appUser.id, curatorUserId))
  memberCtx = { user: memberUser, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: fixture.people.emma }
  curatorCtx = { user: curatorUser, tenantId: fixture.tenantId, role: 'CURATOR', linkedPersonId: null }
})

const SEEDED_TRANSCRIPT = 'She loved to garden in the evenings, and her mobile was 617-555-0148.'

// Seeds a recording with a real source row, then walks it to the state the
// review screen actually sees it in: transcript written, READY_FOR_REVIEW.
// That is what runIngestPipeline would have left behind, and the transcript
// matters — accepting a STORY suggestion copies it onto the story row.
// The r2 key carries the tenant prefix _mintUploadUrl generates, because
// _confirmRecording now refuses anything that doesn't.
async function seedRecording(personId: string) {
  return withTenant(fixture.tenantId, async (tx) => {
    const src = await sourceRepo.create(tx, {
      tenantId: fixture.tenantId, type: 'ORAL', title: 'Audio recording, seeded',
      confidence: 'MEDIUM', createdBy: memberUserId,
    })
    const rec = await recordingRepo.create(tx, {
      tenantId: fixture.tenantId, personId, sourceId: src.id,
      audioR2Key: `ingest/${fixture.tenantId}/seeded.webm`, durationSeconds: 90, createdBy: memberUserId,
    })
    await recordingRepo.markExtracting(tx, rec.id, SEEDED_TRANSCRIPT, 90)
    await recordingRepo.markReadyForReview(tx, rec.id)
    return { recording: (await recordingRepo.get(tx, rec.id))!, source: src }
  })
}

// Seeds a recording (with a real source row) + one ingest_suggestion for it,
// mirroring what runIngestPipeline itself would have written.
async function seedSuggestion(
  personId: string,
  proposal: Parameters<typeof ingestSuggestionRepo.createMany>[3][number],
) {
  const { recording: rec, source: src } = await seedRecording(personId)
  return withTenant(fixture.tenantId, async (tx) => {
    const [suggestion] = await ingestSuggestionRepo.createMany(tx, fixture.tenantId, rec.id, [proposal])
    return { suggestion, recording: rec, source: src }
  })
}

describe('mintUploadUrlAction (_mintUploadUrl)', () => {
  it('rejects a non-audio content type', async () => {
    const result = await wrapAction(() => withTenant(
      fixture.tenantId, () => _mintUploadUrl(memberCtx, 'application/pdf'),
    ))
    expect(result.ok).toBe(false)
  })

  it('mints a presigned URL for an allowed content type', async () => {
    const result = await wrapAction(() => withTenant(
      fixture.tenantId, () => _mintUploadUrl(memberCtx, 'audio/webm'),
    ))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(result.data.r2Key).toContain(fixture.tenantId)
    expect(result.data.uploadUrl).toBe('https://r2.example/put')
  })

  // recording.audioR2Key is later passed straight through as the filename
  // stored in R2. whisper-transcribe runs with --convert, which content-
  // sniffs the actual format from the file's bytes via ffmpeg, so the
  // extension is no longer load-bearing for transcription to succeed — it's
  // still minted for hygiene/debuggability, so the R2 key reads sensibly.
  it('mints a key carrying a real extension for hygiene/debuggability', async () => {
    const result = await wrapAction(() => withTenant(
      fixture.tenantId, () => _mintUploadUrl(memberCtx, 'audio/mp4'),
    ))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(result.data.r2Key).toMatch(/\.mp4$/)
  })

  // Real .m4a files (e.g. iPhone Voice Memos, macOS-recorded audio) are
  // commonly reported by the browser as audio/x-m4a, not audio/mp4 — an
  // upload of an actual .m4a file was rejected as "not a supported audio
  // format" until this type was added, even though whisper-transcribe's
  // ffmpeg-based --convert can already decode it.
  it('accepts audio/x-m4a, the MIME type real .m4a file uploads report', async () => {
    const result = await wrapAction(() => withTenant(
      fixture.tenantId, () => _mintUploadUrl(memberCtx, 'audio/x-m4a'),
    ))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(result.data.r2Key).toMatch(/\.m4a$/)
  })
})

describe('confirmRecordingAction (_confirmRecording / _confirmRecordingForToken)', () => {
  it('creates a source and a recording, and kicks off the pipeline', async () => {
    const { token } = await createSession(memberUserId)

    const r2Key = `ingest/${fixture.tenantId}/x.webm`
    const result = await _confirmRecordingForToken(token, fixture.slug, {
      personId: fixture.people.emma, r2Key,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(runIngestPipeline).toHaveBeenCalledWith(fixture.tenantId, result.data.recordingId)

    const rec = await adminQuery(
      `SELECT source_id, person_id, audio_r2_key, created_by FROM recording WHERE id = $1`,
      [result.data.recordingId],
    )
    expect(rec.rowCount).toBe(1)
    expect(rec.rows[0].person_id).toBe(fixture.people.emma)
    expect(rec.rows[0].audio_r2_key).toBe(r2Key)
    expect(rec.rows[0].created_by).toBe(memberUserId)

    const src = await adminQuery(
      `SELECT type, confidence FROM source WHERE id = $1`, [rec.rows[0].source_id])
    expect(src.rowCount).toBe(1)
    expect(src.rows[0]).toMatchObject({ type: 'ORAL', confidence: 'MEDIUM' })
  })

  it('enforces the daily rate limit', async () => {
    const { token } = await createSession(memberUserId)

    const results: { ok: boolean }[] = []
    for (let i = 0; i < 11; i += 1) {
      results.push(await _confirmRecordingForToken(token, fixture.slug, {
        personId: fixture.people.emma, r2Key: `ingest/${fixture.tenantId}/rate-${i}.webm`,
      }))
    }

    expect(results.slice(0, 10).every((r) => r.ok)).toBe(true)
    expect(results[10].ok).toBe(false)
  })

  // R2 is one bucket shared by every tenant, and the r2Key comes back from the
  // browser. A key outside this tenant's own `ingest/<tenantId>/` prefix would
  // otherwise have the pipeline fetch and transcribe another tenant's audio
  // into this one.
  it('refuses an r2Key outside the calling tenant\'s own prefix', async () => {
    const { token } = await createSession(memberUserId)
    vi.mocked(runIngestPipeline).mockClear()

    const foreign = await _confirmRecordingForToken(token, fixture.slug, {
      personId: fixture.people.emma, r2Key: `ingest/${randomUUID()}/someone-elses.webm`,
    })
    expect(foreign.ok).toBe(false)
    if (foreign.ok) throw new Error('expected failure')
    expect(foreign.error).toBe('That upload does not belong to this family tree.')

    // A bare key with no tenant segment at all is refused the same way, as is
    // a key that only *starts* like the tenant's prefix without the separator.
    for (const r2Key of ['ingest/loose.webm', `ingest/${fixture.tenantId}-evil/x.webm`, `../ingest/${fixture.tenantId}/x.webm`]) {
      const res = await _confirmRecordingForToken(token, fixture.slug, { personId: fixture.people.emma, r2Key })
      expect(res.ok).toBe(false)
    }

    const rows = await adminQuery(`SELECT count(*)::int AS n FROM recording`)
    expect(rows.rows[0].n).toBe(0)
    expect(runIngestPipeline).not.toHaveBeenCalled()
  })
})

describe('retryRecordingAction (_retryRecording)', () => {
  it('re-kicks off the pipeline for a FAILED recording', async () => {
    const { recording: rec } = await seedRecording(fixture.people.emma)
    await withTenant(fixture.tenantId, (tx) => recordingRepo.markFailed(tx, rec.id, 'transcription timed out'))
    vi.mocked(runIngestPipeline).mockClear()

    const result = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _retryRecording(memberCtx, tx, rec.id),
    ))

    expect(result.ok).toBe(true)
    expect(runIngestPipeline).toHaveBeenCalledWith(fixture.tenantId, rec.id)
  })

  // Retry is only ever offered from the FAILED state. Re-running it against a
  // recording that already reached READY_FOR_REVIEW would run createMany a
  // second time and duplicate every suggestion row; against one still
  // TRANSCRIBING/EXTRACTING it would race the in-flight pipeline.
  it('refuses to retry a recording that is not FAILED', async () => {
    const { recording: ready } = await seedRecording(fixture.people.emma)
    vi.mocked(runIngestPipeline).mockClear()

    const result = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _retryRecording(memberCtx, tx, ready.id),
    ))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe('This recording is not in a failed state, so there is nothing to retry.')
    expect(runIngestPipeline).not.toHaveBeenCalled()

    // Mid-pipeline is refused for the same reason.
    await withTenant(fixture.tenantId, (tx) => recordingRepo.markTranscribing(tx, ready.id))
    const midFlight = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _retryRecording(memberCtx, tx, ready.id),
    ))
    expect(midFlight.ok).toBe(false)
    expect(runIngestPipeline).not.toHaveBeenCalled()
  })

  it('fails with "Recording not found." for an id that does not exist', async () => {
    vi.mocked(runIngestPipeline).mockClear()

    const result = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _retryRecording(memberCtx, tx, randomUUID()),
    ))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe('Recording not found.')
    expect(runIngestPipeline).not.toHaveBeenCalled()
  })
})

describe('discardRecordingAction (_discardRecording)', () => {
  it('marks the recording FAILED with the reviewer-discard message', async () => {
    const { recording: rec } = await seedRecording(fixture.people.emma)

    const result = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _discardRecording(tx, rec.id),
    ))
    expect(result.ok).toBe(true)

    const row = await adminQuery(
      `SELECT status, error_message FROM recording WHERE id = $1`, [rec.id],
    )
    expect(row.rows[0].status).toBe('FAILED')
    expect(row.rows[0].error_message).toBe('Discarded by reviewer.')
  })

  // Unlike _retryRecording, _discardRecording does not look the row up first —
  // it goes straight to recordingRepo.markFailed, which is a tenant-scoped
  // UPDATE. Per AGENTS.md's RLS-is-silence trap, an UPDATE matching no row
  // (wrong id, wrong tenant) affects zero rows and throws nothing, so this
  // documents that real behavior rather than the "Recording not found."
  // behavior _retryRecording happens to have.
  it('is a silent no-op for an id that does not exist', async () => {
    const result = await wrapAction(() => withTenant(
      fixture.tenantId, (tx) => _discardRecording(tx, randomUUID()),
    ))
    expect(result.ok).toBe(true)
  })
})

describe('resolveSuggestionAction (_resolveSuggestion)', () => {
  it('accept commits a STORY suggestion through storyRepo, carrying the recording\'s audio provenance', async () => {
    const { suggestion, recording: rec } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'STORY', prompt: 'STORY', title: null,
      bodyText: 'She loved to garden in the evenings.', aboutYear: null,
      isUncertain: false, confidence: 'HIGH',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'accept',
    })))
    expect(result.ok).toBe(true)

    const stories = await withTenant(fixture.tenantId, (tx) => storyRepo.listForPerson(tx, fixture.people.emma))
    const created = stories.find((s) => s.bodyText === 'She loved to garden in the evenings.')
    expect(created).toBeTruthy()
    // The whole point of the feature: story.audioR2Key/.transcript, columns no
    // code path had ever written, now carry the recording this story came from.
    expect(created!.audioR2Key).toBe(rec.audioR2Key)
    expect(created!.transcript).toBe(SEEDED_TRANSCRIPT)

    const row = await adminQuery(`SELECT status, resolved_by FROM ingest_suggestion WHERE id = $1`, [suggestion.id])
    expect(row.rows[0].status).toBe('ACCEPTED')
    expect(row.rows[0].resolved_by).toBe(memberUserId)
  })

  // personId is client-supplied alongside suggestionId; the recording is the
  // only server-side statement of who a suggestion is actually about.
  it('refuses to commit a suggestion onto a person the recording is not about', async () => {
    const { suggestion } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'STORY', prompt: 'STORY', title: null,
      bodyText: 'A memory about Emma, aimed at Liam.', aboutYear: null,
      isUncertain: false, confidence: 'HIGH',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(curatorCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.liam, decision: 'accept',
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toBe('That suggestion belongs to a different person.')

    const liamStories = await withTenant(fixture.tenantId, (tx) => storyRepo.listForPerson(tx, fixture.people.liam))
    expect(liamStories).toHaveLength(0)
    const row = await adminQuery(`SELECT status FROM ingest_suggestion WHERE id = $1`, [suggestion.id])
    expect(row.rows[0].status).toBe('PENDING')

    // Reject is gated by the same check — it runs before the decision branch,
    // so a cross-person reject can't quietly resolve someone else's suggestion.
    const rejected = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(curatorCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.liam, decision: 'reject',
    })))
    expect(rejected.ok).toBe(false)
  })

  // A stale tab, a double-click past the card's own `disabled`, or a replayed
  // request would otherwise commit the same suggestion twice.
  it('refuses a second resolve on an already-resolved suggestion', async () => {
    const { suggestion } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'STORY', prompt: 'STORY', title: null,
      bodyText: 'Told exactly once.', aboutYear: null,
      isUncertain: false, confidence: 'HIGH',
    })
    const accept = () => wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'accept',
    })))

    expect((await accept()).ok).toBe(true)

    const second = await accept()
    expect(second.ok).toBe(false)
    if (second.ok) throw new Error('expected failure')
    expect(second.error).toBe('This suggestion has already been reviewed.')

    // Exactly one story row, not two.
    const stories = await withTenant(fixture.tenantId, (tx) => storyRepo.listForPerson(tx, fixture.people.emma))
    expect(stories.filter((s) => s.bodyText === 'Told exactly once.')).toHaveLength(1)

    // And a REJECT after an ACCEPT cannot flip the recorded outcome either.
    const flip = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'reject',
    })))
    expect(flip.ok).toBe(false)
    const row = await adminQuery(`SELECT status FROM ingest_suggestion WHERE id = $1`, [suggestion.id])
    expect(row.rows[0].status).toBe('ACCEPTED')
  })

  // The review screen edits a CONTACT card against its DECRYPTED rawValue, so
  // the edited payload arrives holding plaintext. It must not land that way in
  // resolved_payload — same invariant proposed_payload is held to.
  it('accepting an EDITED CONTACT suggestion stores no plaintext in resolved_payload', async () => {
    const { suggestion, source } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'CONTACT', type: 'EMAIL', rawValue: 'misheard@example.com',
      visibility: 'MEMBERS', confidence: 'HIGH',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'accept',
      // Exactly what ReviewScreen's SuggestionEditForm sends: the decrypted
      // payload spread, with the reviewer's corrected rawValue.
      editedPayload: { targetKind: 'CONTACT', type: 'EMAIL', visibility: 'MEMBERS', rawValue: 'corrected@example.com' },
    })))
    expect(result.ok).toBe(true)

    const row = await adminQuery(`SELECT resolved_payload FROM ingest_suggestion WHERE id = $1`, [suggestion.id])
    const stored = JSON.stringify(row.rows[0].resolved_payload)
    expect(stored).not.toContain('corrected@example.com')
    expect(stored).not.toContain('rawValue')
    expect(row.rows[0].resolved_payload.encryptedValue).toBeTruthy()
    // The non-sensitive fields the reviewer may also have changed survive.
    expect(row.rows[0].resolved_payload.type).toBe('EMAIL')

    // The edited value is what actually got committed, and it is readable back
    // through the real contact path.
    const contacts = await withTenant(
      fixture.tenantId, (tx) => contactRepo._listForPersonUnfiltered(tx, fixture.people.emma),
    )
    const added = contacts.find((c) => c.sourceId === source.id)
    expect(added).toBeTruthy()
    const decrypted = await withTenant(fixture.tenantId, (tx) => contactRepo.reveal(
      tx, added!.id, { userId: memberUserId, role: 'MEMBER', personId: fixture.people.emma },
    ))
    expect(decrypted).toBe('corrected@example.com')
  })

  it('accept commits a CONTACT suggestion through contactRepo, decrypted correctly, with the recording\'s sourceId', async () => {
    const { suggestion, source } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'CONTACT', type: 'EMAIL', rawValue: 'freshly.ingested@example.com',
      visibility: 'MEMBERS', confidence: 'HIGH',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'accept',
    })))
    expect(result.ok).toBe(true)

    const contacts = await withTenant(
      fixture.tenantId, (tx) => contactRepo._listForPersonUnfiltered(tx, fixture.people.emma),
    )
    const added = contacts.find((c) => c.type === 'EMAIL' && c.sourceId === source.id)
    expect(added).toBeTruthy()

    const decrypted = await withTenant(fixture.tenantId, (tx) => contactRepo.reveal(
      tx, added!.id, { userId: memberUserId, role: 'MEMBER', personId: fixture.people.emma },
    ))
    expect(decrypted).toBe('freshly.ingested@example.com')
  })

  it('accept on a CONTACT suggestion is refused for a viewer without contact-write permission', async () => {
    // memberCtx is linked to Emma; Liam is a different live person memberCtx
    // may not write contacts for (not a curator, not their own linked person).
    const { suggestion } = await seedSuggestion(fixture.people.liam, {
      targetKind: 'CONTACT', type: 'EMAIL', rawValue: 'liam@example.com',
      visibility: 'MEMBERS', confidence: 'HIGH',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.liam, decision: 'accept',
    })))
    expect(result.ok).toBe(false)

    const contacts = await withTenant(
      fixture.tenantId, (tx) => contactRepo._listForPersonUnfiltered(tx, fixture.people.liam),
    )
    expect(contacts).toHaveLength(0)

    // A curator, by contrast, may.
    const asCurator = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(curatorCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.liam, decision: 'accept',
    })))
    expect(asCurator.ok).toBe(true)
  })

  it('reject marks REJECTED without writing to any domain table', async () => {
    const { suggestion } = await seedSuggestion(fixture.people.emma, {
      targetKind: 'STORY', prompt: 'STORY', title: null,
      bodyText: 'A memory that gets rejected.', aboutYear: null,
      isUncertain: false, confidence: 'LOW',
    })

    const result = await wrapAction(() => withTenant(fixture.tenantId, (tx) => _resolveSuggestion(memberCtx, tx, {
      suggestionId: suggestion.id, personId: fixture.people.emma, decision: 'reject',
    })))
    expect(result.ok).toBe(true)

    const row = await adminQuery(`SELECT status, resolved_payload FROM ingest_suggestion WHERE id = $1`, [suggestion.id])
    expect(row.rows[0].status).toBe('REJECTED')
    expect(row.rows[0].resolved_payload).toBeNull()

    const stories = await withTenant(fixture.tenantId, (tx) => storyRepo.listForPerson(tx, fixture.people.emma))
    expect(stories.some((s) => s.bodyText === 'A memory that gets rejected.')).toBe(false)
  })
})
