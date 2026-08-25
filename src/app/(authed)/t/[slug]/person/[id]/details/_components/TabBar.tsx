import Link from 'next/link'
import { personDetailsPath } from '@/lib/paths'
import styles from './TabBar.module.css'

export type TabKey = 'info' | 'personality' | 'stories' | 'contacts'

// One list, appended to when a tab is built — Project 4's Photos tab is an
// entry here, not markup edited in three places.
export const TABS: { key: TabKey; label: string }[] = [
  { key: 'info', label: 'Info' },
  { key: 'personality', label: 'Personality' },
  { key: 'stories', label: 'Stories' },
  { key: 'contacts', label: 'Contacts' },
]

// A <nav> of links, not the ARIA tab pattern. These ARE links to distinct
// URLs; the WAI tab pattern wants roving arrow-key focus and aria-selected on
// elements that are not links, and telling a screen reader "tab" while the
// thing behaves as navigation is worse than describing it accurately.
export function TabBar({ slug, personId, active, counts }: {
  slug: string
  personId: string
  active: TabKey
  counts: Record<TabKey, number | null>
}) {
  return (
    <nav className={styles.bar} aria-label="Sections">
      {TABS.map(({ key, label }) => (
        <Link
          key={key}
          href={personDetailsPath(slug, personId, key)}
          className={key === active ? `${styles.tab} ${styles.active}` : styles.tab}
          aria-current={key === active ? 'page' : undefined}
        >
          {label}
          {counts[key] !== null && <span className={styles.count}>{counts[key]}</span>}
        </Link>
      ))}
    </nav>
  )
}
