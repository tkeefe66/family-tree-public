import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { PageHeader } from '@/app/ui/PageHeader'
import { personDetailsPath } from '@/lib/paths'
import { ReviewScreen } from './ReviewScreen'

export default async function ReviewPage({
  params,
}: {
  params: Promise<{ slug: string; id: string; recordingId: string }>
}) {
  const user = await requireUser()
  const { slug, id, recordingId } = await params
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  const { recording, suggestions } = await withTenant(membership.tenantId, async (tx) => {
    const rec = await recordingRepo.get(tx, recordingId)
    if (!rec || rec.personId !== id) return { recording: undefined, suggestions: [] }
    const rows = await ingestSuggestionRepo.listForRecording(tx, recordingId)
    const decrypted = await Promise.all(rows.map(async (r) => ({
      id: r.id, targetKind: r.targetKind, status: r.status, confidence: r.confidence,
      payload: await ingestSuggestionRepo.decryptedPayload(r),
    })))
    return { recording: rec, suggestions: decrypted }
  })

  if (!recording) notFound()

  return (
    <div>
      <PageHeader title="Review recording" back={personDetailsPath(slug, id)} />
      <ReviewScreen slug={slug} personId={id} recording={recording} suggestions={suggestions} />
    </div>
  )
}
