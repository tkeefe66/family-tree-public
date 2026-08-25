import type { ComponentPropsWithoutRef } from 'react'
import styles from './Checkbox.module.css'

// A custom 24x24 box standing in for the browser's own checkbox appearance —
// this app draws every other control itself (Button, the segmented radios in
// RelativeForm.module.css), so the bare native checkbox was the one
// unstyled holdout. The <input> stays in the DOM, visually hidden but still
// the thing that's focused, tabbed to and submitted; .box's :has() reads its
// checked/disabled/focus-visible state to draw the box, the same technique
// the segmented control already uses for its own hidden radios.
export function Checkbox(props: Omit<ComponentPropsWithoutRef<'input'>, 'type'>) {
  return (
    <span className={styles.box}>
      <input type="checkbox" className={styles.input} {...props} />
      <svg
        className={styles.check} width="16" height="16" viewBox="0 0 24 24"
        aria-hidden="true" focusable="false"
      >
        <path d="M5 13l4 4 10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </svg>
    </span>
  )
}
