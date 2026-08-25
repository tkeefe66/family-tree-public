'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { submitMakePreferred, type DetailsFormState } from './actions'
import styles from './MakePreferredButton.module.css'

const initialState: DetailsFormState = { error: null }

// A single-purpose button, not a form field: promotes one existing name to
// preferred. Never destroys the names it displaces — they just lose the
// "Preferred" badge (setPreferredNameAction clears is_preferred on the
// others, it doesn't delete them).
export function MakePreferredButton(
  { slug, personId, nameId }: { slug: string; personId: string; nameId: string },
) {
  const [state, formAction, pending] = useActionState(submitMakePreferred.bind(null, slug), initialState)

  return (
    <form action={formAction}>
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="nameId" value={nameId} />
      {/* Tier 3 (32px) — named explicitly in turn 4a's control guide as a row
          action: it sits beside the name it promotes, inside a row a finger
          is already aiming at, never a screen's primary next step. */}
      <Button type="submit" variant="quiet" size="row" disabled={pending}>
        {pending ? 'Saving…' : 'Make preferred'}
      </Button>
      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
