'use server'
import { revalidatePath } from 'next/cache'
import { resolveSuggestionAction, retryRecordingAction, discardRecordingAction } from '@/lib/actions/ingest'
import { recordingReviewPath, personDetailsPath } from '@/lib/paths'

export async function resolve(
  slug: string, personId: string, recordingId: string,
  input: { suggestionId: string; decision: 'accept' | 'reject'; editedPayload?: Record<string, unknown> },
) {
  const result = await resolveSuggestionAction(slug, { ...input, personId })
  if (result.ok) revalidatePath(recordingReviewPath(slug, personId, recordingId))
  return result
}

export async function retry(slug: string, personId: string, recordingId: string) {
  const result = await retryRecordingAction(slug, recordingId)
  if (result.ok) revalidatePath(recordingReviewPath(slug, personId, recordingId))
  return result
}

export async function discard(slug: string, personId: string, recordingId: string) {
  const result = await discardRecordingAction(slug, recordingId)
  if (result.ok) revalidatePath(personDetailsPath(slug, personId))
  return result
}
