'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { submitMarriedName, type MarriedNameFormState } from './actions'
import formStyles from '../../../../../../authed.module.css'

const initialState: MarriedNameFormState = { error: null }

// Deliberately small, per the brief: a pre-filled shortcut for the one
// common case (first name carries over, surname becomes the spouse's), not
// a replacement for the Names section's general Add Name form — that one
// still covers every other name type, middle/suffix, and the preferred
// toggle. Both fields stay editable: pre-filled is a starting point, not an
// assumption about what actually happened.
export function MarriedNameForm({
  slug, personId, given, surname,
}: {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  personId: string
  given: string
  surname: string
}) {
  const [state, formAction, pending] = useActionState(submitMarriedName.bind(null, slug), initialState)

  return (
    // Turn 10b: the fields and submit sit inside their own bordered card,
    // same border/radius as authed.module.css's other cards (e.g. Account's
    // .card) — this form is otherwise the whole page, so the mock still
    // frames it rather than letting the fields float directly under the title.
    <div className={formStyles.card}>
      <form action={formAction} className={formStyles.form}>
        <input type="hidden" name="personId" value={personId} />

        <Field label="First name">
          <input name="given" type="text" defaultValue={given} required autoComplete="given-name" />
        </Field>

        <Field label="New last name">
          <input name="surname" type="text" defaultValue={surname} autoComplete="family-name" />
        </Field>

        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save married name'}
        </Button>

        {state.error && (
          <p className={formStyles.error} role="alert">
            {state.error}
          </p>
        )}
      </form>
    </div>
  )
}
