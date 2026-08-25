import { randomUUID } from 'node:crypto'
import { after } from 'next/server'
import type { TenantTx } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { sourceRepo } from '@/lib/db/repos/sources'
import { storyRepo, type StoryPrompt } from '@/lib/db/repos/stories'
import { contactRepo, type ContactMethod } from '@/lib/db/repos/contacts'
import { mayWriteContactsOn } from '@/lib/db/queries/contact-permissions'
import { presignAudioUpload } from '@/lib/ingest/presign'
import { runIngestPipeline } from '@/lib/ingest/pipeline'
import { assertRateLimit } from '@/lib/rate-limit'
import { requireLivePerson } from './person'
import {
  runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx,
  _runInTenantForToken,
} from './context'

const DAILY_RECORDING_LIMIT = 10

// A bare `void runIngestPipeline(...)` is not reliably run to completion:
// Next's Server Action request lifecycle can tear down un-awaited work once
// the response is sent, even on a persistent Node server (self-hosting
// this container does NOT need custom waitUntil wiring for after() to work —
// confirmed against node_modules/next/dist/docs/01-app/03-api-reference/
// 04-functions/after.md's platform-support table, "Node.js server: Yes" —
// but a bare unawaited call skips after()'s guarantee entirely and is
// exactly the failure this codebase hit in production: one recording's
// pipeline ran, a near-identical one silently never started, no error
// logged either way). after() throws synchronously if called outside a
// real request scope, which is exactly what happens when this file's
// internals are exercised directly from a unit test (no Next request
// pipeline involved) — fall back to the bare detached call there, since
// nothing about correctness depends on which path a test takes.
function detachIngestPipeline(tenantId: string, recordingId: string): void {
  try {
    after(() => runIngestPipeline(tenantId, recordingId))
  } catch {
    void runIngestPipeline(tenantId, recordingId)
  }
}
// The self-hosted whisper-transcribe server runs with --convert, which shells
// out to ffmpeg to content-sniff the actual audio format from the file's
// bytes — so, unlike OpenAI's API, the filename extension is no longer
// load-bearing for transcription to succeed. It's still minted here for
// hygiene and debuggability: the R2 key should match what the browser
// actually uploaded rather than carry an opaque uuid. One map, keyed on the
// same allowlist that gates the upload in the first place, so the two can
// never drift apart.
const CONTENT_TYPE_EXTENSION: Record<string, string> = {
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg',
  // Real-world browser/OS MIME variants for the same containers above — a
  // browser reading an actual .m4a file off disk (e.g. an iPhone Voice
  // Memos export) reports it as audio/x-m4a, not audio/mp4, and some
  // browsers report plain MP3 uploads as audio/mp3 rather than the
  // canonical audio/mpeg. Rejecting these outright is now unnecessary
  // caution, not a real constraint: whisper-transcribe's ffmpeg-based
  // --convert can already decode any of them.
  'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mp3': 'mp3',
}

// ---- mintUploadUrl ----

async function _mintUploadUrl(
  ctx: MemberCtx, contentType: string,
): Promise<{ uploadUrl: string; r2Key: string }> {
  const extension = CONTENT_TYPE_EXTENSION[contentType]
  if (!extension) {
    throw new ActionError('That file type is not a supported audio format.')
  }
  // Rate-limiting lives on confirmRecordingAction, not here — minting a URL
  // costs nothing and may be abandoned before any upload happens; the
  // 10/day cap is about actual recordings, not attempts.
  const r2Key = `ingest/${ctx.tenantId}/${randomUUID()}.${extension}`
  const { uploadUrl } = await presignAudioUpload(r2Key, contentType)
  return { uploadUrl, r2Key }
}

export async function mintUploadUrlAction(
  slug: string, contentType: string,
): Promise<ActionResult<{ uploadUrl: string; r2Key: string }>> {
  return wrapAction(() => runInTenant(slug, (_tx, ctx) => _mintUploadUrl(ctx, contentType)))
}

// ---- confirmRecording ----

export type ConfirmRecordingInput = { personId: string; r2Key: string }

