'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import type { MaritalStatus } from '@/lib/domain/marital-status'
import { submitMaritalStatus, type DetailsFormState } from './actions'
import { MARITAL_STATUS_OPTIONS, MARITAL_STATUS_LABEL } from '../../../labels'
import formStyles from '../../../../../../authed.module.css'

const initialState: DetailsFormState = { error: null }

// Seven options for six statuses: the extra one is the empty value, which
// clears the override and hands the question back to the tree. It comes
// first and is the default for anyone who has never overridden — derivation
// is the normal state, and an override is the exception that has to be
// chosen deliberately (see marital-status.ts's header).
export function MaritalStatusForm({
  slug, personId, current,
}: {
  slug: string
  personId: string
  /** The stored override, not the derived status — null means "derive". */
  current: MaritalStatus | null
}) {
  const [state, formAction, pending] = useActionState(submitMaritalStatus.bind(null, slug), initialState)

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />

      <Field label="Marital status">
        <select name="override" defaultValue={current ?? ''}>
          <option value="">Derive from the tree</option>
          {MARITAL_STATUS_OPTIONS.map((status) => (
            <option key={status} value={status}>
              {MARITAL_STATUS_LABEL[status]}
            </option>
          ))}
        </select>
      </Field>

      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save marital status'}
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
