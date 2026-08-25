'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { Checkbox } from '@/app/ui/Checkbox'
import { submitAddName, type DetailsFormState } from './actions'
import { NAME_TYPE_ORDER, NAME_TYPE_LABEL } from '../labels'
import formStyles from '../../../../../../authed.module.css'
import panelStyles from './panels.module.css'

const initialState: DetailsFormState = { error: null }

// Adds a new name variant — never replaces one. This is the same
// assertion-preference pattern as Facts: "Make this the preferred name"
// only decides which name is shown first elsewhere in the app, it never
// removes the others (see nameRepo.add / setPreferredName).
export function AddNameForm({ slug, personId }: { slug: string; personId: string }) {
  const [state, formAction, pending] = useActionState(submitAddName.bind(null, slug), initialState)

  // Same fix as AddFactForm: uncontrolled fields + a persisted component
  // instance across the Server Action's re-render means a successful save
  // would otherwise leave the typed values sitting in the form. Remount on
  // success (see AddFactForm's fuller comment) so the form is blank and
  // ready for the next name.
  const [formKey, setFormKey] = useState(0)
  const wasPending = useRef(false)
  useEffect(() => {
    if (wasPending.current && !pending && !state.error) setFormKey((k) => k + 1)
    wasPending.current = pending
  }, [pending, state.error])

  return (
    <form key={formKey} action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />

      <Field label="Name type">
        <select name="type" defaultValue="ALTERNATE">
          {NAME_TYPE_ORDER.map((type) => (
            <option key={type} value={type}>
              {NAME_TYPE_LABEL[type]}
            </option>
          ))}
        </select>
      </Field>

      <Field label="First name">
        <input name="given" type="text" required autoComplete="given-name" />
      </Field>

      <Field label="Middle name">
        <input name="middle" type="text" autoComplete="additional-name" />
      </Field>

      <Field label="Last name">
        <input name="surname" type="text" autoComplete="family-name" />
      </Field>

      <Field label="Suffix">
        <input name="suffix" type="text" autoComplete="honorific-suffix" />
      </Field>

      <label className={panelStyles.checkboxRow}>
        <Checkbox name="makePreferred" /> Make this the preferred name
      </label>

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
