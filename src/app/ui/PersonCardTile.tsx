import Link from 'next/link'
import type { PersonCard } from '@/lib/db/queries/profile'
import styles from './PersonCardTile.module.css'

type PersonCardTileProps = {
  card: PersonCard
  href: string
  emphasis?: boolean
  /** Chart use. The tree layout assigns coordinates from known card
   * dimensions before anything renders, so in the chart the box cannot grow to
   * fit its text. Long names clamp to two lines; the full text stays in the
   * DOM and in `title`, so nothing is lost to a screen reader or to
   * find-in-page. Off everywhere else, where tiles still size to content. */
  fixed?: boolean
  /** id of an element carrying this person's relationship sentence, for the
   * chart's screen-reader structure. */
  describedBy?: string
}

// First letter of the first and last name — "Margaret Keefe" -> "MK". There
// is no photo storage yet (see design_handoff README, "Assets"), so this is
// the only avatar content the card can show.
function initialsFor(displayName: string): string {
  const parts = displayName.trim().split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (first + last).toUpperCase()
}

// The tappable person tile used across the focus tree view and lists.
// `emphasis` marks the one card that matters most on a screen (e.g. the
// focus person) — a stronger border and tinted background, not a second
// color.
export function PersonCardTile({
  card, href, emphasis, fixed, describedBy,
}: PersonCardTileProps) {
  const classes = [styles.tile, emphasis && styles.emphasis, fixed && styles.fixed]
    .filter(Boolean).join(' ')
  return (
    <Link href={href} className={classes} aria-describedby={describedBy}>
      <span className={styles.avatar} aria-hidden="true">
        {initialsFor(card.displayName)}
      </span>
      <span className={styles.info}>
        <span className={styles.name} title={fixed ? card.displayName : undefined}>
          {card.displayName}
        </span>
        {card.lifespan && <span className={styles.lifespan}>{card.lifespan}</span>}
      </span>
    </Link>
  )
}
