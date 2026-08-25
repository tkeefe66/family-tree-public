// src/lib/domain/info-rows.ts
//
// Turns a person's PersonBundle into the labelled rows the Info tab renders
// (Born, Died, Lived, Worked, School, ...). Pure: no database access, no
// React. Task 7's InfoPanel renders the InfoGroup[] this produces and
// contains no lookup or formatting logic of its own — which is why the
// label maps below live here rather than in the app-layer labels.ts they
// were first sketched in. A src/lib/domain module importing from src/app
// would be backwards layering (domain is consumed by the app, never the
// reverse), so INFO_ROW_LABEL, NAME_TYPE_LABEL and fullNameOf are defined
// here and details/labels.ts re-exports them under their original names —
// every existing import (AddNameForm) keeps working unchanged, and there is
// still exactly one definition of each.

import type { PersonName } from '@/lib/db/repos'
import type { PersonBundle } from '@/lib/db/queries/profile'
import { pickPreferred } from '@/lib/db/queries/profile'
import { formatDateFields } from '@/lib/domain/date-display'

// ---- Display labels (see file header for why these live here) ----

export const NAME_TYPE_LABEL: Record<PersonName['type'], string> = {
  BIRTH: 'Birth name',
  MARRIED: 'Married name',
  RELIGIOUS: 'Religious name',
  NICKNAME: 'Nickname',
  ANGLICIZED: 'Anglicized name',
  ALTERNATE: 'Alternate name',
}

export function fullNameOf(n: Pick<PersonName, 'given' | 'middle' | 'surname' | 'suffix'>): string {
  return [n.given, n.middle, n.surname, n.suffix].filter(Boolean).join(' ').trim() || 'Unnamed'
}

/** A row label per event type, plus MARRIAGE doing double duty as the derived
 *  marital-status row's label. Every `event_type` enum member has an entry —
 *  including DIVORCE, which the add-fact picker no longer offers but which
 *  existing records still use; a test pins that. eventRow falls back to the
 *  raw key rather than throwing, so a type added to the schema and forgotten
 *  here renders as its own name instead of disappearing. */
export const INFO_ROW_LABEL: Record<string, string> = {
  BIRTH: 'Born', DEATH: 'Died', BURIAL: 'Buried',
  RESIDENCE: 'Lived', OCCUPATION: 'Worked', MILITARY: 'Served',
  EDUCATION: 'School', IMMIGRATION: 'Came from',
  NATURALIZATION: 'Naturalized', MARRIAGE: 'Married', DIVORCE: 'Divorced',
  OTHER: 'Something else',
}

// ---- InfoRow / InfoGroup ----

export type InfoRow = {
  key: string
  label: string
  /** The underlying name, for the two row kinds that are names rather than
   *  events. Present so the row can seed an edit form with the PARTS — `value`
   *  is `fullNameOf(...)`, one rendered string, and a form cannot be seeded
   *  from that without guessing where the surname starts.
   *
   *  Carried by the preferred row too (key 'KNOWN_AS'), not just the
   *  'NAME_<id>' variants. That row is the person's own name — the one most
   *  likely to need correcting — and it is the only one whose key does not
   *  contain its id. */
  name?: {
    id: string
    type: PersonName['type']
    given: string
    middle: string
    surname: string
    suffix: string
  }
  /** null means "not recorded yet" — the renderer turns that into the
   *  invitation copy rather than an empty cell. For an event-backed row this
   *  is the date only (or the 'Recorded' placeholder when there is no date)
   *  — never the description. It is what the edit form's date field is
   *  seeded from, so it must never carry text that isn't actually a date;
   *  see `description` below for why that split matters. */
  value: string | null
  /** The place text for an event-backed row, or null — name/marital rows
   *  have no place, and neither does an event with none recorded. Distinct
   *  from `description` on purpose (see there): each seeds a different field
   *  on the edit form, and conflating them once sent bogus Place rows to the
   *  database (a description with no place recorded got written into
   *  placeText). */
  place: string | null
  /** IMMIGRATION only — where the subject left FROM, shown above `place`
   *  (where they arrived). Null for every other row, including an
   *  IMMIGRATION row with no departure place recorded. */
  fromPlace: string | null
  /** The free-text description for an event-backed row, or null. Kept
   *  separate from `value`/`place` rather than folded into either as a
   *  fallback: a fallback here is what silently emptied the Details field on
   *  every edit (InfoPanel had no other source for it, so it defaulted the
   *  edit form to "") and, when there was no date, is what actually wrote
   *  prose into date_text and place_text (see git history — the same
   *  fallback also produced the "row shows its text twice" artifact when a
   *  description-only event's `value` and `detail` both fell back to it;
   *  that artifact is gone along with the fallback). */
  description: string | null
  eventId: string | null
  isUncertain: boolean
  alsoRecorded: string[]
}
export type InfoGroup = { heading: string; rows: InfoRow[] }

// The five categories that render even when empty. Everything else appears
// only once it has a record. Without this split a newly added person opens on
// a dozen "Not recorded yet" rows and reads as a form to complete rather than
// a page about someone — the whole point of showing empty rows is that a
// SHORT list of gaps is an invitation.
export const ALWAYS_SHOWN: string[] = ['BIRTH', 'DEATH', 'RESIDENCE', 'OCCUPATION', 'EDUCATION']

export const VITALS = ['BIRTH', 'DEATH', 'BURIAL'] as const
export const LIFE = ['RESIDENCE', 'OCCUPATION', 'MILITARY', 'EDUCATION',
  'IMMIGRATION', 'NATURALIZATION', 'OTHER'] as const

