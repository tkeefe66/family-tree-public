'use client'

import type { MouseEvent } from 'react'
import { Button } from './Button'

/** Closes the <details> disclosure this form sits inside. Every inline
 *  add/edit form in this app opens inside a native <details> (InfoPanel,
 *  ContactsPanel, MemoriesPanel) — so "cancel" is exactly collapsing that
 *  disclosure back down. Plain button, not wired to the Server Action: there
 *  is nothing to submit, only a DOM state to unwind. */
export function CancelButton() {
  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    event.currentTarget.closest('details')?.removeAttribute('open')
  }

  return (
    <Button type="button" variant="quiet" size="inline" onClick={handleClick}>
      Cancel
    </Button>
  )
}
