'use client'

import { useActionState, type FormEvent } from 'react'
import { Button } from '@/app/ui/Button'
import { submitRemoveMember, type RemoveMemberFormState } from './actions'
import formStyles from '../../../../authed.module.css'

const initialState: RemoveMemberFormState = { error: null }

// Ends someone's access to this tree. Unlike removing a person, this is NOT a
// soft delete and NOT undoable from Activity — the membership row is deleted
// outright — so the confirm names who and says so.
export function RemoveMemberButton({
  slug, userId, displayName,
}: {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  userId: string
  displayName: string
}) {
  const [state, formAction, pending] = useActionState(submitRemoveMember.bind(null, slug), initialState)

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    const ok = window.confirm(
      `Remove ${displayName}'s access to this family tree? `
      + 'They will keep their place in the tree, but will no longer be able to sign in to it. '
      + 'This cannot be undone — they would need a new invite.',
    )
    if (!ok) e.preventDefault()
  }

  return (
    <form action={formAction} onSubmit={handleSubmit}>
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" variant="danger" size="inline" disabled={pending}>
        {pending ? 'Removing…' : 'Remove access'}
      </Button>
      {state.error && (
        <p className={formStyles.error} role="alert">{state.error}</p>
      )}
    </form>
  )
}
