'use client'

import { useActionState } from 'react'
import { Button } from '@/app/ui/Button'
import { submitChangeRole, type ChangeRoleFormState } from './actions'
import formStyles from '../../../../authed.module.css'

const initialState: ChangeRoleFormState = { error: null }

// Promote or demote. Curators administer the tree — invites, activity, and this
// screen — so this is the control that lets a tree hand over without issuing a
// new invite to do it.
export function ChangeRoleButton({
  slug, userId, displayName, currentRole,
}: {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  userId: string
  displayName: string
  currentRole: 'CURATOR' | 'MEMBER'
}) {
  const [state, formAction, pending] = useActionState(submitChangeRole.bind(null, slug), initialState)
  const next = currentRole === 'CURATOR' ? 'MEMBER' : 'CURATOR'

  return (
    <form action={formAction}>
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="role" value={next} />
      <Button type="submit" variant="quiet" size="inline" disabled={pending}>
        {pending
          ? 'Saving…'
          : next === 'CURATOR' ? 'Make curator' : 'Make member'}
      </Button>
      <span className={formStyles.srOnly}>
        {next === 'CURATOR'
          ? `Give ${displayName} curator access`
          : `Remove ${displayName}'s curator access`}
      </span>
      {state.error && (
        <p className={formStyles.error} role="alert">{state.error}</p>
      )}
    </form>
  )
}
