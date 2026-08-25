import { PageHeader } from '@/app/ui/PageHeader'
import { recentAuditEntries } from '@/lib/admin/audit'
import { requirePlatformAdmin } from '@/lib/auth/current'
import styles from '../../admin.module.css'

export default async function AdminAuditPage() {
  await requirePlatformAdmin()
  const entries = await recentAuditEntries()

  return (
    <div>
      <PageHeader title="Audit log" />
      <table className={styles.table}>
        <thead>
          <tr>
            <th>When</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Target tenant</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{e.at.toISOString()}</td>
              <td>{e.actorId}</td>
              <td>{e.action}</td>
              <td>{e.targetTenantId ?? '—'}</td>
              <td>{e.detail ? JSON.stringify(e.detail) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
