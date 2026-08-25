import type { Person, Takedown } from '@/lib/db/repos'
import type { MaritalStatus } from '@/lib/domain/marital-status'
import type { MarriageDetails } from '@/lib/db/queries/profile'

// Every string a reader sees for the two enum-valued person attributes
// (gender, marital status), plus the two composed lines the focus page
// renders from them. Shared by server components (person/[id]/page.tsx,
// details/page.tsx) AND client form islands (NewPersonForm, RelativeForm,
// MaritalStatusForm), which is exactly why it is a plain module with no
// 'use server' directive: value exports out of a server module cross the
// 'use client' boundary as `undefined` at runtime, with no compile error.
// Same shape and reasoning as (authed)/invites/status-label.ts.
//
// The maps are total `Record`s rather than switches: widening either enum
// then fails at `tsc` here instead of rendering `undefined` in a heading.

export type Gender = Person['sexAtBirth']

/** Every value the column accepts. This is the PARSE whitelist, not the picker
 * — a value already stored must keep round-tripping even when the forms no
 * longer offer it. */
export const GENDER_OPTIONS: readonly Gender[] = [
  'F', 'M', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U',
] as const

/** What the add-person forms actually offer, and only the positive answers.
 *
 * "Unknown" is not a choice a reader should have to make: leaving the group
 * blank records it, because parseGender maps anything absent to 'U' and the
 * profile already renders that as "Gender not recorded". Genealogy needs that
 * state constantly — a name in a census with no sex written down — and asking
 * someone to click "Unknown" to express it turns an absence into a decision.
 *
 * "Prefer not to say" is dropped from the picker for a different reason: it is
 * a living person's privacy preference rather than a fact about them, and
 * nothing in the app treats it differently from Unknown. Rows already holding
 * it still render, since GENDER_LABEL stays total over the enum. */
export const GENDER_CHOICES: readonly Gender[] = ['F', 'M', 'NONBINARY', 'OTHER'] as const

/** Labels for the *choice* — what the radio next to the dot says. */
export const GENDER_LABEL: Record<Gender, string> = {
  F: 'Female',
  M: 'Male',
  NONBINARY: 'Non-binary',
  OTHER: 'Other',
  UNDISCLOSED: 'Prefer not to say',
  U: 'Unknown',
}

/** Labels for the *statement* on the profile summary, where the line stands
 * alone with no field name in front of it. Only 'U' differs from
 * GENDER_LABEL: a bare "Unknown" under a person's name reads as an assertion
 * about them rather than about the record. */
export const GENDER_SUMMARY_LABEL: Record<Gender, string> = {
  ...GENDER_LABEL,
  U: 'Gender not recorded',
}

/** The single gate every gender radio's posted value passes through. A form
 * field is untrusted text, so anything outside the enum collapses to 'U' —
 * but the accepted set is now the full column enum, not just M/F, which is
 * the whole point: a narrower check here silently drops NONBINARY/OTHER/
 * UNDISCLOSED on save with no type error anywhere. */
export function parseGender(value: FormDataEntryValue | null): Gender {
  return GENDER_OPTIONS.includes(value as Gender) ? (value as Gender) : 'U'
}

export const MARITAL_STATUS_OPTIONS: readonly MaritalStatus[] = [
  'SINGLE', 'MARRIED', 'PARTNERED', 'WIDOWED', 'DIVORCED', 'UNKNOWN',
] as const

export const MARITAL_STATUS_LABEL: Record<MaritalStatus, string> = {
  SINGLE: 'Single',
  MARRIED: 'Married',
  PARTNERED: 'Partnered',
  WIDOWED: 'Widowed',
  DIVORCED: 'Divorced',
  UNKNOWN: 'Unknown',
}

/** The profile line. `isDerived` false means a human overrode what the tree
 * says, and the UI has to admit that rather than let the override quietly
 * pass as fact (see isDerived's own doc comment in marital-status.ts). */
export function maritalStatusText(status: MaritalStatus, isDerived: boolean): string {
  const base = status === 'UNKNOWN' ? 'Marital status not recorded' : MARITAL_STATUS_LABEL[status]
  return isDerived ? base : `${base} (set manually)`
}

/** "Mary Keefe (née Sullivan)". maidenName is already null unless a MARRIED
 * name is preferred over a *different* birth surname (maidenNameFor in
 * profile.ts), so there is nothing left to decide here. */
export function displayNameWithMaiden(displayName: string, maidenName: string | null): string {
  return maidenName ? `${displayName} (née ${maidenName})` : displayName
}

/** Every value the `verification_method` enum accepts (schema.ts's
 * verificationMethodEnum), hand-typed against it rather than derived at
 * runtime — same convention as GENDER_OPTIONS above. The enum exists so a
 * curator records HOW they know a request is genuine without writing down
 * the identifying detail itself (schema.ts's comment on the `takedown`
 * table explains why: a free-text "how I verified" field is exactly the
 * narrative the spec withdrew, reinvented under a new name). */
export const VERIFICATION_METHOD_OPTIONS: readonly Takedown['verificationMethod'][] = [
  'KNOWN_TO_CURATOR', 'EMAIL_ON_FILE', 'PHONE_ON_FILE', 'IN_PERSON', 'OTHER',
] as const

export const VERIFICATION_METHOD_LABEL: Record<Takedown['verificationMethod'], string> = {
  KNOWN_TO_CURATOR: 'I know them personally',
  EMAIL_ON_FILE: 'Confirmed by the email on file',
  PHONE_ON_FILE: 'Confirmed by the phone number on file',
  IN_PERSON: 'Confirmed in person',
  OTHER: 'Other',
}

/** The children-group header for one union. A recorded marriage outranks the
 * partner's name — the partner already has their own tile in the row above,
 * whereas the wedding appears nowhere else on this page.
 *
 * partnerName is nullable on purpose and NOT interchangeable with "no
 * marriage": a WIDOWED person whose deceased spouse was soft-deleted has a
 * live union with no partner card at all, so every branch here has to stand
 * without a name to put in it. */
export function unionLine(marriage: MarriageDetails | null, partnerName: string | null): string {
  const dateText = marriage?.dateText ?? null
  const placeText = marriage?.placeText ?? null
  if (dateText && placeText) return `Married ${dateText} · ${placeText}`
  if (dateText) return `Married ${dateText}`
  // "Married at" rather than the bare separator: a place with no date reads
  // as a sentence, not as a half-empty template.
  if (placeText) return `Married at ${placeText}`
  return partnerName ? `With ${partnerName}` : 'Partner not recorded'
}
