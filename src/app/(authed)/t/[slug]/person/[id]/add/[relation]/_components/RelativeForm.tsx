'use client'

import { useActionState, useRef, useState } from 'react'
import { Field } from '@/app/ui/Field'
import { FieldRow } from '@/app/ui/FieldRow'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { useAfterActionSettles } from '@/app/ui/useAfterActionSettles'
import type { PersonCard } from '@/lib/db/queries/profile'
import type { ChildLink } from '@/lib/db/repos'
import { submitAddRelative, type AddRelativeFormState } from './actions'
import { RELATION_NOUN, NEXT_STEPS, type NextStep, type Relation } from './relation'
import { GENDER_CHOICES, GENDER_LABEL } from '../../../../labels'
import styles from './RelativeForm.module.css'

// One entry per union in the target person's ownUnions — assembled by the
// page (a straight relabeling of query-layer data, no graph logic of its
// own). `partnerAName`/`partnerBName` resolve whichever slot is the route's
// own person to their display name, so the two per-parent relationship
// selects below can read "Relationship to Ellen" / "Relationship to
// George" instead of anonymous "Parent A"/"Parent B".
export type UnionOption = {
  id: string
  label: string
  hasTwoPartners: boolean
  partnerAName: string
  partnerBName: string
}

/** A family this person already has where the other parent slot is empty and
 * children are recorded — so the spouse being added can be recorded as those
 * children's second parent instead of starting a disconnected relationship.
 * Assembled by the page from data it already loads. */
export type ParentableUnion = {
  id: string
  childNames: string[]
}

/** "Alice", "Alice and Bob", "Alice, Bob and Carol" — the question reads as a
 * sentence, so the list has to as well. */
function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'their children'
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** A relationship still recorded as current when another is being added. */
export type CurrentRelationship = {
  unionId: string
  partnerName: string
  isMarriage: boolean
}

/** Why the existing relationship stopped. Only two of these are distinguishable
 * in the record — a divorce is an event on the union, widowhood a death on the
 * partner — and the rest simply mean "no longer current". Saying so is more
 * honest than offering five outcomes that collapse into three. */
const END_REASONS = [
  { value: '', label: (n: string) => `No — ${n} and this person are both current` },
  { value: 'divorced', label: () => 'Divorced' },
  { value: 'widowed', label: (n: string) => `Widowed — ${n} died` },
  { value: 'separated', label: () => 'Separated' },
  { value: 'unknown', label: () => 'It ended, but not known how' },
] as const

const RELATIONSHIP_OPTIONS = ['BIOLOGICAL', 'ADOPTED', 'STEP', 'FOSTER', 'GUARDIAN', 'UNKNOWN'] as const
const RELATIONSHIP_LABEL: Record<(typeof RELATIONSHIP_OPTIONS)[number], string> = {
  BIOLOGICAL: 'Biological',
  ADOPTED: 'Adopted',
  STEP: 'Step',
  FOSTER: 'Foster',
  GUARDIAN: 'Guardian',
  UNKNOWN: 'Unknown',
}

/** The choice, as the reader reads it.
 *
 * The first two name the person this form started from, because otherwise
 * "Add another child" and "Add their child" sit two rows apart reading as the
 * same thing while attaching to different people. Naming one side and
 * sub-heading the other is what tells them apart. */
function nextLabel(next: NextStep, noun: string, personName: string): string {
  if (next === '') return `Nothing else — back to ${personName}`
  if (next === 'same') return `Add another ${noun} for ${personName}`
  return `Their ${next}`
}

/** The button, saying what pressing it will do. */
function submitLabel(next: NextStep, noun: string): string {
  const save = `Save ${noun}`
  if (next === '') return save
  if (next === 'same') return `${save} and add another`
  return `${save} and add their ${next}`
}

const initialState: AddRelativeFormState = { error: null }

