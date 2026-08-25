import type { ReactNode } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser, activeMembership, membershipsFor } from '@/lib/auth/current'
import { Button } from '@/app/ui/Button'
import { treePath, activityPath, membersPath, invitesPath } from '@/lib/paths'
import { TreeSwitcher } from './_components/TreeSwitcher'
import styles from '../../authed.module.css'

// The first layout in the tree that knows which tree it is. Everything above
// it (the (authed) group, the root layout) wraps tenant-less routes too.
//
// This guard is NOT the pages' guard, and the duplication below is deliberate.
// An App Router layout cannot hand its resolved membership down to the page it
// wraps — there is no props channel between them — and a layout that 404s does
// not stop the page underneath from running its own data fetch. So every page
// resolves the membership again for itself. Deleting either copy leaves a real
// hole: without this one the header renders for a tree the reader is not in;
// without the page's, the page reads data it was never authorised for.
export default async function TenantLayout(
  { children, params }: { children: ReactNode; params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const user = await requireUser()
  // Independent reads of the same user, so run them together rather than
  // paying two round trips in series: activeMembership needs the slug too,
  // membershipsFor doesn't, but neither depends on the other's result.
  const [membership, memberships] = await Promise.all([
    activeMembership(user.id, slug),
    membershipsFor(user.id),
  ])
  if (!membership) notFound()

  // Activity is the tree's audit log with an Undo beside it — a curator's tool.
  // Hiding the link is only tidiness; the route refuses the role itself,
  // because a nav that omits a link is not a guard.
  const isCurator = membership.role === 'CURATOR'

  return (
    <>
      <header className={styles.header}>
        {memberships.length < 2
          ? <span className={styles.tenantName}>{membership.tenantName}</span>
          : <TreeSwitcher memberships={memberships} current={slug} />}
        <nav className={styles.nav}>
          <Link href={treePath(slug)}>Tree</Link>
          {isCurator && <Link href={activityPath(slug)}>Activity</Link>}
          <Link href={membersPath(slug)}>Members</Link>
          <Link href={invitesPath(slug)}>Invites</Link>
          <Link href="/account">Account</Link>
        </nav>
        <form action="/api/auth/signout" method="POST" className={styles.signOutForm}>
          {/* Tier 3: an affordance beside a row of nav links a finger is
              already aiming at, not a screen's primary next step — README's
              own example of the row tier. */}
          <Button type="submit" variant="quiet" size="row">Sign out</Button>
        </form>
      </header>
      {/* <main> lives here rather than in the (authed) layout above, so that
          `.main`'s 42rem column constrains the PAGE and not the header — the
          two are siblings inside `.shell`, which is what lets the header's
          border-bottom run the full width of the window. */}
      <main className={styles.main}>{children}</main>
    </>
  )
}
