import type { Event, PersonName, ContactMethod } from '@/lib/db/repos'

// fullNameOf, NAME_TYPE_LABEL and INFO_ROW_LABEL are defined in
// lib/domain/info-rows.ts, not here: buildInfoRows (a pure domain function)
// needs to resolve them into each InfoRow's label itself, and a
// src/lib/domain module can't import from src/app (backwards layering). This
// re-export keeps every existing import in this directory (AddNameForm)
// working unchanged, with one definition, not two.
export { fullNameOf, NAME_TYPE_LABEL, INFO_ROW_LABEL } from '@/lib/domain/info-rows'

// Display strings for the two enum-typed pickers on this page (add-fact's
// event type, add-name's name type). Kept here rather than inline in each
// form/list component since both a <select>'s options and a group heading
// need the same label.

/** Every event type, in a stable order. The full set, deliberately — it is the
 * list ADD_FACT_TYPE_ORDER subtracts from, and a test pins it against the
 * `event_type` enum so a type added to the schema cannot quietly go missing
 * from the picker's source list.
 *
 * It is NOT the display list any more. Display goes through
 * buildInfoRows (lib/domain/info-rows.ts), whose VITALS/LIFE grouping plus
 * catch-all renders every type on record whether or not it appears here. */
export const EVENT_TYPE_ORDER: Event['type'][] = [
  'BIRTH', 'DEATH', 'BURIAL', 'MARRIAGE', 'DIVORCE', 'IMMIGRATION',
  'NATURALIZATION', 'RESIDENCE', 'MILITARY', 'OCCUPATION', 'EDUCATION', 'OTHER',
]

/** What the add-fact <select> offers. Derived from EVENT_TYPE_ORDER rather
 * than written out again, so a new event type shows up in both places at once.
 *
 * Three subtractions, all the same shape: they remove the INPUT, never the
 * data — buildInfoRows still renders any record of these types that already
 * exists (that is what its catch-all is for).
 *
 * DIVORCE and MARRIAGE both belong to a union (see /union/[id]), where
 * "married to / divorced from whom" is answerable. Offering Marriage here was
 * worse than clutter: a person-subject MARRIAGE event has no union to hang
 * off, and buildInfoRows' Vitals/Life grouping had no row for it, so a
 * marriage saved from this picker vanished from the page the moment it was
 * written — recorded, invisible, and un-editable.
 *
 * NATURALIZATION follows the same rule for a quieter reason (Task 5): the Info
 * tab's "Naturalized" row is the intended way to see and correct a
 * naturalization record now, so it drops out of the generic picker.
 */
export const ADD_FACT_TYPE_ORDER: Event['type'][] = EVENT_TYPE_ORDER.filter(
  (type) => type !== 'DIVORCE' && type !== 'MARRIAGE' && type !== 'NATURALIZATION',
)

export const EVENT_TYPE_LABEL: Record<Event['type'], string> = {
  BIRTH: 'Birth',
  DEATH: 'Death',
  BURIAL: 'Burial',
  MARRIAGE: 'Marriage',
  DIVORCE: 'Divorce',
  IMMIGRATION: 'Immigration',
  NATURALIZATION: 'Naturalization',
  RESIDENCE: 'Residence',
  MILITARY: 'Military service',
  OCCUPATION: 'Occupation',
  EDUCATION: 'Education',
  OTHER: 'Other',
}

// ---- Per-fact-type form content (PROJECT_RULE.md's standing rule) ----
//
// "Adding a value to the event_type enum means designing its form in the
// same change." This finishes that rule for the 9 types ADD_FACT_TYPE_ORDER
// already offers — AddFactForm/EditFactForm used the same generic "When /
// Where / Details" labels for every type until now. Turn 12a's mock spells
// out exact copy per type; kept here rather than inline in the two form
// components for the same reason EVENT_TYPE_LABEL is here: both a client
// island and (via EditFactForm) a server-rendered row need the same labels.
export type FactFieldConfig = {
  dateLabel: string
  datePlaceholder?: string
  placeLabel: string
  placePlaceholder?: string
  detailsLabel: string
  detailsPlaceholder?: string
  /** IMMIGRATION only — the "where they left" field, shown ABOVE the arrival
   *  place and paired with the date field via FieldRow at desktop width
   *  (turn 12c). Undefined for every other type. */
  fromPlaceLabel?: string
  fromPlacePlaceholder?: string
  /** OTHER only (turn 12a's own note: "The description carries the whole
   *  meaning here ... nothing else says what the fact is"). When true, the
   *  Details field renders FIRST, above Date — every other type keeps the
   *  Date/Place/Details order. */
  detailsFirst?: boolean
}

