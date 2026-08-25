'use client'

import { useActionState, useEffect, useRef, useState, type FormEvent } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { Checkbox } from '@/app/ui/Checkbox'
import type { StoryPrompt } from '@/lib/db/repos'
import {
  submitAddMemory, submitEditMemory, submitRemoveMemory, type DetailsFormState,
} from './actions'
import formStyles from '../../../../../../authed.module.css'
import styles from './panels.module.css'

const initialState: DetailsFormState = { error: null }

type MemoryFormProps =
  | { mode?: 'add'; slug: string; personId: string; prompt: StoryPrompt }
  | {
      mode: 'edit'
      slug: string
      personId: string
      prompt: StoryPrompt
      storyId: string
      defaultTitle: string | null
      defaultBody: string
      defaultAboutYear: number | null
      defaultIsUncertain: boolean
    }

// One form serves both MemoriesPanel callers: adding a new memory and
// editing an existing one. Only the server action and the seed values
// differ — the fields themselves are identical either way. Title only
// renders for the STORY prompt, where entries carry a heading; Personality's
// LIKE/FUN/SAYING answers are short and don't want one (PROMPT_QUESTION
// draws the same line between the two tabs).
export function MemoryForm(props: MemoryFormProps) {
  const isEdit = props.mode === 'edit'
  const { slug } = props
  const [state, formAction, pending] = useActionState(
    (isEdit ? submitEditMemory : submitAddMemory).bind(null, slug), initialState,
  )
  const [removeState, removeAction, removePending] =
    useActionState(submitRemoveMemory.bind(null, slug), initialState)

  // Same fix as AddFactForm (AddFactForm.tsx:29-34): every field here is
  // uncontrolled, and this component's instance survives a Server Action's
  // re-render — so without this, a successful ADD would leave the
  // just-typed text sitting in the form. An EDIT doesn't need it:
  // MemoriesPanel keys this component on the entry's own seed values (same
  // precedent as EditFactForm in InfoPanel), so a successful edit remounts
  // it with the fresh values already filled in.
  const [formKey, setFormKey] = useState(0)
  const wasPending = useRef(false)
  useEffect(() => {
    if (!isEdit && wasPending.current && !pending && !state.error) setFormKey((k) => k + 1)
    wasPending.current = pending
  }, [isEdit, pending, state.error])

  // The same speed bump DangerZone uses, and for a sharper reason than the
  // one there. This button sits inside the Edit disclosure directly under
  // "Save changes", so a stray tap is easy — and while the removal is a soft
  // delete like every other in this app, a story's only undo surface is
  // /app/activity, which is CURATOR-ONLY. A member who mis-taps cannot get
  // their own memory back on their own, which is why the wording names who
  // can. Not a security boundary: submitRemoveMemory is the real check.
  function confirmRemove(e: FormEvent<HTMLFormElement>) {
    const confirmed = window.confirm(
      'Remove this memory? Nothing is deleted — a curator can restore it from Activity.',
    )
    if (!confirmed) e.preventDefault()
  }

  return (
    <div>
      <form key={formKey} action={formAction} className={formStyles.form}>
        <input type="hidden" name="personId" value={props.personId} />
        {props.mode === 'edit' ? (
          <input type="hidden" name="storyId" value={props.storyId} />
        ) : (
          <input type="hidden" name="prompt" value={props.prompt} />
        )}

        {props.prompt === 'STORY' && (
          <Field label="Title">
            <input
              name="title" type="text" autoComplete="off"
              defaultValue={props.mode === 'edit' ? (props.defaultTitle ?? '') : ''}
            />
          </Field>
        )}

        <Field label="Write it down">
          <textarea
            name="bodyText" rows={5} required
            defaultValue={props.mode === 'edit' ? props.defaultBody : ''}
          />
        </Field>

        <Field label="About what year" hint="Optional — four digits, e.g. 1962.">
          <input
            name="aboutYear" type="text" inputMode="numeric" autoComplete="off"
            defaultValue={props.mode === 'edit' && props.defaultAboutYear ? String(props.defaultAboutYear) : ''}
          />
        </Field>

        <label className={styles.checkboxRow}>
          <Checkbox
            name="isUncertain"
            defaultChecked={props.mode === 'edit' && props.defaultIsUncertain}
          /> Not certain about this
        </label>

        <div className={formStyles.formActions}>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? 'Saving…' : isEdit ? 'Save changes' : 'Save memory'}
          </Button>
          <CancelButton />
        </div>

        {state.error && (
          <p className={formStyles.error} role="alert">
            {state.error}
          </p>
        )}
      </form>

      {props.mode === 'edit' && (
        <form
          action={removeAction}
          onSubmit={confirmRemove}
          className={`${formStyles.form} ${styles.removeForm}`}
        >
          <input type="hidden" name="personId" value={props.personId} />
          <input type="hidden" name="storyId" value={props.storyId} />
          {/* Tier 2 outline danger, matching turn 11b's "Remove this memory" —
              it sits inside the edit card next to Save changes, not alone on
              a confirm screen. */}
          <Button type="submit" variant="danger" size="inline" disabled={removePending}>
            {removePending ? 'Removing…' : 'Remove this memory'}
          </Button>
          {removeState.error && (
            <p className={formStyles.error} role="alert">
              {removeState.error}
            </p>
          )}
        </form>
      )}
    </div>
  )
}
