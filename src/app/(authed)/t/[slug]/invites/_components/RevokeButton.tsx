'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { submitRevoke, type RevokeFormState } from './actions'
import styles from './RevokeButton.module.css'

const initialState: RevokeFormState = { error: null }

// Only ever handed an invite id — never a ListedInvite. That row type is
// `Invite & {...}`, so it carries tokenHash and revokedBy; passing one whole
// into a client component would serialize an invite's secret material into
// the RSC payload the browser receives.
export function RevokeButton({ slug, inviteId }: { slug: string; inviteId: string }) {
  const [state, formAction, pending] = useActionState(submitRevoke.bind(null, slug), initialState)

  return (
    <form action={formAction} className={styles.form}>
      <input type="hidden" name="inviteId" value={inviteId} />
      <Button type="submit" variant="quiet" size="inline" disabled={pending}>
        {pending ? 'Cancelling…' : 'Cancel'}
      </Button>
      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