type RelativeFormProps = {
  /** The tree this island writes into. Bound onto the Server Action below
   *  rather than posted as a form field — a client component has no route
   *  params of its own, so the page that renders it hands the slug down. */
  slug: string
  relation: Relation
  personId: string
  /** Named in the legend below. "Who is this parent?" was read as asking again
   *  about the person whose page you came from — you have already chosen them
   *  and already chosen to add a parent, so a bare "this parent" looks like the
   *  same question twice. Naming both ends removes the ambiguity. */
  personName: string
  people: PersonCard[]
  unions: UnionOption[]
  /** Spouse-add only; empty for every other relation. */
  parentableUnions: ParentableUnion[]
  /** Relationships already recorded as current. Adding another asks whether
   *  they ended rather than refusing until they have — a record has to hold a
   *  second marriage found before the first one's ending is known, and families
   *  with two concurrent spouses. */
  currentRelationships: CurrentRelationship[]
}

// Shared across all four /add/[relation] flows. The 'New person' /
// 'Someone already in the tree' segmented control and its two subforms are
// identical for every relation; what differs is bolted on around it:
// spouse gets a union-type select, child gets a union picker (when there's
// more than one) plus per-parent relationship selects (when the targeted
// union already has two partners). Capture-first throughout — the new-
// person birth date is free text via DateField and never blocks the save.
export function RelativeForm({
  slug, relation, personId, personName, people, unions, parentableUnions,
  currentRelationships,
}: RelativeFormProps) {
  const [state, formAction, pending] = useActionState(submitAddRelative.bind(null, slug), initialState)

  // React 19 resets this form once the action settles, restoring every control
  // to its attribute. Seeding those attributes from what was actually submitted
  // is what turns the reset from destructive into harmless — see
  // AddRelativeFormState.values. `was` is the value to restore; the fallback is
  // the field's normal first-render default.
  const was = (field: string, fallback = '') => state.values?.[field] ?? fallback
  const [mode, setMode] = useState<'new' | 'existing'>('new')
  const [selectedUnionId, setSelectedUnionId] = useState<string>(unions[0]?.id ?? '')
  // null means UNANSWERED, and the radios below are `required`, so the form
  // cannot be submitted while it stays null. Deliberately not defaulted.
  //
  // It was defaulted to '' ("a new relationship") on the theory that ignoring
  // the question should keep the form's old behaviour. That was backwards: the
  // old behaviour is the defect — a spouse recorded as a separate relationship
  // vanishes from the tree — so the default WAS the bug, and filling the form
  // top to bottom and pressing the button reproduced it every time. Reported
  // twice from the live site before this was understood.
  //
  // The app cannot infer this. Only the person entering it knows whether a new
  // spouse is also a parent of the children already recorded, and asking costs
  // one tap at the moment they know.
  const [alsoParentOf, setAlsoParentOf] = useState<string | null>(null)
  // What to do once this saves. Tracked rather than read at submit time so the
  // button can say what will happen before it happens.
  const [next, setNext] = useState<NextStep>('')
  const [childRelationship, setChildRelationship] =
    useState<ChildLink['relationshipToParentA']>('STEP')

  // React 19 resets this form once the action settles, restoring every control
  // to its `checked` / `selected` ATTRIBUTE — which still holds the server's
  // first render, because React never updates those attributes for a
  // *controlled* input after mount. So after a refused save the DOM silently
  // disagreed with state, and since form controls post what the DOM says, that
  // was not merely a display bug:
  //
  // - "Which family?" snapped back to the first union while the relationship
  //   labels below still described the one the user picked, and the next submit
  //   filed the child under the WRONG PARENTS. Verified against the database.
  // - `mode` snapped back to "New person". The two subforms are mutually
  //   exclusive, so the name input is not in the DOM in `existing` mode and the
  //   resubmit posts an empty name — a baffling "Given name is required" on a
  //   form showing no name field, rather than a bad write.
  // - `unionType` snapped back to "Unknown" while the wedding fields stayed on
  //   screen, so a resubmit posts a marriage date against an UNKNOWN union.
  //   assertMarriageAllowedOn refuses that, giving an unexplained refusal loop;
  //   a user who picked "Partners" instead gets an UNKNOWN union written, and
  //   the profile derives marital status from union.type.
  //
  // Re-asserting state onto the DOM the moment the action settles is what makes
  // the posted value and the displayed value the same thing again.
  const formRef = useRef<HTMLFormElement>(null)
  useAfterActionSettles(pending, () => {
    const form = formRef.current
    if (!form) return
    // Also writing the attribute, not just the property, so the DOM is
    // self-healing against any future reset this hook does not observe.
    const resyncGroup = (name: string, selected: string) => {
      form.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`)
        .forEach((radio) => {
          radio.checked = radio.value === selected
          radio.defaultChecked = radio.value === selected
        })
    }
    resyncGroup('mode', mode)
    resyncGroup('unionId', selectedUnionId)
    // Same hazard, higher stakes: a silent revert here either files children
    // under a parent the user deselected, or fails to record the one they chose.
    // `?? ''` leaves every radio unchecked while the question is unanswered,
    // rather than matching a value.
    resyncGroup('alsoParentOf', alsoParentOf ?? '\u0000')
    resyncGroup('thenNext', next)

    // Scoped to this one select rather than all of them: it is the only
    // controlled select on this form, and a blanket sweep would have nothing
    // to read its intended value from.
    // A <select> cannot be repaired by the defaultValue trick the text inputs
    // use. React maps defaultValue to an input's value ATTRIBUTE, and updates it
    // on re-render, so the reset restores what was submitted. A select has no
    // such attribute — its selectedness lives on <option selected>, applied at
    // mount and not re-applied afterwards — so the reset always wins and the
    // choice silently reverts. For relationshipToParent that meant ADOPTED
    // going back to BIOLOGICAL: not lost typing, a different fact, saved on the
    // retry with nothing on screen to say it changed.
    for (const name of ['relationshipToParentA', 'relationshipToParentB'] as const) {
      const sel = form.querySelector<HTMLSelectElement>(`select[name="${name}"]`)
      if (sel) sel.value = was(name, 'BIOLOGICAL')
    }
    const existing = form.querySelector<HTMLSelectElement>('select[name="existingId"]')
    if (existing) existing.value = was('existingId')
    const relSelect = form.querySelector<HTMLSelectElement>('select[name="alsoParentRelationship"]')
    if (relSelect) relSelect.value = childRelationship
  })

  const noun = RELATION_NOUN[relation]
  const activeUnion = relation === 'child'
    ? (unions.length > 1 ? unions.find((u) => u.id === selectedUnionId) : unions[0])
    : undefined
  const showRelationshipSelects = Boolean(activeUnion?.hasTwoPartners)

  return (
    <form ref={formRef} action={formAction} className={styles.form}>
      <input type="hidden" name="relation" value={relation} />
      <input type="hidden" name="personId" value={personId} />

      <fieldset className={styles.segmentedField}>
        <legend className={styles.segmentedLegend}>
          Who is {personName}&rsquo;s {noun}?
        </legend>
        <div className={styles.segmented}>
          <label className={styles.segment}>
            <input
              type="radio"
              name="mode"
              value="new"
              checked={mode === 'new'}
              onChange={() => setMode('new')}
            />
            A new person
          </label>
          <label className={styles.segment}>
            <input
              type="radio"
              name="mode"
              value="existing"
              checked={mode === 'existing'}
              onChange={() => setMode('existing')}
              disabled={people.length === 0}
            />
            Someone already in the tree
          </label>
        </div>
      </fieldset>

      {mode === 'new' ? (
        <>
          <FieldRow>
            <Field label="First name">
              <input
                name="given" type="text" required autoComplete="given-name"
                defaultValue={was('given')}
              />
            </Field>

            <Field label="Middle name">
              <input
                name="middle" type="text" autoComplete="additional-name"
                defaultValue={was('middle')}
              />
            </Field>
          </FieldRow>

          {/* What they go by. Recorded as its own name and shown in place of the
              formal one, while the birth name stays on the record.
              Full width and unpaired: a half-width box with an empty cell beside
              it reads as a field someone forgot to fill in. */}
          <Field label="Preferred name">
            <input
              name="preferred" type="text" autoComplete="nickname"
              defaultValue={was('preferred')}
            />
          </Field>

          <FieldRow>
            <Field label="Last name">
              <input
                name="surname" type="text" autoComplete="family-name"
                defaultValue={was('surname')}
              />
            </Field>

            {/* "Maiden name", not "Name at birth": the query layer derives
                maidenName from this, the profile renders "(née Sullivan)", and
                the guided married-name flow calls it that too. The field
                itself is still birthSurname. */}
            <Field label="Maiden name">
              <input
                name="birthSurname" type="text" autoComplete="off"
                defaultValue={was('birthSurname')}
              />
            </Field>
          </FieldRow>

          {/* Stacked, not the segmented control this was at three options —
              see NewPersonForm's identical fieldset for why six options
              can't share one 390px row. */}
          <fieldset className={styles.sexField}>
            <legend className={styles.sexLegend}>Gender</legend>
            <div className={styles.stackedRadios}>
              {GENDER_CHOICES.map((value) => (
                <label key={value} className={styles.stackedRadio}>
                  <input
                    type="radio" name="sex" value={value}
                    defaultChecked={was('sex') !== '' && value === was('sex')}
                  />
                  {GENDER_LABEL[value]}
                </label>
              ))}
            </div>
          </fieldset>

          <DateField
            name="birth"
            label="Born"
            defaultText={was('birth')}
            hint="Any format works — an exact date, a year, or something like “about 1850.”"
          />

          <Field label="Birthplace">
            <input
              name="birthPlace" type="text" autoComplete="off"
              defaultValue={was('birthPlace')}
            />
          </Field>
        </>
      ) : (
        <Field label="Choose a person">
          <select name="existingId" required defaultValue={was('existingId')}>
            <option value="" disabled>Select a person</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
                {p.lifespan ? ` (${p.lifespan})` : ''}
              </option>
            ))}
          </select>
        </Field>
      )}

      {/* Outside the mode branch on purpose: a wedding is a property of the
          pair, so it is just as recordable when the spouse is someone
          already in the tree as when they are being created here. */}
      {currentRelationships.map((rel) => (
        <fieldset key={rel.unionId} className={styles.segmentedField}>
          <legend className={styles.segmentedLegend}>
            {personName} is already recorded as {rel.isMarriage ? 'married to' : 'partnered with'}
            {' '}{rel.partnerName}. Did that end?
          </legend>
          <div className={styles.stackedRadios}>
            {END_REASONS
              // A partnership does not divorce; "separated" says the same thing
              // about it without claiming a legal event that never happened.
              .filter((r) => rel.isMarriage || r.value !== 'divorced')
              .map((r) => (
                <label key={r.value || 'both'} className={styles.stackedRadio}>
                  <input
                    type="radio"
                    name={`ended:${rel.unionId}`}
                    value={r.value}
                    defaultChecked={r.value === ''}
                  />
                  {r.label(rel.partnerName)}
                </label>
              ))}
          </div>
        </fieldset>
      ))}

      {(relation === 'spouse' || relation === 'partner') && (
        <>

          {/* Married-only. The marital status shown on the profile is derived
              from union.type, while the union's own line is rendered from its
              MARRIAGE event — so a partnership carrying a wedding date would
              read "Married 1962" and "Partnered" on the same screen.
              _addSpouse refuses that combination outright; this is what stops
              anyone reaching it in the first place. Unmounting also means the
              fields post nothing, so switching away from Married cannot leave
              a stale date behind in the submission. */}
          {relation === 'spouse' && (
            <>
              <DateField
                name="marriedOn"
                defaultText={was('marriedOn')}
                label="Married on"
                hint="Any format works — an exact date, a year, or something like “about 1962.”"
              />

              <Field label="Married at">
                <input
                  name="marriedAt" type="text" autoComplete="off"
                  defaultValue={was('marriedAt')}
                />
              </Field>
            </>
          )}

          {/* Without this, adding a spouse to someone who already has children
              recorded with no second parent wrote a SECOND, unconnected
              relationship — and the new spouse simply never appeared in the
              tree, because the tree draws the family a person is a child of.
              Asked rather than assumed: a new spouse is the case most likely to
              be a step-parent, and the app must not assert parentage nobody
              claimed. "A new relationship" is preselected so ignoring the
              question keeps the old, safe behaviour. */}
          {parentableUnions.length > 0 && (
            <fieldset className={styles.segmentedField}>
              <legend className={styles.segmentedLegend}>
                Is this spouse also a parent of {nameList(
                  parentableUnions.flatMap((u) => u.childNames),
                )}?
              </legend>
              {/* Both answers add this person to the tree, joined to the
                  person whose page this is. The ONLY thing at stake is whether
                  the children already recorded gain a second parent — so the
                  options say that, and nothing that implies one answer leaves
                  them unrecorded. An earlier draft claimed "they will not
                  appear on X's tree", which is false: they appear on their
                  partner's. */}
              <div className={styles.stackedRadios}>
                <label className={styles.stackedRadio}>
                  <input
                    type="radio"
                    name="alsoParentOf"
                    value=""
                    required
                    checked={alsoParentOf === ''}
                    onChange={() => setAlsoParentOf('')}
                  />
                  No — partner only, not their parent
                </label>
                {parentableUnions.map((u) => (
                  <label key={u.id} className={styles.stackedRadio}>
                    <input
                      type="radio"
                      name="alsoParentOf"
                      value={u.id}
                      required
                      checked={alsoParentOf === u.id}
                      onChange={() => setAlsoParentOf(u.id)}
                    />
                    Yes — also a parent of {nameList(u.childNames)}
                  </label>
                ))}
              </div>
              <p className={styles.fieldsetHint}>
                Either way they are added and joined to this person as their
                partner. This only decides whether{' '}
                {nameList(parentableUnions.flatMap((u) => u.childNames))} gain a
                second parent.
              </p>
            </fieldset>
          )}

          {alsoParentOf !== null && alsoParentOf !== '' && (
            <Field label="Their relationship to those children">
              <select
                name="alsoParentRelationship"
                value={childRelationship}
                onChange={(e) =>
                  setChildRelationship(e.target.value as ChildLink['relationshipToParentA'])}
              >
                {RELATIONSHIP_OPTIONS.map((r) => (
                  <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}

      {relation === 'child' && unions.length > 1 && (
        <fieldset className={styles.segmentedField}>
          <legend className={styles.segmentedLegend}>Which family?</legend>
          <div className={styles.stackedRadios}>
            {unions.map((u) => (
              <label key={u.id} className={styles.stackedRadio}>
                <input
                  type="radio"
                  name="unionId"
                  value={u.id}
                  checked={selectedUnionId === u.id}
                  onChange={() => setSelectedUnionId(u.id)}
                />
                {u.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {relation === 'child' && unions.length === 1 && (
        <input type="hidden" name="unionId" value={unions[0].id} />
      )}

      {relation === 'child' && showRelationshipSelects && activeUnion && (
        <>
          <Field label={`Relationship to ${activeUnion.partnerAName}`}>
            <select
              name="relationshipToParentA"
              defaultValue={was('relationshipToParentA', 'BIOLOGICAL')}
            >
              {RELATIONSHIP_OPTIONS.map((r) => (
                <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>
              ))}
            </select>
          </Field>
          <Field label={`Relationship to ${activeUnion.partnerBName}`}>
            <select
              name="relationshipToParentB"
              defaultValue={was('relationshipToParentB', 'BIOLOGICAL')}
            >
              {RELATIONSHIP_OPTIONS.map((r) => (
                <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>
              ))}
            </select>
          </Field>
        </>
      )}

      {/* Chosen before saving rather than after, so building out a branch does
          not cost a page load and a hunt for the banner each time.
          "Add another" repeats against the person this form started from — a
          second sibling joins the same family. Everything else moves to the
          person about to be created. */}
      <fieldset className={styles.segmentedField}>
        <legend className={styles.segmentedLegend}>After saving</legend>
        <div className={styles.stackedRadios}>
          {(['', 'same'] as const).map((value) => (
            <label key={value || 'finish'} className={styles.stackedRadio}>
              <input
                type="radio"
                name="thenNext"
                value={value}
                checked={next === value}
                onChange={() => setNext(value)}
              />
              {nextLabel(value, noun, personName)}
            </label>
          ))}
        </div>

        {/* One radio group, split visually. The heading is what makes "Their
            child" unambiguous next to "Add another child for Ellen" — it says
            whose, once, instead of repeating a name on every row. */}
        <p className={styles.groupNote}>&hellip;or start on the new person:</p>
        <div className={styles.stackedRadios}>
          {NEXT_STEPS.filter((v) => v !== '' && v !== 'same').map((value) => (
            <label key={value} className={styles.stackedRadio}>
              <input
                type="radio"
                name="thenNext"
                value={value}
                checked={next === value}
                onChange={() => setNext(value)}
              />
              {nextLabel(value, noun, personName)}
            </label>
          ))}
        </div>
      </fieldset>

      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : submitLabel(next, noun)}
      </Button>

      {state.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
