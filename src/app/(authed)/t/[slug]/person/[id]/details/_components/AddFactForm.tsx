'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { Field } from '@/app/ui/Field'
import { FieldRow } from '@/app/ui/FieldRow'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { CancelButton } from '@/app/ui/CancelButton'
import { Checkbox } from '@/app/ui/Checkbox'
import type { Event } from '@/lib/db/repos'
import { submitAddFact, type DetailsFormState } from './actions'
import { ADD_FACT_TYPE_ORDER, EVENT_TYPE_LABEL, factFieldConfigFor } from '../labels'
import formStyles from '../../../../../../authed.module.css'
import panelStyles from './panels.module.css'

const initialState: DetailsFormState = { error: null }

const DATE_HINT = 'Any format works — an exact date, a year, or something like “about 1850.”'

// Capture-first (brief §2.1, same rule as person/new/NewPersonForm): date
// is free text and never blocks the save, and place/description are plain
// optional fields. "Make this the preferred record" is the create-time
// choice for a competing assertion — there's no separate resolution UI in
// this phase, so this checkbox is the only place a fact's preference is set.
/** `initialType` seeds the picker from the empty row that sent you here.
 *
 *  Clicking "Not recorded yet — add it" on the Lived row and landing on a form
 *  that says Birth is a small lie about what the link did: the row named a
 *  category, the link scrolled to a form, and the form had already forgotten
 *  which category. Every empty row used to point at the same bare `#anchor`,
 *  so the picker could only ever show one thing, and BIRTH is what it showed.
 *
 *  Validated against ADD_FACT_TYPE_ORDER rather than trusted: it arrives in
 *  the URL, so it can be anything, and the non-event rows (Known as, Notes,
 *  Gender) share this same invitation and carry keys that are not event types
 *  at all. Anything unrecognised falls back to BIRTH — exactly what this form
 *  did before, so a bad value degrades to the old behaviour instead of
 *  rendering a picker whose selection does not match what submits. */
export function AddFactForm(
  { slug, personId, initialType }: { slug: string; personId: string; initialType?: string },
) {
  const selectedType = initialType && (ADD_FACT_TYPE_ORDER as string[]).includes(initialType)
    ? initialType
    : 'BIRTH'
  const [state, formAction, pending] = useActionState(submitAddFact.bind(null, slug), initialState)

  // The type picker used to be uncontrolled (defaultValue) like every other
  // field here — but the standing rule (PROJECT_RULE.md) needs the Date/
  // Place/Details labels and placeholders to re-render the moment the reader
  // changes their answer, with no page reload. That needs React to know the
  // current selection, so this one field is controlled while every other
  // field in the form stays uncontrolled.
  const [type, setType] = useState(selectedType)
  const fields = factFieldConfigFor(type as Event['type'])

  // Every field here is uncontrolled (DateField included), and this
  // component's instance survives the Server Action's re-render — so
  // without this, a successful save would leave the just-typed text sitting
  // in the fields, reading as "did that even save?" even though the new
  // fact already appeared in the list above. Bumping `formKey` on a
  // pending→success transition remounts the whole <form> (defaultValue/
  // defaultChecked and DateField's own internal state all reset), giving a
  // blank form ready for the next entry. `type` is reset alongside it —
  // back to `selectedType`, the same thing the old uncontrolled <select>
  // reset to on remount — so a save doesn't leave the picker on whatever the
  // reader last chose while every other field goes blank around it.
  const [formKey, setFormKey] = useState(0)
  const wasPending = useRef(false)
  useEffect(() => {
    if (wasPending.current && !pending && !state.error) {
      setFormKey((k) => k + 1)
      setType(selectedType)
    }
    wasPending.current = pending
  }, [pending, state.error, selectedType])

  return (
    <form key={formKey} action={formAction} className={formStyles.form}>
      <input type="hidden" name="personId" value={personId} />

      <Field label="Type of fact">
        <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
          {ADD_FACT_TYPE_ORDER.map((factType) => (
            <option key={factType} value={factType}>
              {EVENT_TYPE_LABEL[factType]}
            </option>
          ))}
        </select>
      </Field>

      {/* OTHER leads with Details (turn 12a: "The description carries the
          whole meaning here ... nothing else says what the fact is") —
          every other type keeps Date/Place/Details. */}
      {fields.detailsFirst && (
        <Field label={fields.detailsLabel}>
          <textarea name="description" rows={3} placeholder={fields.detailsPlaceholder} />
        </Field>
      )}

      {/* IMMIGRATION pairs the date with its new "where they left" field via
          FieldRow at desktop width (turn 12c) — every other type's date
          field stays full width and alone. */}
      {type === 'IMMIGRATION' ? (
        <FieldRow>
          <DateField
            name="date"
            label={fields.dateLabel}
            hint={DATE_HINT}
            placeholder={fields.datePlaceholder}
          />
          <Field label={fields.fromPlaceLabel!}>
            <input name="fromPlace" type="text" autoComplete="off" placeholder={fields.fromPlacePlaceholder} />
          </Field>
        </FieldRow>
      ) : (
        <DateField
          name="date"
          label={fields.dateLabel}
          hint={DATE_HINT}
          placeholder={fields.datePlaceholder}
        />
      )}

      <Field label={fields.placeLabel}>
        <input name="place" type="text" autoComplete="off" placeholder={fields.placePlaceholder} />
      </Field>

      {!fields.detailsFirst && (
        <Field label={fields.detailsLabel}>
          <textarea name="description" rows={3} placeholder={fields.detailsPlaceholder} />
        </Field>
      )}

      <label className={panelStyles.checkboxRow}>
        <Checkbox name="makePreferred" /> Make this the preferred record
      </label>

      <label className={panelStyles.checkboxRow}>
        <Checkbox name="isUncertain" /> Not certain about this
      </label>

      <div className={formStyles.formActions}>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save fact'}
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
