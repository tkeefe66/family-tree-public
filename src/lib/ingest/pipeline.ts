import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { storyRepo } from '@/lib/db/repos/stories'
import { contactRepo } from '@/lib/db/repos/contacts'
import { getFromR2 } from '@/lib/backup/r2'
import { transcribeAudio } from './transcribe'
import { extractSuggestions } from './extract'

const MAX_RECORDING_SECONDS = 30 * 60

// The detached background task. Never called from a request context —
// see Task 11 — so it never calls requireMemberAction/runInTenant, only
// withTenant with a tenantId captured before the caller's action returned.
//
// Every step is caught here, unconditionally, and turns into a FAILED
// status rather than a thrown error: an unhandled rejection from a
// detached promise can crash the whole Node process, taking down the app
// for every tenant, not just failing this one recording.
export async function runIngestPipeline(tenantId: string, recordingId: string): Promise<void> {
  try {
    const recording = await withTenant(tenantId, async (tx) => {
      const row = await recordingRepo.get(tx, recordingId)
      await recordingRepo.markTranscribing(tx, recordingId)
      return row!
    })

    const audioBuffer = await getFromR2(recording.audioR2Key)
    const { text, durationSeconds } = await transcribeAudio(audioBuffer, recording.audioR2Key)

    // Client-side recording is capped at 30 minutes (RecordEntry.tsx,
    // Task 12), but a raw file upload skips that entirely — Whisper's own
    // reported duration is the only server-side signal available, so it's
    // checked here, after transcription (the point where a real duration
    // first exists), rather than pretending to bound it earlier.
    if (durationSeconds > MAX_RECORDING_SECONDS) {
      await withTenant(tenantId, (tx) => recordingRepo.markFailed(
        tx, recordingId, `Recording is longer than the 30-minute limit (${Math.round(durationSeconds / 60)} minutes).`,
      ))
      return
    }

    await withTenant(tenantId, (tx) => recordingRepo.markExtracting(tx, recordingId, text, durationSeconds))

    const existing = await withTenant(tenantId, async (tx) => {
      const stories = await storyRepo.listForPerson(tx, recording.personId)
      const contacts = await contactRepo._listForPersonUnfiltered(tx, recording.personId)
      return {
        storyEntries: stories.map((s) => ({ prompt: s.prompt, bodyText: s.bodyText ?? s.transcript ?? '' })),
        contactTypesOnFile: [...new Set(contacts.map((c) => c.type))],
      }
    })

    const proposals = await extractSuggestions(text, existing)

    await withTenant(tenantId, async (tx) => {
      await ingestSuggestionRepo.createMany(tx, tenantId, recordingId, proposals)
      await recordingRepo.markReadyForReview(tx, recordingId)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // This write is the last line of defense against an unhandled rejection
    // from a detached, fire-and-forget task (Task 11 never .catch()es this
    // promise) — if it itself throws (DB connection failure, pool
    // exhaustion, any transient error), that rejection must not escape
    // either. The recording is already effectively lost/stuck at that
    // point; there is nothing further to do but log and not crash the
    // process for every tenant.
    try {
      await withTenant(tenantId, (tx) => recordingRepo.markFailed(tx, recordingId, message))
    } catch (writeErr) {
      console.error(`ingest pipeline: failed to record FAILED status for ${recordingId}`, writeErr)
    }
  }
}
