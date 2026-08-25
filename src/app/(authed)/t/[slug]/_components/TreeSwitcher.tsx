import Link from 'next/link'
import type { Membership } from '@/lib/auth/current'
import { treePath } from '@/lib/paths'
import styles from './TreeSwitcher.module.css'

/** A list of links. Deliberately not a state change: no cookie, no session
 *  column, nothing that can go stale or disagree with the URL. Two tabs on two
 *  trees is fine, and is what putting the tenant in the path buys — each tab's
 *  address bar IS its own source of truth for which tree it is looking at, so
 *  there is nothing here to keep in sync across them.
 *
 *  Always lands on that tree's /tree route rather than trying to preserve the
 *  current page (e.g. staying on /members when switching). The other tree's
 *  membership can have a different role, and carrying a details/invite/union
 *  sub-path across trees risks landing on a page that 404s (wrong id) or that
 *  a MEMBER can't reach (curator-only route) in the tree just switched to. The
 *  tree view is the one page every membership, of either role, can always
 *  reach.
 *
 *  A break-glass grant (see the admin panel spec) appears here as an ordinary
 *  entry with its expiry shown. Nothing here is admin-aware. */
export function TreeSwitcher(
  { memberships, current }: { memberships: Membership[]; current: string },
) {
  // One choice is not a choice. Render the name, as before — the caller falls
  // back to the plain <span> it already had.
  if (memberships.length < 2) return null

  return (
    <nav aria-label="Switch family tree" className={styles.switcher}>
      <ul className={styles.list}>
        {memberships.map((m) => (
          <li key={m.tenantId}>
            {m.slug === current
              ? <span aria-current="page" className={styles.current}>{m.tenantName}</span>
              : <Link href={treePath(m.slug)}>{m.tenantName}</Link>}
          </li>
        ))}
      </ul>
    </nav>
  )
}
