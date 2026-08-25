import Link from 'next/link'
import { EmptyState } from '@/app/ui/EmptyState'
import styles from './not-found.module.css'

/**
 * Reached two ways: an unmatched URL, and an explicit notFound() call. The second
 * is the one that already existed and had no page — `app/activity/page.tsx` calls
 * notFound() when the reader is not a curator, deliberately refusing to confirm
 * that the route exists at all.
 *
 * The wording follows that intent. "Not found" rather than "not allowed": telling
 * a member that Activity exists but is closed to them is a different statement
 * from the one that route chose to make, and this page must not contradict it.
 *
 * A Server Component, unlike error.tsx — not-found has no error to receive and no
 * retry to offer.
 */
export default function NotFound() {
  return (
    <main className={styles.main}>
      <EmptyState
        title="Not found"
        body="That page does not exist, or is not available to you."
        action={<Link href="/tree" className={styles.link}>Back to the tree</Link>}
      />
    </main>
  )
}
