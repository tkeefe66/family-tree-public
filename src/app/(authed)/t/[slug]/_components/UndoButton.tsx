'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { submitUndo, type UndoFormState } from './undo-actions'
import styles from './UndoButton.module.css'

const initialState: UndoFormState = { error: null }

type UndoButtonProps = {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  revisionId: string
  /** Path to revalidate after a successful undo — the page the row is rendered on. */
  returnPath: string
  label?: string
  /** The record this revision describes no longer exists, so there is nothing
   *  to undo onto. The entry stays — it is true history — but a button that can
   *  only fail is worse than no button. */
  unavailable?: boolean
}

// One revision, one button: "Undo" restores the field's prior value as a
// brand-new revision (never deletes history — see undoRevisionAction). Used
// both for ordinary history rows and for the "this person was removed"
// banner, where `label` reads "Undo removal" instead of the bare default.
export function UndoButton({
  slug, revisionId, returnPath, label = 'Undo', unavailable = false,
}: UndoButtonProps) {
  const [state, formAction, pending] = useActionState(submitUndo.bind(null, slug), initialState)

  return (
    <form action={formAction} className={styles.form}>
      <input type="hidden" name="revisionId" value={revisionId} />
      <input type="hidden" name="returnPath" value={returnPath} />
      {/* Tier 3 (32px, row action) — the design system names "Undo" as its
          canonical example: a table-row/banner affordance a finger is
          already aiming at, never a screen's primary next step. */}
      <Button type="submit" variant="quiet" size="row" disabled={pending || unavailable}>
        {pending ? 'Undoing…' : unavailable ? 'Gone' : label}
      </Button>
      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
