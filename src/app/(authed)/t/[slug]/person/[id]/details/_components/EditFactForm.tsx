'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { FieldRow } from '@/app/ui/FieldRow'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { Checkbox } from '@/app/ui/Checkbox'
import type { Event } from '@/lib/db/repos'
import { submitEditFact, type DetailsFormState } from './actions'
import { factFieldConfigFor } from '../labels'
import formStyles from '../../../../../../authed.module.css'
import panelStyles from './panels.module.css'

const initialState: DetailsFormState = { error: null }

const DATE_HINT = 'Any format works — an exact date, a year, or something like “about 1850.”'

type EditFactFormProps = {
  /** The tree this island writes into — bound onto the Server Action below. */
  slug: string
  personId: string
  eventId: string
  /** This assertion's own type, seeding which per-type labels/placeholders
   *  (PROJECT_RULE.md's standing rule) this instance shows — NOT a picker
   *  value. EditFactForm never changes `type` itself (see the comment
   *  below), so this is a fixed label set per instance, resolved once
   *  through the same factFieldConfigFor lookup AddFactForm uses. */
  type: Event['type']
  defaultDate: string
  defaultPlace: string
  /** IMMIGRATION only — seeds the "where they left" field from
   *  InfoRow.fromPlace. '' for every other type (the field isn't rendered). */
  defaultFromPlace: string
  defaultDescription: string
  defaultIsUncertain: boolean
}

// Edits this one assertion's own date/place/description — never its preferred
// flag or type. Competing assertions about the same fact (two birth dates,
// say) both stay in the record and both stay visible; resolving or merging
// them is explicitly a later phase, so there is no control for it here.
// Lives inside a native <details> disclosure in InfoPanel, so opening it to
// edit needs no client state of its own.
export function EditFactForm({
  slug, personId, eventId, type, defaultDate, defaultPlace, defaultFromPlace, defaultDescription, defaultIsUncertain,
}: EditFactFormProps) {
  const [state, formAction, pending] = useActionState(submitEditFact.bind(null, slug), initialState)
  const fields = factFieldConfigFor(type)

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />
      <input type="hidden" name="eventId" value={eventId} />

      {fields.detailsFirst && (
        <Field label={fields.detailsLabel}>
          <textarea name="description" rows={3} defaultValue={defaultDescription} placeholder={fields.detailsPlaceholder} />
        </Field>
      )}

      {type === 'IMMIGRATION' ? (
        <FieldRow>
          <DateField
            name="date"
            label={fields.dateLabel}
            defaultText={defaultDate}
            hint={DATE_HINT}
            placeholder={fields.datePlaceholder}
          />
          <Field label={fields.fromPlaceLabel!}>
            <input
              name="fromPlace" type="text" defaultValue={defaultFromPlace} autoComplete="off"
              placeholder={fields.fromPlacePlaceholder}
            />
          </Field>
        </FieldRow>
      ) : (
        <DateField
          name="date"
          label={fields.dateLabel}
          defaultText={defaultDate}
          hint={DATE_HINT}
          placeholder={fields.datePlaceholder}
        />
      )}

      <Field label={fields.placeLabel}>
        <input name="place" type="text" defaultValue={defaultPlace} autoComplete="off" placeholder={fields.placePlaceholder} />
      </Field>

      {!fields.detailsFirst && (
        <Field label={fields.detailsLabel}>
          <textarea name="description" rows={3} defaultValue={defaultDescription} placeholder={fields.detailsPlaceholder} />
        </Field>
      )}

      <label className={panelStyles.checkboxRow}>
        <Checkbox name="isUncertain" defaultChecked={defaultIsUncertain} /> Not certain about this
      </label>

      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save changes'}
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