/** The 9 types this content covers, expressed the same way
 *  ADD_FACT_TYPE_ORDER's own comment describes its filter, rather than
 *  duplicating that list as a second array that could drift from it.
 *  `typeof ADD_FACT_TYPE_ORDER[number]` doesn't narrow to a 9-member union —
 *  the array is declared `Event['type'][]` — so FACT_FIELD_LABELS is keyed
 *  on this Exclude instead, which forces exactly the 9 entries below (add a
 *  10th ADD_FACT_TYPE_ORDER type and this object literal fails to compile
 *  until it gets an entry too). */
export type AddFactType = Exclude<Event['type'], 'MARRIAGE' | 'DIVORCE' | 'NATURALIZATION'>

export const FACT_FIELD_LABELS: Record<AddFactType, FactFieldConfig> = {
  BIRTH: {
    dateLabel: 'Date of birth', datePlaceholder: 'about 1931',
    placeLabel: 'Place of birth', placePlaceholder: 'Cork, Ireland',
    detailsLabel: 'Anything else on the record', detailsPlaceholder: 'Registered in Cork South',
  },
  DEATH: {
    dateLabel: 'Date of death', datePlaceholder: '9 November 2019',
    placeLabel: 'Place of death', placePlaceholder: 'Boston, MA',
    detailsLabel: 'Anything else on the record', detailsPlaceholder: 'Certificate seen by Sarah',
  },
  BURIAL: {
    dateLabel: 'Date of burial', datePlaceholder: '14 November 2019',
    placeLabel: 'Cemetery', placePlaceholder: 'Holyhood Cemetery, Brookline',
    detailsLabel: 'Plot or section', detailsPlaceholder: 'Section 14, with James',
  },
  IMMIGRATION: {
    dateLabel: 'Date of arrival', datePlaceholder: 'May 1952',
    fromPlaceLabel: 'Where they left', fromPlacePlaceholder: 'Cobh, Co. Cork',
    placeLabel: 'Where they arrived', placePlaceholder: 'New York, NY',
    detailsLabel: 'Ship, papers, who they travelled with', detailsPlaceholder: 'SS Britannic, steerage',
  },
  RESIDENCE: {
    dateLabel: 'Years there', datePlaceholder: '1955–2019',
    placeLabel: 'Address or town', placePlaceholder: 'Dorchester, MA',
    detailsLabel: 'Who else lived there', detailsPlaceholder: 'With James and the children',
  },
  MILITARY: {
    dateLabel: 'Years served', datePlaceholder: '1944–1946',
    placeLabel: 'Where they served', placePlaceholder: 'Italy',
    detailsLabel: 'Branch, unit, rank', detailsPlaceholder: 'US Army, 34th Infantry',
  },
  OCCUPATION: {
    dateLabel: 'Years', datePlaceholder: 'about 1949',
    placeLabel: 'Employer or workplace', placePlaceholder: "Kelly's, Dudley Street",
    detailsLabel: 'Job title', detailsPlaceholder: 'Seamstress',
  },
  EDUCATION: {
    dateLabel: 'Years', datePlaceholder: '1943–1947',
    placeLabel: 'School', placePlaceholder: 'St Aloysius, Cork',
    detailsLabel: 'What they studied, or left to do', detailsPlaceholder: 'Left at sixteen',
  },
  OTHER: {
    dateLabel: 'When', datePlaceholder: '1968',
    placeLabel: 'Where', placePlaceholder: 'Boston, MA',
    detailsLabel: 'What happened', detailsPlaceholder: 'Took over the shop lease',
    detailsFirst: true,
  },
}

/** The pre-existing generic copy, unchanged — what every type used to show
 *  and what a type outside the 9 above (MARRIAGE, DIVORCE, NATURALIZATION;
 *  none reachable from the add-fact picker, but a legacy record of any of
 *  them can still surface an EditFactForm through buildInfoRows' catch-all)
 *  keeps showing. Never silently drops a value — see this section's header
 *  comment — it just isn't in scope for the standing rule, which only
 *  applies when a value is ADDED to the enum. */
const GENERIC_FACT_FIELD_LABELS: FactFieldConfig = {
  dateLabel: 'When', placeLabel: 'Where', detailsLabel: 'Details',
}

/** Single lookup both AddFactForm (always one of the 9) and EditFactForm
 *  (any Event['type'] a legacy record might carry) go through, so neither
 *  form needs its own fallback logic. */
export function factFieldConfigFor(type: Event['type']): FactFieldConfig {
  return FACT_FIELD_LABELS[type as AddFactType] ?? GENERIC_FACT_FIELD_LABELS
}

