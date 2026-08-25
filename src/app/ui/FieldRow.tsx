import type { ReactNode } from 'react'
import styles from './FieldRow.module.css'

// Two fields side by side on desktop, stacked below 900px — the app's only
// desktop breakpoint, shared with the tree pages. Presentational only: the
// Fields inside keep their own labels, hints, ids and aria wiring, so this
// wrapper is invisible to everything except layout.
//
// Takes `children` rather than two named props. The grid is fixed at two
// columns on desktop (`grid-template-columns: 1fr 1fr`), so exactly two
// children are supported — a third would wrap alone onto its own row.
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className={styles.row}>{children}</div>
}
