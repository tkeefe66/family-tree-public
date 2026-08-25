'use client'

import { useActionState, useEffect, useRef, useState, type FormEvent } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { useAfterActionSettles } from '@/app/ui/useAfterActionSettles'
import type { ContactMethod } from '@/lib/db/repos'
import {
  submitAddContact, submitUpdateContact, submitSuppressContact, type DetailsFormState,
} from './actions'
import {
  CONTACT_TYPE_ORDER, CONTACT_TYPE_LABEL, CONTACT_VISIBILITY_ORDER, CONTACT_VISIBILITY_LABEL,
} from '../labels'
import formStyles from '../../../../../../authed.module.css'
import styles from './panels.module.css'

const initialState: DetailsFormState = { error: null }

type ContactFormProps =
  | { mode?: 'add'; slug: string; personId: string }
  | {
    mode: 'edit'; slug: string; personId: string; contactId: string; label: string
    /** The row's stored visibility, so the select opens on the truth rather
     *  than on the add-mode default — rendering MEMBERS over a SELF row would
     *  silently widen it on the next save. */
    visibility: ContactMethod['visibility']
  }

// One form serves both callers, same reasoning as MemoryForm: adding a new
// contact and correcting an existing one differ only in which action they
// submit through and which fields are on screen. Edit mode carries the value
// input, the visibility select and Remove; add mode adds the type picker,
// which is the one thing that genuinely cannot change after creation (the
// normalization and therefore value_hash are derived from it).
//
// Visibility WAS create-time-only, and that was the defect the address review
// called blocking: a contact saved as "Everyone in the family" could never be
// narrowed, and the only escape — Remove and re-add — is not undoable, while
// the confirm dialog below claimed it was. The value input is deliberately
// NOT `required` here, so narrowing visibility does not force the editor to
// retype a value they may not be able to read; a blank value means "leave it".
//
// The type and visibility selects are CONTROLLED (`value=`, not
// `defaultValue=`) because their surrounding copy needs to track the user's
// choice. That is exactly the shape useAfterActionSettles exists for: React
// 19 resets a form after a Server Action by restoring every control to its
// rendered ATTRIBUTE, and a controlled select is never rewritten to reflect
// a later choice, because from React's point of view its props did not
// change. Without the fix: pick INSTAGRAM, get refused (say, for pasting a
// LinkedIn URL under it), correct the value and resubmit without touching
// the dropdown — the DOM has silently reverted to the first option while the
// label on screen still reads "Instagram", and the resubmit saves the
// corrected handle under the wrong type. See the hook's own doc comment for
// the full mechanism, and RelativeForm/UnionForm for the same repair applied
// elsewhere in this app.
export function ContactForm(props: ContactFormProps) {
  const isEdit = props.mode === 'edit'
  const { slug } = props
  const [state, formAction, pending] = useActionState(
    (isEdit ? submitUpdateContact : submitAddContact).bind(null, slug), initialState,
  )
  const [removeState, removeAction, removePending] =
    useActionState(submitSuppressContact.bind(null, slug), initialState)

  const [type, setType] = useState<ContactMethod['type']>('EMAIL')
  const [visibility, setVisibility] = useState<ContactMethod['visibility']>(
    props.mode === 'edit' ? props.visibility : 'MEMBERS',
  )
  const typeRef = useRef<HTMLSelectElement>(null)
  const visibilityRef = useRef<HTMLSelectElement>(null)

  // React 19 resets this form after the action settles, restoring both
  // selects to their server-rendered `value` ATTRIBUTE. Neither attribute is
  // rewritten for a controlled input whose props did not change, so the DOM
  // and state drift and the DOM is what the next submit posts. Re-assert
  // both. (In edit mode `typeRef` is attached to nothing and its branch is a
  // no-op; `visibilityRef` IS attached now that visibility is editable there,
  // and needs the same re-assertion for the same reason — correct a refused
  // value, resubmit without touching the dropdown, and the DOM would
  // otherwise have reverted to the row's original visibility while the select
  // on screen still showed the narrowed one.)
  useAfterActionSettles(pending, () => {
    if (typeRef.current) typeRef.current.value = type
    if (visibilityRef.current) visibilityRef.current.value = visibility
  })

  // Add-only: the value input is uncontrolled, and this component's instance
  // survives a Server Action's re-render — so without this, a successful add
  // would leave the just-typed value sitting in the field. Same fix, same
  // precedent as AddFactForm.
  const [formKey, setFormKey] = useState(0)
  const wasPending = useRef(false)
  useEffect(() => {
    if (!isEdit && wasPending.current && !pending && !state.error) setFormKey((k) => k + 1)
    wasPending.current = pending
  }, [isEdit, pending, state.error])

  // Same speed bump as MemoryForm's remove — but NOT the same undo boundary,
  // and the copy must not borrow MemoryForm's. Removal here is suppression:
  // the row and its ciphertext stay on disk (contact_method has no
  // deleted_at, only suppressed_at), so nothing is destroyed. But it cannot
  // be undone from Activity by anyone, curator included —
  // _undoRevision refuses every contact_method revision outright
  // (src/lib/actions/undo.ts), because the revision is redacted and carries
  // no value to restore. This dialog said "a curator can restore it from
  // Activity" until the address review; that was false for contacts, and it
  // was the sentence people were relying on when they removed something
  // rather than narrowing it. The identical string in MemoryForm is true for
  // memories and is deliberately left alone.
  function confirmRemove(e: FormEvent<HTMLFormElement>) {
    const confirmed = window.confirm(
      'Remove this contact detail? The record is kept and hidden, not deleted — but it '
      + 'cannot be restored from Activity. Putting it back means adding it again. '
      + 'To keep it but show it to fewer people, change "Who can see this" instead.',
    )
    if (!confirmed) e.preventDefault()
  }

  if (isEdit) {
    return (
      <div>
        <form action={formAction} className={formStyles.form}>
          <input type="hidden" name="personId" value={props.personId} />
          <input type="hidden" name="contactId" value={props.contactId} />
          <Field
            label={`New ${props.label.toLowerCase()} value`}
            hint="Leave blank to keep the current value."
          >
            <input name="rawValue" type="text" autoComplete="off" />
          </Field>
          <Field label="Who can see this">
            <select
              name="visibility"
              ref={visibilityRef}
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as ContactMethod['visibility'])}
            >
              {CONTACT_VISIBILITY_ORDER.map((v) => (
                <option key={v} value={v}>{CONTACT_VISIBILITY_LABEL[v]}</option>
              ))}
            </select>
          </Field>
          <div className={formStyles.formActions}>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? 'Saving…' : 'Save changes'}
            </Button>
            <CancelButton />
          </div>
          {state.error && (
            <p className={formStyles.error} role="alert">{state.error}</p>
          )}
        </form>

        <form
          action={removeAction}
          onSubmit={confirmRemove}
          className={`${formStyles.form} ${styles.removeForm}`}
        >
          <input type="hidden" name="personId" value={props.personId} />
          <input type="hidden" name="contactId" value={props.contactId} />
          {/* Tier 2 outline danger, not the filled tier-1 treatment — this sits
              inside the edit card next to Save changes, not alone on a confirm
              screen (turn 9c's "Remove this contact detail" is outline). */}
          <Button type="submit" variant="danger" size="inline" disabled={removePending}>
            {removePending ? 'Removing…' : 'Remove this contact detail'}
          </Button>
          {removeState.error && (
            <p className={formStyles.error} role="alert">{removeState.error}</p>
          )}
        </form>
      </div>
    )
  }

  return (
    <form key={formKey} action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={props.personId} />

      <Field label="Type">
        <select
          name="type"
          ref={typeRef}
          value={type}
          onChange={(e) => setType(e.target.value as ContactMethod['type'])}
        >
          {CONTACT_TYPE_ORDER.map((t) => (
            <option key={t} value={t}>{CONTACT_TYPE_LABEL[t]}</option>
          ))}
        </select>
      </Field>

      <Field
        label="Value"
        hint="An email or postal address, a phone number, or a LinkedIn / Facebook / Instagram handle or profile link."
      >
        <input name="rawValue" type="text" required autoComplete="off" />
      </Field>

      <Field label="Who can see this">
        <select
          name="visibility"
          ref={visibilityRef}
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as ContactMethod['visibility'])}
        >
          {CONTACT_VISIBILITY_ORDER.map((v) => (
            <option key={v} value={v}>{CONTACT_VISIBILITY_LABEL[v]}</option>
          ))}
        </select>
      </Field>

      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save contact'}
        </Button>
        <CancelButton />
      </div>

      {state.error && (
        <p className={formStyles.error} role="alert">{state.error}</p>
      )}
    </form>
  )
}
