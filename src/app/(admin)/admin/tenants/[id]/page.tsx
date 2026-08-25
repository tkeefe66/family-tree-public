import { notFound } from 'next/navigation'
import { PageHeader } from '@/app/ui/PageHeader'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { tenantDetail } from '@/lib/admin/fleet'
import { adminPath, adminUserPath } from '@/lib/paths'
import Link from 'next/link'
import { toggleTenantStatusAction } from './_actions'

export default async function AdminTenantPage(
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requirePlatformAdmin()
  const { id } = await params
  const detail = await tenantDetail(admin.id, id)
  if (!detail) notFound()

  return (
    <div>
      <PageHeader title={detail.tenant.name} back={adminPath()} />
      <p>Slug: {detail.tenant.slug}</p>
      <p>Status: {detail.tenant.status}</p>
      <form action={toggleTenantStatusAction.bind(null, id, detail.tenant.status)}>
        <button type="submit">
          {detail.tenant.status === 'ACTIVE' ? 'Suspend this tenant' : 'Reactivate this tenant'}
        </button>
      </form>
      <p>Legacy open invites: {String(detail.tenant.legacyOpenInvites)}</p>
      <table>
        <thead><tr><th>Member</th><th>Role</th><th>Joined</th></tr></thead>
        <tbody>
          {detail.members.map((m) => (
            <tr key={m.userId}>
              <td><Link href={adminUserPath(m.userId)}>{m.displayName}</Link></td>
              <td>{m.role}</td>
              <td>{m.joinedAt.toISOString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
