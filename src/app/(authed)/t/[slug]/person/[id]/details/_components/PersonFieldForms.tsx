'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { submitGender, submitNotes, type DetailsFormState } from './actions'
import { GENDER_CHOICES, GENDER_LABEL } from '../../../labels'
import formStyles from '../../../../../../authed.module.css'

const initialState: DetailsFormState = { error: null }

/** Gender and Notes are person COLUMNS rather than events, so neither had a
 *  row on this page and neither could be corrected after the person was
 *  created — despite updatePersonAction having supported both the whole time.
 *  Two small forms rather than one combined editor, because they sit in
 *  different groups and a person changing a spelling in Notes should not be
 *  re-submitting a gender at the same time. */

export function GenderForm(
  { slug, personId, current }: { slug: string; personId: string; current: string },
) {
  const [state, formAction, pending] = useActionState(submitGender.bind(null, slug), initialState)

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />
      <Field label="Gender">
        <select name="sex" defaultValue={current}>
          {GENDER_CHOICES.map((g) => (
            <option key={g} value={g}>{GENDER_LABEL[g]}</option>
          ))}
          {/* 'U' is the stored default for a person created without one and
              is deliberately not in GENDER_CHOICES — offering "Unknown" as a
              pick invites it as an answer. It stays selectable only when it is
              already what is recorded, so opening this form does not silently
              re-file someone as female by being first in the list. */}
          {!GENDER_CHOICES.includes(current as never) && (
            <option value={current}>Not recorded</option>
          )}
        </select>
      </Field>
      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save gender'}
        </Button>
        <CancelButton />
      </div>
      {state.error && <p className={formStyles.error} role="alert">{state.error}</p>}
    </form>
  )
}

export function NotesForm(
  { slug, personId, current }: { slug: string; personId: string; current: string },
) {
  const [state, formAction, pending] = useActionState(submitNotes.bind(null, slug), initialState)

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />
      <Field label="Notes">
        <textarea
          name="notes"
          rows={5}
          defaultValue={current}
          placeholder="Anything that doesn't fit the fields above."
        />
      </Field>
      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save notes'}
        </Button>
        <CancelButton />
      </div>
      {state.error && <p className={formStyles.error} role="alert">{state.error}</p>}
    </form>
  )
}
