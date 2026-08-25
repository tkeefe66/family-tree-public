import { notFound } from 'next/navigation'
import { requireUser, activeMembership, tenantAllowsOpenInvites } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getPersonBundle, displayNameFor } from '@/lib/db/queries/profile'
import { PageHeader } from '@/app/ui/PageHeader'
import { personPath } from '@/lib/paths'
import { InviteForm } from './_components/InviteForm'
import styles from '../../../../../authed.module.css'

// The name resolution here is presentation only — it exists so the page can
// say who the invite is for. The person's real existence, tenancy and
// liveness are re-checked server-side by _sendInvite when the form is
// submitted; a 404 here is a courtesy, not the boundary.
export default async function InvitePersonPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>
}) {
  const user = await requireUser()
  const { slug, id } = await params
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  const bundle = await withTenant(membership.tenantId, (tx) => getPersonBundle(tx, id))
  if (!bundle) notFound()

  const personName = displayNameFor(bundle.names)

  const allowOpenLink = await tenantAllowsOpenInvites(membership.tenantId)

  return (
    <div>
      <PageHeader title={`Invite ${personName}`} back={personPath(slug, id)} />
      <div className={styles.card}>
        <p>
          Whoever opens the invite link joins {membership.tenantName} as {personName}, so it must
          reach them and nobody else. We can email it for you, or hand you the link to text
          or send yourself.
        </p>
        <InviteForm
          slug={slug}
          personId={id}
          personName={personName}
          tenantName={membership.tenantName}
          inviterName={user.displayName ?? 'A relative'}
          allowOpenLink={allowOpenLink}
        />
      </div>
    </div>
  )
}