/** One category's row: the preferred assertion fills it, every other
 *  assertion for the same category becomes an "also recorded" line. Exactly
 *  pickPreferred's existing rule (flagged isPreferred, else oldest) — the same
 *  rule the query layer already uses for card assembly, moved somewhere a
 *  test can reach it. */
function eventRow(key: string, bundle: PersonBundle): InfoRow | null {
  const rows = bundle.events.filter((e) => e.type === key)
  const label = INFO_ROW_LABEL[key] ?? key
  if (rows.length === 0) {
    return ALWAYS_SHOWN.includes(key)
      ? {
          key, label, value: null, place: null, fromPlace: null, description: null,
          eventId: null, isUncertain: false, alsoRecorded: [],
        }
      : null
  }
  const primary = pickPreferred(rows)!
  const placeOf = (id: string | null) => (id && bundle.eventPlaces[id]?.rawText) || null
  return {
    key,
    label,
    // 'Recorded' is a display placeholder for "no date given," never a
    // description fallback — description has its own field below, and the
    // edit form's date input is seeded straight from this value, so it must
    // never hold anything but a date (or that placeholder).
    value: formatDateFields(primary) || 'Recorded',
    place: placeOf(primary.placeId),
    fromPlace: key === 'IMMIGRATION' ? placeOf(primary.fromPlaceId) : null,
    description: primary.description ?? null,
    eventId: primary.id,
    isUncertain: primary.isUncertain,
    alsoRecorded: rows.filter((r) => r.id !== primary.id)
      .map((r) => [formatDateFields(r) || 'no date given', placeOf(r.placeId)]
        .filter(Boolean).join(' · ')),
  }
}

/** Null columns become '' because the edit form's inputs are uncontrolled text
 *  boxes — React renders `defaultValue={null}` as an uncontrolled-to-controlled
 *  warning and an empty box either way, and submitEditName maps '' back to null
 *  through optionalText(). */
function nameFieldsOf(n: PersonName): NonNullable<InfoRow['name']> {
  return {
    id: n.id,
    type: n.type,
    given: n.given ?? '',
    middle: n.middle ?? '',
    surname: n.surname ?? '',
    suffix: n.suffix ?? '',
  }
}

// genderText is passed in for the same reason maritalText is: the label map
// lives in the UI layer (src/app/(authed)/person/labels.ts) and a second copy
// here would drift from it. This module stays free of app imports.
export function buildInfoRows(
  bundle: PersonBundle, maritalText: string, genderText: string,
): InfoGroup[] {
  const preferredName = pickPreferred(bundle.names)
  const nameRows: InfoRow[] = []
  if (preferredName) {
    nameRows.push({
      key: 'KNOWN_AS', label: 'Known as', value: fullNameOf(preferredName),
      name: nameFieldsOf(preferredName),
      place: null, fromPlace: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
    })
  }
  for (const n of bundle.names) {
    if (preferredName && n.id === preferredName.id) continue
    nameRows.push({
      key: `NAME_${n.id}`, label: NAME_TYPE_LABEL[n.type], value: fullNameOf(n),
      name: nameFieldsOf(n),
      place: null, fromPlace: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
    })
  }

  const vitals = VITALS.map((k) => eventRow(k, bundle)).filter((r): r is InfoRow => r !== null)
  const life = LIFE.map((k) => eventRow(k, bundle)).filter((r): r is InfoRow => r !== null)

  // CATCH-ALL. VITALS and LIFE are hand-written lists, so anything they forget
  // — MARRIAGE and DIVORCE today, whatever the next migration adds tomorrow —
  // would be a record that exists in the database and appears nowhere on the
  // page, un-editable because the only edit form is the one attached to its
  // row. Nothing may be unrenderable, so every type actually on record that
  // neither list names gets a row here. Sorted for a stable order (the source
  // is a Set over the person's events, whose order is a query artifact), and
  // appended to Life rather than given a group of its own: an extra heading
  // for the one stray legacy marriage would be louder than the row itself.
  const named = new Set<string>([...VITALS, ...LIFE])
  const uncategorized = [...new Set(bundle.events.map((e) => e.type))]
    .filter((t) => !named.has(t)).sort()
  for (const key of uncategorized) {
    const row = eventRow(key, bundle)
    if (row) life.push(row)
  }

  // maritalText is passed in, not derived: maritalStatus's derivation already
  // lives in lib/domain/marital-status.ts, and a second copy here would drift
  // from it.
  life.unshift({
    key: 'MARITAL', label: INFO_ROW_LABEL.MARRIAGE, value: maritalText,
    place: null, fromPlace: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
  })

  // Gender and Notes are person COLUMNS, not events, so neither had a row here
  // — and therefore neither could be corrected after the person was created,
  // even though updatePersonAction has supported both since it was written.
  // Gender leads Vitals because it is one; Notes gets its own group because it
  // is prose and sits badly in a list of dated facts.
  vitals.unshift({
    key: 'GENDER', label: 'Gender', value: genderText,
    place: null, fromPlace: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
  })

  const notesRows: InfoRow[] = [{
    key: 'NOTES', label: 'Notes', value: bundle.person.notes ?? null,
    place: null, fromPlace: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
  }]

  return [
    { heading: 'Names', rows: nameRows },
    { heading: 'Vitals', rows: vitals },
    { heading: 'Life', rows: life },
    { heading: 'Notes', rows: notesRows },
  ]
}
