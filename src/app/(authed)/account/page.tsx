import Link from 'next/link'
import { requireUser } from '@/lib/auth/current'
import { SetPasswordForm } from './SetPasswordForm'
import { PageHeader } from '@/app/ui/PageHeader'
import { Button } from '@/app/ui/Button'
import { adminPath } from '@/lib/paths'
import styles from '../authed.module.css'

// This page renders its own <main className={styles.main}>. The (authed)
// layout is a bare shell — it cannot wrap {children} in `.main` without also
// wrapping the tenant header that arrives inside {children} from
// t/[slug]/layout.tsx, which would clamp a full-bleed header to 42rem. Tenant
// pages get their <main> from t/[slug]/layout.tsx; this route is outside that
// layout, so it supplies its own.
export default async function AccountPage() {
  const user = await requireUser()

  return (
    <main className={styles.main}>
      <PageHeader title="Account" back="/app" />
      <div className={styles.card}>
        <h2>{user.email}</h2>
        <p>Password sign-in is optional — magic link and Google remain available regardless.</p>
        {/* A boolean, never user.passwordHash itself: props to a client component
            are serialised into the RSC payload and sent to the browser. The form
            only needs to know whether to ask for the current password. */}
        <SetPasswordForm hasPassword={user.passwordHash !== null} />
      </div>
      <div className={styles.card}>
        <h2>Sessions</h2>
        <p>Sign out of every device where this account is currently signed in.</p>
        <form action="/api/auth/signout-all" method="POST">
          <Button type="submit" variant="danger">
            Sign out everywhere
          </Button>
        </form>
      </div>
      {user.platformAdmin && (
        <div className={styles.card}>
          <h2>Platform admin</h2>
          <p>You have platform-operator access across every tenant.</p>
          <Link href={adminPath()}>Open admin panel</Link>
        </div>
      )}
    </main>
  )
}
