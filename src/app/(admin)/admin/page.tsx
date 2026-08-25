import Link from 'next/link'
import { PageHeader } from '@/app/ui/PageHeader'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { fleetStats } from '@/lib/admin/fleet'
import { adminTenantPath } from '@/lib/paths'
import styles from '../admin.module.css'

export default async function AdminPage() {
  const admin = await requirePlatformAdmin()
  const stats = await fleetStats(admin.id)

  return (
    <div>
      <PageHeader title="Tenants" />
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Name</th><th>Slug</th><th>Status</th><th>Members</th>
            <th>People</th><th>Unions</th><th>Legacy open invites</th><th>Created</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => (
            <tr key={s.id}>
              <td><Link href={adminTenantPath(s.id)}>{s.name}</Link></td>
              <td>{s.slug}</td>
              <td>{s.status}</td>
              <td>{s.memberCount}</td>
              <td>{s.people}</td>
              <td>{s.unions}</td>
              <td>{String(s.legacyOpenInvites)}</td>
              <td>{s.createdAt.toISOString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
