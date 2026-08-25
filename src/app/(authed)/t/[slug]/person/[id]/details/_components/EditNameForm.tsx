'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { submitEditName, type DetailsFormState } from './actions'
import { NAME_TYPE_ORDER, NAME_TYPE_LABEL } from '../labels'
import formStyles from '../../../../../../authed.module.css'

const initialState: DetailsFormState = { error: null }

/** Corrects the name it sits under. AddNameForm records a DIFFERENT name for
 *  the same person; this rewrites one that is already there.
 *
 *  No "make this the preferred name" checkbox: which name is shown first is
 *  MakePreferredButton's job, and it carries the sibling-demotion that keeps
 *  "at most one preferred" true. Offering it here as a field would give two
 *  controls for one invariant.
 *
 *  No remount-on-success key, unlike AddNameForm. That form clears itself so
 *  the next name can be typed; this one should keep showing what was just
 *  saved. The disclosure in InfoPanel is keyed on the seed values instead, so
 *  a server-side change remounts it with fresh defaults — the same mechanism
 *  EditFactForm relies on. */
export function EditNameForm({
  slug, personId, nameId, type, given, middle, surname, suffix,
}: {
  slug: string
  personId: string
  nameId: string
  type: string
  given: string
  middle: string
  surname: string
  suffix: string
}) {
  const [state, formAction, pending] = useActionState(submitEditName.bind(null, slug), initialState)

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="nameId" value={nameId} />

      <Field label="Name type">
        <select name="type" defaultValue={type}>
          {NAME_TYPE_ORDER.map((t) => (
            <option key={t} value={t}>{NAME_TYPE_LABEL[t]}</option>
          ))}
        </select>
      </Field>

      <Field label="First name">
        <input name="given" type="text" required defaultValue={given} autoComplete="given-name" />
      </Field>

      <Field label="Middle name">
        <input name="middle" type="text" defaultValue={middle} autoComplete="additional-name" />
      </Field>

      <Field label="Last name">
        <input name="surname" type="text" defaultValue={surname} autoComplete="family-name" />
      </Field>

      <Field label="Suffix">
        <input name="suffix" type="text" defaultValue={suffix} autoComplete="honorific-suffix" />
      </Field>

      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save name'}
        </Button>
        <CancelButton />
      </div>

      {state.error && (
        <p className={formStyles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
