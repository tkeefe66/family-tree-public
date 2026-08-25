import type { ReactNode } from 'react'
import Link from 'next/link'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { adminPath, adminUsersPath, adminAuditPath } from '@/lib/paths'
import styles from './admin.module.css'

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requirePlatformAdmin()
  return (
    <div>
      <nav className={styles.nav}>
        <Link href={adminPath()}>Tenants</Link>
        <Link href={adminUsersPath()}>Users</Link>
        <Link href={adminAuditPath()}>Audit</Link>
      </nav>
      {children}
    </div>
  )
}
