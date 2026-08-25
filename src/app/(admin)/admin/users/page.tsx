import Link from 'next/link'
import { PageHeader } from '@/app/ui/PageHeader'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { userList } from '@/lib/admin/fleet'
import { adminUserPath } from '@/lib/paths'
import styles from '../../admin.module.css'

export default async function AdminUsersPage() {
  const admin = await requirePlatformAdmin()
  const users = await userList(admin.id)

  return (
    <div>
      <PageHeader title="Users" />
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Email</th><th>Name</th><th>Platform admin</th>
            <th>Email verified</th><th>Trees</th><th>Created</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td><Link href={adminUserPath(u.id)}>{u.email}</Link></td>
              <td>{u.displayName}</td>
              <td>{String(u.platformAdmin)}</td>
              <td>{String(u.emailVerified)}</td>
              <td>{u.tenantNames.join(', ') || '—'}</td>
              <td>{u.createdAt.toISOString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
