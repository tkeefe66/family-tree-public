'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { submitAccept, type AcceptState } from './actions'
import styles from '../page.module.css'

const initialState: AcceptState = { error: null }

// A real <form>, not a link: accepting must be a POST. The token is carried
// through in a hidden field so the accept round-trip never depends on the
// query string surviving (or on the GET that read it having done any work).
export function AcceptForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(submitAccept, initialState)

  return (
    <form action={formAction} className={styles.form}>
      <input type="hidden" name="token" value={token} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Joining…' : 'Accept and join'}
      </Button>
      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
