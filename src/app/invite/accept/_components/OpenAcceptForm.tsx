'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { startOpenAccept, completeOpenAccept, type AcceptState } from './actions'
import styles from '../page.module.css'

const initialState: AcceptState = { error: null }

/**
 * The accept control for an OPEN invite — one carrying no address.
 *
 * Two states, chosen by the server and passed in rather than detected here: a
 * signed-out visitor is sent to sign in first, a signed-in one joins directly.
 * `signedIn` comes from the page's own session read, because a client
 * component cannot see an httpOnly session cookie and must not guess.
 *
 * Both branches POST. Neither is a link, for the same reason AcceptForm is a
 * form: consuming an invite on a GET would let a prefetch or a mail client's
 * link preview do it.
 */
export function OpenAcceptForm({
  token, personName, signedIn, userLabel,
}: {
  token: string
  personName: string
  signedIn: boolean
  userLabel: string | null
}) {
  const action = signedIn ? completeOpenAccept : startOpenAccept
  const [state, formAction, pending] = useActionState(action, initialState)

  return (
    <form action={formAction} className={styles.form}>
      <input type="hidden" name="token" value={token} />
      {signedIn ? (
        <>
          <p className={styles.notice}>
            You are signed in as {userLabel}. Joining will link this account to {personName}.
          </p>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? 'Joining…' : `Join as ${personName}`}
          </Button>
        </>
      ) : (
        <>
          <p className={styles.notice}>
            This link is not tied to an email address, so sign in first — whichever account
            you use becomes {personName} in the tree.
          </p>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? 'One moment…' : 'Sign in to join'}
          </Button>
        </>
      )}
      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
