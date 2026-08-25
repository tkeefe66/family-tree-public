'use client'

import { useActionState } from 'react'
import { Field } from '@/app/ui/Field'
import { FieldRow } from '@/app/ui/FieldRow'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { submitNewPerson, type NewPersonFormState } from './actions'
import { GENDER_CHOICES, GENDER_LABEL } from '../labels'
import styles from './NewPersonForm.module.css'

const initialState: NewPersonFormState = { error: null }

// Capture-first (brief §2.1): only "first name" is required. Gender defaults
// to Unknown rather than forcing a guess, birth is a free-text DateField that
// never blocks the save, and birthplace/notes are plain optional fields —
// every other input here can be left blank without stopping the person from
// being created.
export function NewPersonForm({ slug, isSelf }: { slug: string; isSelf: boolean }) {
  const [state, formAction, pending] = useActionState(submitNewPerson.bind(null, slug), initialState)

  return (
    <form action={formAction} className={styles.form}>
      <input type="hidden" name="isSelf" value={isSelf ? '1' : '0'} />

      <FieldRow>
        <Field label="First name">
          <input name="given" type="text" required autoComplete="given-name" />
        </Field>

        <Field label="Middle name">
          <input name="middle" type="text" autoComplete="additional-name" />
        </Field>
      </FieldRow>

      {/* Full width and unpaired: a half-width box with an empty cell beside
          it reads as a field someone forgot to fill in. */}
      <Field label="Preferred name">
        <input name="preferred" type="text" autoComplete="nickname" />
      </Field>

      <FieldRow>
        <Field label="Last name">
          <input name="surname" type="text" autoComplete="family-name" />
        </Field>

        {/* "Maiden name", not "Name at birth": the query layer derives
            maidenName from this and the profile renders "(née Sullivan)".
            The field itself is still birthSurname. */}
        <Field label="Maiden name">
          <input name="birthSurname" type="text" autoComplete="off" />
        </Field>
      </FieldRow>

      {/* A vertical list, not the horizontal segmented control this was when
          it held three options: six options — one of them "Prefer not to
          say" — squeezed into one 390px row would push the label text below
          the app's 18px floor. */}
      <fieldset className={styles.sexField}>
        <legend className={styles.sexLegend}>Gender</legend>
        <div className={styles.genderList}>
          {GENDER_CHOICES.map((value) => (
            <label key={value} className={styles.genderOption}>
              {/* Nothing preselected: leaving this blank records "not
                  recorded", which is a real and common answer in genealogy and
                  should not require clicking a button that says Unknown. */}
              <input type="radio" name="sex" value={value} />
              {GENDER_LABEL[value]}
            </label>
          ))}
        </div>
      </fieldset>

      <DateField
        name="birth"
        label="Born"
        hint="Any format works — an exact date, a year, or something like “about 1850.”"
      />

      <Field label="Birthplace">
        <input name="birthPlace" type="text" autoComplete="off" />
      </Field>

      <Field label="Notes">
        <textarea name="notes" rows={4} />
      </Field>

      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : isSelf ? 'Add me' : 'Add person'}
      </Button>

      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
