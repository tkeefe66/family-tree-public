import { notFound } from 'next/navigation'
import { PageHeader } from '@/app/ui/PageHeader'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { userDetail } from '@/lib/admin/fleet'
import { adminPath, adminTenantPath } from '@/lib/paths'
import Link from 'next/link'
import { forceSignOutAction } from './_actions'

export default async function AdminUserPage(
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await requirePlatformAdmin()
  const { id } = await params
  const detail = await userDetail(admin.id, id)
  if (!detail) notFound()

  return (
    <div>
      <PageHeader title={detail.user.displayName} back={adminPath()} />
      <p>Email: {detail.user.email}</p>
      <p>Platform admin: {String(detail.user.platformAdmin)}</p>
      <form action={forceSignOutAction.bind(null, id)}>
        <button type="submit">Force sign-out</button>
      </form>
      <table>
        <thead><tr><th>Tree</th><th>Role</th></tr></thead>
        <tbody>
          {detail.memberships.map((m) => (
            <tr key={m.tenantId}>
              <td><Link href={adminTenantPath(m.tenantId)}>{m.tenantName}</Link></td>
              <td>{m.role}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