async function _confirmRecording(
  ctx: MemberCtx, tx: TenantTx, input: ConfirmRecordingInput,
): Promise<{ recordingId: string }> {
  // The r2Key is client-supplied on the way back in, and R2 is one bucket
  // shared by every tenant. A bare startsWith() prefix check is not enough —
  // R2/S3 keys are opaque strings, so a key like
  // `ingest/<tenantId>/../<other-tenant>/x.webm` still passes a prefix test
  // even though nothing downstream is guaranteed to leave that `..`
  // un-normalized. Matching the exact shape _mintUploadUrl generates (a
  // bare uuid plus one of the allowed extensions, nothing else) closes that
  // off entirely rather than trusting bucket semantics we don't control.
  // No `/` allowed in the filename portion — that's what actually blocks
  // traversal (a `..` segment needs a slash on either side of it to go
  // anywhere), not a specific naming scheme. Deliberately permissive on the
  // filename itself so this doesn't have to track _mintUploadUrl's exact
  // naming convention.
  const keyPattern = new RegExp(`^ingest/${ctx.tenantId}/[A-Za-z0-9._-]+$`)
  if (!keyPattern.test(input.r2Key)) {
    throw new ActionError('That upload does not belong to this family tree.')
  }
  await requireLivePerson(tx, input.personId)
  await assertRateLimit(`ingest:${ctx.user.id}`, DAILY_RECORDING_LIMIT, 24 * 60 * 60, ctx.tenantId)

  // No dedicated sourceRepo.create call existed to reuse when this task's
  // brief was written — it turned out one does (src/lib/db/repos/sources.ts,
  // confirmed via `grep -rn "sourceRepo" src/lib/db/repos/` before writing
  // this), so this goes through it rather than a raw tx.insert(source).
  const sourceRow = await sourceRepo.create(tx, {
    tenantId: ctx.tenantId, type: 'ORAL',
    title: `Audio recording, ${new Date().toISOString().slice(0, 10)}`,
    confidence: 'MEDIUM', createdBy: ctx.user.id,
  })

  const recording = await recordingRepo.create(tx, {
    tenantId: ctx.tenantId, personId: input.personId, sourceId: sourceRow.id,
    audioR2Key: input.r2Key, durationSeconds: null, createdBy: ctx.user.id,
  })

  // Detached on purpose — see src/lib/ingest/pipeline.ts's own header
  // comment. Not awaited: this action must return immediately so the
  // browser isn't holding a request open for the full transcribe+extract
  // duration. Goes through after() (detachIngestPipeline, above) so the
  // work actually survives past the response — see that function's comment.
  detachIngestPipeline(ctx.tenantId, recording.id)

  return { recordingId: recording.id }
}

export async function confirmRecordingAction(
  slug: string, input: ConfirmRecordingInput,
): Promise<ActionResult<{ recordingId: string }>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _confirmRecording(ctx, tx, input)))
}

// Test-only: proves confirmRecordingAction's actual wiring — session lookup,
// membership resolution, and the tenant-scoped transaction — end to end, the
// same way person.ts's _createPersonForToken and contacts.ts's
// _revealContactForToken prove it for their own actions. Chosen as the one
// ForToken export in this file (not retry/discard/resolve) because it is the
// only action here where the session identity that resolves is itself part
// of the result under test: the rate-limit key is `ingest:${ctx.user.id}`,
// so a wrongly-resolved session would silently rate-limit the wrong person
// rather than just producing a wrong-but-visible answer.
export async function _confirmRecordingForToken(
  token: string, slug: string, input: ConfirmRecordingInput,
): Promise<ActionResult<{ recordingId: string }>> {
  return wrapAction(() => _runInTenantForToken(token, slug, (tx, ctx) => _confirmRecording(ctx, tx, input)))
}

// ---- retryRecording ----

async function _retryRecording(ctx: MemberCtx, tx: TenantTx, recordingId: string): Promise<null> {
  const recording = await recordingRepo.get(tx, recordingId)
  if (!recording) throw new ActionError('Recording not found.')
  // Retry is offered only from the FAILED state (ReviewScreen's FailedState),
  // and only FAILED is safe to re-run: re-kicking a recording that is still
  // TRANSCRIBING/EXTRACTING races the in-flight pipeline, and re-kicking one
  // that already reached READY_FOR_REVIEW runs createMany a second time and
  // duplicates every ingest_suggestion row. Refused rather than no-op'd so a
  // stale tab gets told why nothing happened.
  if (recording.status !== 'FAILED') {
    throw new ActionError('This recording is not in a failed state, so there is nothing to retry.')
  }
  detachIngestPipeline(ctx.tenantId, recording.id)
  return null
}

export async function retryRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _retryRecording(ctx, tx, recordingId)))
}

// ---- discardRecording ----

async function _discardRecording(tx: TenantTx, recordingId: string): Promise<null> {
  await recordingRepo.markFailed(tx, recordingId, 'Discarded by reviewer.')
  return null
}

export async function discardRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, (tx) => _discardRecording(tx, recordingId)))
}

// ---- resolveSuggestion ----