export const NAME_TYPE_ORDER: PersonName['type'][] = [
  'BIRTH', 'MARRIED', 'RELIGIOUS', 'NICKNAME', 'ANGLICIZED', 'ALTERNATE',
]

// ---- Contacts (Task 8's ContactForm type/visibility pickers) ----
//
// A second copy of the type labels, deliberately: src/lib/db/queries/
// contacts.ts keeps its own LABELS map for the same enum, and it stays
// separate here — not because any test forbids importing it (no test does),
// but because this file is imported by the client-rendered ContactForm, and
// pulling that db-layer module in would drag contactRepo and the crypto
// module into the client bundle. tests/contact-type-labels.test.ts pins the
// two maps together; see the fuller comment above CONTACT_TYPE_LABEL below
// for why they can't be one definition and what keeps them in sync anyway.
// The order the add-contact <select> iterates. Covers all seven types, matching
// CONTACT_TYPE_LABEL — the spec originally kept phone and address out of the UI
// and was amended on 2026-08-13 to ship them deliberately; see the amendment
// note in docs/superpowers/specs/2026-08-12-contacts-design.md for what that
// buys and what it costs.
//
// Two live consequences to know before touching anything here, both recorded in
// docs/GATE-contacts.md rather than fixed:
//  - PHONE_MOBILE/PHONE_HOME normalize through normalizePhoneE164, but ADDRESS
//    has no normalization at all (repos/contacts.ts falls through to trim()), so
//    two spellings of one address get two different value_hash values. Nothing
//    breaks today — contact_tenant_hash_idx is NOT unique and nothing in src/
//    or scripts/ ever reads value_hash, so there is no dedupe to fail (this
//    comment claimed otherwise until the 2026-08-13 address review). The cost
//    is deferred and permanent: a hash cannot be recomputed without decrypting
//    the row, so any dedupe added later is silently wrong for every address
//    stored before a normalization fix.
//  - Phone entry is US-defaulted: normalizePhoneE164 hard-codes
//    defaultCountry 'US', so Irish and UK LOCAL numbers are not RECOGNISED.
//    Since 2026-08-13 they are no longer refused — an unrecognised number is
//    stored verbatim, exactly like ADDRESS above, so every number saves and
//    only the canonical E.164 rewriting (and the typo-catching that came free
//    with it) is lost. See normalizePhoneE164's note.
//  - maskContactValue whitelists EMAIL and the three socials; every other type
//    masks to a bare '•••'. That is the safe default, but it means several
//    addresses on one person are visually identical until revealed.
export const CONTACT_TYPE_ORDER: ContactMethod['type'][] = [
  'EMAIL', 'PHONE_MOBILE', 'PHONE_HOME', 'ADDRESS', 'LINKEDIN', 'FACEBOOK', 'INSTAGRAM',
]

// Wording matches src/lib/db/queries/contacts.ts's own LABELS map
// word-for-word (not just per-key coverage) — that map is what a saved row
// actually renders as (ContactRow.label), so a picker option reading
// differently from the row it produces ("Mobile phone" here, "Mobile" on
// the row) would read as a bug the moment someone compared the two. Found
// exactly that way during this task's own QA run. The two can't be one
// shared PRODUCTION definition — src/lib/db/queries/** may not import
// src/app/**, and there's no reason to do the reverse either — but a TEST
// is bound by no such rule (tests already import across this boundary
// throughout this suite), so tests/contact-type-labels.test.ts imports both
// maps directly and pins them against each other and against the full
// contact_type enum, the way tests/add-fact-options.test.ts pins
// EVENT_TYPE_LABEL. LABELS is exported test-only from its own file for
// exactly this — see the comment there.
export const CONTACT_TYPE_LABEL: Record<ContactMethod['type'], string> = {
  EMAIL: 'Email',
  PHONE_MOBILE: 'Mobile',
  PHONE_HOME: 'Home phone',
  ADDRESS: 'Address',
  LINKEDIN: 'LinkedIn',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
}

// Drives the visibility picker in BOTH of ContactForm's modes. It was add-only
// until the address review: updateContactAction took {contactId, rawValue}, so
// a contact saved as MEMBERS could never be narrowed and the only escape
// (Remove and re-add) is not undoable. Type stays create-time-only — the
// normalization and therefore value_hash are derived from it — but visibility
// is now editable, which is what makes an over-share correctable.
export const CONTACT_VISIBILITY_ORDER: ContactMethod['visibility'][] = ['MEMBERS', 'CURATORS', 'SELF']

export const CONTACT_VISIBILITY_LABEL: Record<ContactMethod['visibility'], string> = {
  MEMBERS: 'Everyone in the family',
  CURATORS: 'Curators only',
  SELF: 'Only this person',
}
