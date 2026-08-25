import type { InfoGroup, InfoRow } from '@/lib/domain/info-rows'
import type { MaritalStatus } from '@/lib/domain/marital-status'
import type { Event } from '@/lib/db/repos'
import { EditFactForm } from './EditFactForm'
import { AddFactForm } from './AddFactForm'
import { MaritalStatusForm } from './MaritalStatusForm'
import { AddNameForm } from './AddNameForm'
import { EditNameForm } from './EditNameForm'
import { GenderForm, NotesForm } from './PersonFieldForms'
import { MakePreferredButton } from './MakePreferredButton'
import { personDetailsPath } from '@/lib/paths'
import styles from './panels.module.css'

/** The id an empty row's invitation links to. It sits on the disclosure's
 *  BODY, not on the <details> itself, on purpose: navigating to a fragment
 *  inside a closed <details> is what makes browsers open it. Pointing the
 *  link at the <details> element would only scroll to a still-closed control.
 *  Where a browser doesn't auto-expand, the link still lands the reader on
 *  the "+ Add information" summary, which is one click from the same place. */
const ADD_FACT_ANCHOR = 'add-information'

// A server component over InfoGroup[] and nothing else — all the logic
// (which categories show up empty, which assertion is primary, the
// also-recorded list) lives in lib/domain/info-rows.ts (Task 5). This file's
// only job is turning one InfoRow into the right control for what it is:
// an event-backed fact opens EditFactForm, the marital row opens
// MaritalStatusForm, and a name row (no eventId — names aren't events)
// carries a MakePreferredButton instead of a disclosure.
//
// Both add forms are disclosures, closed by default. Left permanently open
// they made two thirds of this tab a blank form with no heading over it —
// "Name type / First name / Middle name / Suffix" floating between "Known as"
// and "Vitals" saying nothing about what it was for. An always-open form is
// one of the original complaints this whole project exists to answer.
export function InfoPanel({
  groups, slug, personId, isRemoved, maritalStatusOverride, gender, notes, addFactType,
}: {
  groups: InfoGroup[]
  slug: string
  personId: string
  isRemoved: boolean
  /** The category an empty row asked for, straight off the URL, seeding the
   *  add-a-fact picker. AddFactForm validates it — see the note there on why
   *  it cannot be trusted. */
  addFactType?: string
  /** The stored gender and notes, seeding their editors. Passed as raw values
   *  rather than read off the row, because the row carries display text. */
  gender: string
  notes: string
  /** The stored override, not the derived status — passed straight through
   *  to MaritalStatusForm, which already knows how to render "derive from
   *  the tree" for null. */
  maritalStatusOverride: MaritalStatus | null
}) {
  return (
    <section aria-labelledby="info-heading">
      <h2 id="info-heading" className={styles.srOnly}>Info</h2>
      {/* One bordered card for every group (turn 5b/8c/13b) — group
          boundaries are drawn by the mono heading bar below, not by gaps
          between free-floating sections. */}
      <div className={styles.infoCard}>
      {groups.filter((g) => g.rows.length > 0).map((group) => (
        <div className={styles.group} key={group.heading}>
          <h3 className={styles.groupHeading}>{group.heading}</h3>
          {/* The rows get their own wrapper so "last row loses its rule" can
              be `:last-child` on a row. As a bare `.row:last-of-type` among
              the group's children it matched by ELEMENT type, so the Names
              group — whose last child is the add-a-name disclosure — kept a
              trailing rule the other two groups didn't. */}
          <div className={styles.rows}>
            {group.rows.map((row) => (
              <div className={styles.row} key={row.key}>
                <span className={styles.rowLabel}>{row.label}</span>
                <div className={styles.rowValue}>
                  <RowValue row={row} slug={slug} personId={personId} isRemoved={isRemoved} maritalStatusOverride={maritalStatusOverride} gender={gender} notes={notes} />
                  {row.alsoRecorded.length > 0 && (
                    <ul className={styles.alsoRecorded}>
                      {row.alsoRecorded.map((text, i) => (
                        <li key={i}>Also recorded: {text}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ))}
          </div>
          {/* AddNameForm is a Names-group affordance, not a per-row one —
              it adds a new name variant, it doesn't edit the row it sits
              under. Task 6 unmounted NamesList, which was its last (and
              only) other caller; without a new mount point here
              submitAddName becomes reachable from nowhere. */}
          {group.heading === 'Names' && !isRemoved && (
            <details className={styles.addNameSlot}>
              <summary className={styles.invite}>+ Add a name</summary>
              <div className={styles.addBody}>
                <AddNameForm slug={slug} personId={personId} />
              </div>
            </details>
          )}
        </div>
      ))}
      </div>
      {/* Hidden for a removed person — the action layer refuses the write
          (requireLivePerson) and this is what stops the user reaching that
          dead end. RowValue's empty-row invitation is suppressed alongside
          it, since the anchor it points at would otherwise dangle. */}
      {!isRemoved && (
        <details className={styles.addFactSlot}>
          <summary className={styles.invite}>+ Add information</summary>
          <div className={styles.addBody} id={ADD_FACT_ANCHOR}>
            <AddFactForm slug={slug} personId={personId} initialType={addFactType} />
          </div>
        </details>
      )}
    </section>
  )
}

function RowValue({ row, slug, personId, isRemoved, maritalStatusOverride, gender, notes }: {
  row: InfoRow
  slug: string
  personId: string
  isRemoved: boolean
  maritalStatusOverride: MaritalStatus | null
  gender: string
  notes: string
}) {
  // Both are person columns with their own editors, and both are handled
  // BEFORE the null check below: that branch links to the add-a-fact form,
  // which is the wrong destination for either — an empty Notes row must open
  // the notes editor, not invite the reader to record a birth.
  if (row.key === 'GENDER' || row.key === 'NOTES') {
    const isNotes = row.key === 'NOTES'
    const summary = row.value ?? 'Not recorded yet'
    if (isRemoved) return <span className={styles.plainValue}>{summary}</span>
    return (
      <details className={styles.rowEdit}>
        <summary className={styles.rowSummary}>{summary}</summary>
        <div className={styles.rowEditBody}>
          {isNotes
            ? <NotesForm key={notes} slug={slug} personId={personId} current={notes} />
            : <GenderForm key={gender} slug={slug} personId={personId} current={gender} />}
        </div>
      </details>
    )
  }

  if (row.value === null) {
    // "add it" has to BE an affordance, not describe one. As inert <span>
    // text it promised an action the row didn't offer. On a removed person
    // there is nothing to link to, so the row just states the gap.
    // The row's key IS its event type for an event-backed row (eventRow
    // filters `e.type === key`), so it can name the category it wants the
    // picker to open on. Carried as a query param rather than baked into the
    // fragment: the fragment has to stay exactly ADD_FACT_ANCHOR, because
    // matching that id inside a closed <details> is what makes the browser
    // expand it — a per-row fragment would scroll to nothing.
    //
    // tab=info is kept explicitly. Without it the reload drops back to the
    // default tab and the reader is bounced off the panel they were reading.
    return isRemoved
      ? <span className={styles.empty}>Not recorded yet</span>
      : (
        <a
          className={styles.emptyLink}
          href={`${personDetailsPath(slug, personId, 'info')}&fact=${encodeURIComponent(row.key)}#${ADD_FACT_ANCHOR}`}
        >
          Not recorded yet — add it
        </a>
      )
  }

  // An event-backed fact (Born, Died, Lived, ...): the value IS the summary,
  // so clicking it opens the edit form in place. No permanent per-row "Edit"
  // control — that is what made this page read as administrative.
  if (row.eventId) {
    // A removed person's rows had a disclosure that opened onto nothing: the
    // <details> rendered unconditionally and only its body was gated. Plain
    // text instead — the fact is still shown, there is just no edit behind it.
    if (isRemoved) return <FactSummary row={row} as="span" />
    return (
      <details className={styles.rowEdit}>
        <FactSummary row={row} as="summary" />
        {/* The key is load-bearing. EditFactForm's inputs are uncontrolled
            (DateField's own doc comment: "behaves like a plain form field"),
            React applies `defaultValue` only on mount, and a Server Action's
            re-render preserves this component's instance (same type and
            position) rather than remounting it. Left alone, a disclosure the
            user kept open across their own save would keep showing
            pre-save text in the input while the summary above it — and the
            database row — had already moved on. Keying on every seed value
            (value, place, description, isUncertain — everything this form can
            change) forces exactly that remount, without collapsing the
            <details>, which is native unmanaged DOM state and stays open. */}
        <div className={styles.rowEditBody}>
          <EditFactForm
            key={`${row.value}|${row.place ?? ''}|${row.fromPlace ?? ''}|${row.description ?? ''}|${row.isUncertain}`}
            slug={slug}
            personId={personId}
            eventId={row.eventId}
            // The row's key IS its event type for an event-backed row (see
            // the comment on the empty-row branch above) — the same fact
            // this component already relies on to preselect AddFactForm's
            // picker, reused here to pick EditFactForm's per-type labels.
            type={row.key as Event['type']}
            defaultDate={row.value}
            defaultPlace={row.place ?? ''}
            defaultFromPlace={row.fromPlace ?? ''}
            defaultDescription={row.description ?? ''}
            defaultIsUncertain={row.isUncertain}
          />
        </div>
      </details>
    )
  }

  // The marital-status row: also no eventId (it's an override, not an
  // event), but it is still a single value with one control behind it.
  if (row.key === 'MARITAL') {
    if (isRemoved) return <span className={styles.plainValue}>{row.value}</span>
    return (
      <details className={styles.rowEdit}>
        <summary className={styles.rowSummary}>{row.value}</summary>
        <div className={styles.rowEditBody}>
          <MaritalStatusForm slug={slug} personId={personId} current={maritalStatusOverride} />
        </div>
      </details>
    )
  }

  // Everything else with no eventId is a name row (KNOWN_AS or NAME_<id>).
  //
  // This used to be plain text with no edit at all, on the reasoning that "a
  // married name, a religious name, a nickname are different true things about
  // one person, and none of them is corrected by another." That is right about
  // VARIANTS and wrong about CORRECTIONS, which is the distinction it missed:
  // recording a married name is a new fact, and fixing "Jonh" to "John" is not.
  // With only Add on offer, the sole way to repair a typo was to record a second
  // name and promote it — leaving the misspelling on the record permanently,
  // beside its replacement. Reported from real use on 2026-08-14.
  //
  // So a name row now opens in place like a fact row does, and Add stays exactly
  // as it was for the variant case it was always right about.
  const nameFields = row.name
  return (
    <span className={styles.plainValue}>
      {isRemoved || !nameFields ? (
        <span>{row.value}</span>
      ) : (
        <details className={styles.rowEdit}>
          <summary className={styles.rowSummary}>{row.value}</summary>
          <div className={styles.rowEditBody}>
            {/* Keyed on every seeded value, for the reason spelled out on
                EditFactForm above: these inputs are uncontrolled, so a
                disclosure the user leaves open across their own save would
                otherwise keep showing pre-save text over a database that has
                moved on. */}
            <EditNameForm
              key={[nameFields.type, nameFields.given, nameFields.middle,
                nameFields.surname, nameFields.suffix].join('|')}
              slug={slug}
              personId={personId}
              nameId={nameFields.id}
              type={nameFields.type}
              given={nameFields.given}
              middle={nameFields.middle}
              surname={nameFields.surname}
              suffix={nameFields.suffix}
            />
          </div>
        </details>
      )}
      {/* Only for a name that is not already preferred — the KNOWN_AS row is
          the preferred one by construction. Task 6 unmounted NamesList,
          MakePreferredButton's last other caller. */}
      {row.key.startsWith('NAME_') && !isRemoved && (
        <MakePreferredButton slug={slug} personId={personId} nameId={row.key.slice('NAME_'.length)} />
      )}
    </span>
  )
}

/** The one-line summary of a fact row, rendered either as the clickable
 *  <summary> of its edit disclosure or — for a removed person, who has no
 *  edit form — as plain text. One component so the two can never drift. */
function FactSummary({ row, as }: { row: InfoRow; as: 'summary' | 'span' }) {
  const Tag = as
  // IMMIGRATION is the only row with two places to show, so its two chips
  // need the labels the add/edit forms already use ("Where they left" /
  // "Where they arrived") — a bare place next to another bare place here
  // would read as two arbitrary strings with nothing distinguishing them.
  // Every other row keeps the plain unlabeled chip it always had.
  const isImmigration = row.key === 'IMMIGRATION'
  return (
    <Tag className={styles.rowSummary}>
      {row.value}
      {row.isUncertain && <span className={styles.pill}>not certain</span>}
      {isImmigration ? (
        <>
          {row.fromPlace && <span className={styles.rowDetail}>Where they left: {row.fromPlace}</span>}
          {row.place && <span className={styles.rowDetail}>Where they arrived: {row.place}</span>}
        </>
      ) : (
        row.place && <span className={styles.rowDetail}>{row.place}</span>
      )}
      {row.description && <span className={styles.rowDetail}>{row.description}</span>}
    </Tag>
  )
}