export type ResolveSuggestionInput = {
  suggestionId: string
  personId: string
  decision: 'accept' | 'reject'
  editedPayload?: Record<string, unknown>
}

async function _resolveSuggestion(
  ctx: MemberCtx, tx: TenantTx, input: ResolveSuggestionInput,
): Promise<null> {
  await requireLivePerson(tx, input.personId)
  const suggestion = await ingestSuggestionRepo.get(tx, input.suggestionId)
  if (!suggestion) throw new ActionError('Suggestion not found.')

  // A stale tab, a double-click that outruns the card's own `disabled` (which
  // only guards one mount), or a replayed request would otherwise re-run
  // storyRepo.create/contactRepo.add and commit the same suggestion twice, or
  // silently flip an already-resolved outcome.
  if (suggestion.status !== 'PENDING') {
    throw new ActionError('This suggestion has already been reviewed.')
  }

  // Fetched before the decision branches, not inside the CONTACT one: it is
  // the only server-side link between the suggestion and the person it is
  // really about, and input.personId is client-supplied. Without this check a
  // caller could pair any live personId with any suggestionId and commit that
  // suggestion's content — decrypted, for CONTACT — onto an unrelated person,
  // with permission evaluated against the wrong person and a sourceId citing
  // a recording that was never about them.
  const recording = await recordingRepo.get(tx, suggestion.recordingId)
  if (!recording) throw new ActionError('Recording not found.')
  if (recording.personId !== input.personId) {
    throw new ActionError('That suggestion belongs to a different person.')
  }

  if (input.decision === 'reject') {
    await ingestSuggestionRepo.resolve(tx, suggestion.id, 'REJECTED', null, ctx.user.id)
    return null
  }

  const payload = input.editedPayload
    ?? await ingestSuggestionRepo.decryptedPayload(suggestion)

  if (suggestion.targetKind === 'STORY') {
    const p = payload as { prompt: string; title: string | null; bodyText: string; aboutYear: number | null; isUncertain: boolean }
    await storyRepo.create(tx, {
      tenantId: ctx.tenantId, subjectType: 'PERSON', subjectId: input.personId,
      prompt: p.prompt as StoryPrompt, title: p.title, bodyText: p.bodyText, aboutYear: p.aboutYear,
      isUncertain: p.isUncertain, authorUserId: null, createdBy: ctx.user.id,
      // The audio provenance this feature exists to wire up — Task 5 widened
      // StoryCreate to accept both for exactly this. There is no per-
      // suggestion transcript excerpt, so the whole recording's transcript is
      // the right value; one recording's audioR2Key landing on several story
      // rows (one per prompt an interview covers) is expected, per the spec's
      // §3 note that it is a plain text column, not a foreign key.
      audioR2Key: recording.audioR2Key, transcript: recording.transcript,
    })
  } else {
    const viewer = { userId: ctx.user.id, role: ctx.role, personId: ctx.linkedPersonId }
    if (!mayWriteContactsOn(input.personId, viewer)) {
      throw new ActionError('You do not have permission to add a contact detail for this person.')
    }
    // sourceId must be the recording's own source_id, not omitted — that is
    // what ties the resulting contact_method back to the audio it came from.
    // The recording is fetched above rather than carried on the suggestion:
    // ingest_suggestion has no source_id column of its own, only recording_id.
    const p = payload as { type: string; rawValue: string; visibility: string }
    await contactRepo.add(tx, {
      tenantId: ctx.tenantId, personId: input.personId, type: p.type as ContactMethod['type'],
      rawValue: p.rawValue, visibility: p.visibility as ContactMethod['visibility'], addedBy: ctx.user.id,
      sourceId: recording.sourceId,
    })
  }

  // editedPayload arrives from the review screen holding a DECRYPTED rawValue
  // for a CONTACT suggestion. It is not written through as-is:
  // ingestSuggestionRepo.resolve re-seals it against the stored row's own
  // targetKind, so resolved_payload never holds a plaintext contact value.
  await ingestSuggestionRepo.resolve(tx, suggestion.id, 'ACCEPTED', input.editedPayload ?? null, ctx.user.id)
  return null
}

export async function resolveSuggestionAction(
  slug: string, input: ResolveSuggestionInput,
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, (tx, ctx) => _resolveSuggestion(ctx, tx, input)))
}

// Test-only re-exports: the pure internals, driven directly with a
// hand-built ctx inside withTenant() in tests/actions-ingest.test.ts (same
// pattern src/lib/actions/person.ts and src/lib/actions/contacts.ts use for
// their own internals).
export {
  _mintUploadUrl, _confirmRecording, _retryRecording, _discardRecording, _resolveSuggestion,
}
