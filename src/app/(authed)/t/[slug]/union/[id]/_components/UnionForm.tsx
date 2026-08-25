'use client'

import { useActionState, useRef, useState } from 'react'
import { Field } from '@/app/ui/Field'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { Checkbox } from '@/app/ui/Checkbox'
import { useAfterActionSettles } from '@/app/ui/useAfterActionSettles'
import { submitUnionEdit, type UnionFormState } from './actions'
import { UNION_TYPE_OPTIONS, UNION_TYPE_LABEL } from '../../labels'
import { shouldShowMarriage } from '../../visibility'
import type { FamilyUnion } from '@/lib/db/repos'
import formStyles from '../../../../../authed.module.css'
import styles from './UnionForm.module.css'

const initialState: UnionFormState = { error: null }

type UnionFormProps = {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  unionId: string
  partnerAId: string | null
  partnerBId: string | null
  type: FamilyUnion['type']
  isCurrent: boolean
  marriageDate: string
  marriagePlace: string
  divorceDate: string
  divorcePlace: string
  /** A live MARRIAGE event exists — NOT "the date or place text is non-empty".
   * The two differ: an event can be live with both columns null (clear the
   * date, set the place, then undo the place revision on its own), and the
   * text test called that "no marriage" while _updateUnion's guard, which
   * asks findLiveUnionEvent, still saw it. The section vanished and the
   * refusal pointed at fields the user could not reach. Presence is what the
   * guard judges, so presence is what the section follows — the same
   * predicate hasDivorce has always used. */
  hasMarriage: boolean
  hasDivorce: boolean
}

// One form, one Save, one transaction. The Divorce section is revealed by the
// type SELECTED HERE, not the type stored — which is what makes "mark this
// union married and date the wedding" a single submit, the flow this page
// exists for. _updateUnionDetails writes the type before the events for
// exactly that reason. The Marriage section instead follows shouldShowMarriage
// (selected OR recorded — see visibility.ts): a recorded wedding must stay on
// screen even after the user picks something other than Married, or a refusal
// points at fields that are no longer there.
export function UnionForm({
  slug, unionId, partnerAId, partnerBId, type, isCurrent,
  marriageDate, marriagePlace, divorceDate, divorcePlace, hasMarriage, hasDivorce,
}: UnionFormProps) {
  const [state, formAction, pending] = useActionState(submitUnionEdit.bind(null, slug), initialState)
  const [selectedType, setSelectedType] = useState<FamilyUnion['type']>(type)
  const isMarriage = selectedType === 'MARRIAGE'
  const showMarriage = shouldShowMarriage({ selectedType, hasRecordedMarriage: hasMarriage })

  // React 19 resets this form once the action settles, restoring controls to
  // their `selected` attribute — the server's first render, which React never
  // updates for a controlled select after mount. Without this, a refused save
  // ("clear the marriage date and place first") snapped the dropdown back to
  // the stored type while state kept the user's choice, so the form contradicted
  // itself and the user's attempt was lost. Same mechanism, same remedy as
  // RelativeForm; see useAfterActionSettles for the full explanation.
  const formRef = useRef<HTMLFormElement>(null)

  // Reported 2026-08-14 as "changing the marriage year will not save". It did
  // save — every time. This form had no success state at all, so a save that
  // worked and a click that did nothing looked identical: the value on screen
  // is the value you typed either way, and nothing else moved. The only way to
  // find out was to reload the page.
  //
  // Confirming a save is not decoration here; without it the form is unable to
  // answer the one question a person has after pressing the button.
  const [saved, setSaved] = useState(false)

  useAfterActionSettles(pending, () => {
    const select = formRef.current?.querySelector<HTMLSelectElement>('select[name="type"]')
    if (select) select.value = selectedType
    // `state` is current here: useAfterActionSettles keeps onSettled in a ref
    // it refreshes on every render, and useActionState commits state and
    // pending together — so this reads the result of the submit that just
    // finished, not the one before it.
    setSaved(state.error === null)
  })

  return (
    <form
      ref={formRef}
      action={formAction}
      className={formStyles.form}
      // Any further edit retracts the confirmation. Leaving "Saved" on screen
      // beside fields that have since been changed would make it a claim about
      // the wrong thing.
      onInput={() => setSaved(false)}
    >
      <input type="hidden" name="unionId" value={unionId} />
      <input type="hidden" name="partnerAId" value={partnerAId ?? ''} />
      <input type="hidden" name="partnerBId" value={partnerBId ?? ''} />

      <Field label="Relationship">
        <select
          name="type"
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value as FamilyUnion['type'])}
        >
          {UNION_TYPE_OPTIONS.map((t) => (
            <option key={t} value={t}>{UNION_TYPE_LABEL[t]}</option>
          ))}
        </select>
      </Field>

      {showMarriage && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Marriage</legend>
          <DateField
            name="marriageDate"
            label="When"
            defaultText={marriageDate}
            hint="Any format works — an exact date, a year, or something like “about 1850.”"
          />
          <Field label="Where">
            <input name="marriagePlace" type="text" defaultValue={marriagePlace} autoComplete="off" />
          </Field>
        </fieldset>
      )}

      {isMarriage && (
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Divorce</legend>
          <p className={styles.hint}>Recording a divorce also marks this marriage as ended.</p>
          <DateField
            name="divorceDate"
            label="When"
            defaultText={divorceDate}
            hint="Any format works — an exact date, a year, or something like “about 1850.”"
          />
          <Field label="Where">
            <input name="divorcePlace" type="text" defaultValue={divorcePlace} autoComplete="off" />
          </Field>
          {hasDivorce && (
            <p className={styles.hint}>
              Clearing the divorce here does not mark this relationship current again on its
              own — clear it and tick Status below in the same save.
            </p>
          )}
        </fieldset>
      )}

      <label className={styles.checkboxRow}>
        <Checkbox name="isCurrent" defaultChecked={isCurrent} />
        This relationship is current
      </label>

      {/* A recorded divorce outranks this checkbox: _updateUnionDetails re-reads
          the union's live DIVORCE event AFTER writing this submit's events, and
          forces is_current false whenever one is still there. Ticking the box
          then saves nothing and reports nothing — the save succeeds, the page
          re-renders onto the same (unremounted) form, and the tick stays on
          screen over a database that says ended. So the reason is stated here,
          permanently, next to the control it governs.

          Not a disabled checkbox: a disabled input posts nothing, which would
          break the one sequence that DOES work — clearing the divorce and
          choosing current in a single submit, which the events-then-reread
          order above is what makes possible. The second sentence is therefore
          shown only when the divorce fields are actually on screen (they render
          for a marriage only); on a non-marriage union carrying a divorce there
          is nothing above to clear, so promising one would be false. */}
      {hasDivorce && (
        <p className={styles.hint}>
          A divorce is recorded, so this relationship stays ended — ticking this box on its
          own will not change that.
          {isMarriage && ' Clear the divorce date and place above in the same save to mark it current again.'}
        </p>
      )}

      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : 'Save changes'}
      </Button>

      {state.error && (
        <p className={formStyles.error} role="alert">{state.error}</p>
      )}

      {saved && !state.error && (
        <p className={formStyles.success} role="status">Saved.</p>
      )}
    </form>
  )
}
