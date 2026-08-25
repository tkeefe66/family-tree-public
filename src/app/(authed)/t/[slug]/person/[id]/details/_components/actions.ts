'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import {
  addNameAction, updateNameAction, setPreferredNameAction, addEventAction, updateEventAction, softDeletePersonAction,
  updatePersonAction, type AddNameInput, type AddEventInput,
} from '@/lib/actions/person'
import { addStoryAction, updateStoryAction, removeStoryAction } from '@/lib/actions/story'
import {
  addContactAction, updateContactAction, suppressContactAction, revealContactAction,
  type AddContactInput,
  type UpdateContactInput,
} from '@/lib/actions/contacts'
import {
  takedownPersonAction, retractTakedownAction, type TakedownPersonInput, type TakedownResult,
} from '@/lib/actions/takedown'
import { mintUploadUrlAction, confirmRecordingAction } from '@/lib/actions/ingest'
import { runInTenant, type ActionResult } from '@/lib/actions/context'
import type { StoryPrompt } from '@/lib/db/repos'
import type { MaritalStatus } from '@/lib/domain/marital-status'
import { unionIdsForPerson } from '@/lib/db/queries/union'
import {
  personDetailsPath, personPath, treePath, invitesPath, membersPath, unionPath,
} from '@/lib/paths'
import { MARITAL_STATUS_OPTIONS } from '../../../labels'

// The library actions in @/lib/actions/* are plain async functions (not
// themselves 'use server' — see person.ts/undo.ts), so a client form island
// can't invoke them directly as a <form action>. This file is the thin,
// route-local 'use server' layer that actually is the Server Action the
// forms below invoke — same pattern as person/new/actions.ts (Task 8).
//
// Every wrapper here calls revalidatePath() on success before returning:
// per Next 16's Server Actions guide (node_modules/next/dist/docs/01-app/
// 02-guides/server-actions.md, "A single response carries data and UI"),
// an action that does none of revalidatePath/revalidateTag/redirect/cookie
// mutation does NOT re-render the current route — the mutation would
// succeed but the page would keep showing stale data until a manual
// navigation. That's a behavior change from earlier Next versions this
// codebase's training data assumes, per AGENTS.md's warning at the repo
// root.

// `slug` is the first parameter of every wrapper below, ahead of
// useActionState's own (prevState, formData). The client island binds it —
// `submitAddName.bind(null, slug)` — which is Next's documented way to hand a
// Server Action an argument that is not a form field (forms guide, "Passing
// additional arguments"). It names the tree the write belongs to, so the
// action layer resolves membership in THAT tree instead of guessing one from
// the session.

export type DetailsFormState = { error: string | null }
const OK: DetailsFormState = { error: null }

/** FormData.get() returns null for a missing key vs '' for a present-but-
 * empty field; this collapses both "missing" and "blank" to undefined,
 * which is what the optional string fields on AddNameInput/AddEventInput
 * expect for "not supplied". */
function optionalText(formData: FormData, key: string): string | undefined {
  const value = formData.get(key)
  if (value === null) return undefined
  const trimmed = String(value).trim()
  return trimmed === '' ? undefined : trimmed
}

export async function submitAddName(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const given = String(formData.get('given') ?? '').trim()
  if (given === '') return { error: 'Given name is required.' }

  const result = await addNameAction(slug, {
    personId,
    type: (formData.get('type') as AddNameInput['type']) || 'ALTERNATE',
    given,
    middle: optionalText(formData, 'middle'),
    surname: optionalText(formData, 'surname'),
    suffix: optionalText(formData, 'suffix'),
    makePreferred: formData.get('makePreferred') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

/** Corrects an existing name. Distinct from submitAddName, which records a
 *  DIFFERENT name for the same person — a married name, a nickname. Adding was
 *  the only thing on offer until 2026-08-14, so fixing a misspelling meant
 *  leaving the misspelling on the record beside its replacement. */
export async function submitEditName(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const nameId = String(formData.get('nameId') ?? '')
  const given = String(formData.get('given') ?? '').trim()
  // Same rule as submitAddName: a name with no given part is not a name.
  if (given === '') return { error: 'First name is required.' }

  const result = await updateNameAction(slug, {
    nameId,
    type: (formData.get('type') as AddNameInput['type']) || undefined,
    given,
    middle: optionalText(formData, 'middle'),
    surname: optionalText(formData, 'surname'),
    suffix: optionalText(formData, 'suffix'),
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  // The name shows on the profile and in the tree, not only here.
  revalidatePath(personPath(slug, personId))
  revalidatePath(treePath(slug))
  return OK
}

export async function submitMakePreferred(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const nameId = String(formData.get('nameId') ?? '')

  const result = await setPreferredNameAction(slug, { nameId })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

/** Gender and Notes are plain person columns. updatePersonAction has accepted
 *  both since it was written; until 2026-08-14 nothing in the UI called it with
 *  either, so they were set at creation and never again. Separate wrappers so a
 *  notes edit never resubmits a gender, and vice versa — an unchanged field
 *  passed through would still be compared and could still write a revision. */
export async function submitGender(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const sex = formData.get('sex')
  if (typeof sex !== 'string' || sex === '') return { error: 'Choose a gender.' }

  const result = await updatePersonAction(slug, { personId, sex: sex as never })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  revalidatePath(personPath(slug, personId))
  return OK
}

export async function submitNotes(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  // Blank clears the note rather than being ignored — the same "submitting an
  // empty field means remove it" rule submitEditFact follows for place and
  // description. Without it there would be no way to retract a note.
  const notes = String(formData.get('notes') ?? '').trim()

  const result = await updatePersonAction(slug, { personId, notes })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

export async function submitAddFact(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const type = formData.get('type') as AddEventInput['type']
  const dateText = String(formData.get('date') ?? '')

  const result = await addEventAction(slug, {
    subjectType: 'PERSON',
    subjectId: personId,
    type,
    date: dateText.trim() ? { text: dateText } : undefined,
    placeText: optionalText(formData, 'place'),
    // Only meaningful for IMMIGRATION (AddFactForm only renders the field
    // then) — _addEvent ignores it for every other type, same as placeText
    // never applies to a row with no place field.
    fromPlaceText: optionalText(formData, 'fromPlace'),
    description: optionalText(formData, 'description'),
    makePreferred: formData.get('makePreferred') === 'on',
    isUncertain: formData.get('isUncertain') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

// Edit always resends date/place/description together as a full patch of
// this one assertion's own fields (never mixes stale and fresh values) —
// same rule updateEventAction's own doc comment states for the date fields
// specifically; applied here to place/description too so "clear this
// field" (submit it blank) works the same way as "change this field".
export async function submitEditFact(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const eventId = String(formData.get('eventId') ?? '')
  const dateText = String(formData.get('date') ?? '')
  const placeText = String(formData.get('place') ?? '')
  // '' when EditFactForm didn't render the field at all (every type but
  // IMMIGRATION) — formData.get returns null there, and `?? ''` collapses
  // that the same way placeText/description above always have. _updateEvent
  // gates fromPlaceText on the existing event's own type being IMMIGRATION,
  // so resending '' for every other type is inert, same as it would be for
  // placeText on a type with no place.
  const fromPlaceText = String(formData.get('fromPlace') ?? '')
  const description = String(formData.get('description') ?? '')

  const result = await updateEventAction(slug, {
    eventId,
    date: { text: dateText },
    placeText,
    fromPlaceText,
    description,
    isUncertain: formData.get('isUncertain') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

// ---- Memories (Personality / Stories) ----
//
// Same wrapper shape as the facts/names actions above, and the same
// revalidatePath rule from this file's header comment. addStoryAction /
// updateStoryAction / removeStoryAction (Task 3) enforce authorship
// themselves via _assertMayEditStory — these wrappers pass input through,
// they don't re-check who may write.

export async function submitAddMemory(
  slug: string,
  _prevState: DetailsFormState, formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const prompt = formData.get('prompt') as StoryPrompt
  const bodyText = String(formData.get('bodyText') ?? '')
  const yearRaw = String(formData.get('aboutYear') ?? '').trim()
  const result = await addStoryAction(slug, {
    personId,
    prompt,
    title: optionalText(formData, 'title'),
    bodyText,
    aboutYear: /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : undefined,
    isUncertain: formData.get('isUncertain') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

// Edit resends title/bodyText/aboutYear as a full patch every time (same
// "clear this field by resubmitting it blank" rule submitEditFact's own
// comment states) rather than collapsing a blank field to "leave unchanged"
// the way optionalText does for ADD — an ADD's blank title truly means "none
// given," but an EDIT's blank title means "take the title away."
export async function submitEditMemory(
  slug: string,
  _prevState: DetailsFormState, formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const storyId = String(formData.get('storyId') ?? '')
  const bodyText = String(formData.get('bodyText') ?? '')
  const yearRaw = String(formData.get('aboutYear') ?? '').trim()

  const result = await updateStoryAction(slug, {
    storyId,
    title: String(formData.get('title') ?? ''),
    bodyText,
    aboutYear: /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null,
    isUncertain: formData.get('isUncertain') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

export async function submitRemoveMemory(
  slug: string,
  _prevState: DetailsFormState, formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const storyId = String(formData.get('storyId') ?? '')

  const result = await removeStoryAction(slug, { storyId })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

// The override control. An empty select value means "derive from the tree",
// which is `null` — NOT `undefined`, which _updatePerson reads as "leave the
// stored override alone" and would make "go back to derived" a no-op. Any
// unrecognized string falls to null for the same reason a bad gender falls
// to 'U': a <select>'s posted value is untrusted text.
export async function submitMaritalStatus(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const raw = String(formData.get('override') ?? '')
  const maritalStatusOverride: MaritalStatus | null =
    MARITAL_STATUS_OPTIONS.includes(raw as MaritalStatus) ? (raw as MaritalStatus) : null

  const result = await updatePersonAction(slug, { personId, maritalStatusOverride })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  // The focus page prints the status too, and it is where the user goes
  // next — without this it keeps serving the pre-override render.
  revalidatePath(personPath(slug, personId))
  return OK
}

export async function submitRemovePerson(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')

  const result = await softDeletePersonAction(slug, { personId })
  if (!result.ok) return { error: result.error }
  // A real navigation away from the details page — no revalidatePath
  // needed, the destination route renders fresh on its own next request.
  // The tree this person belonged to, not the chooser: the page is gone, the
  // tree is not, and a user in two trees would otherwise be dumped out of the
  // one they were working in.
  redirect(treePath(slug))
}

// ---- Takedown (Task 10) ----
//
// Unlike submitRemovePerson, neither wrapper below redirects. redirect()
// would throw before the caller ever saw the cascade's result, and
// TakedownDialog needs that result's `note` — the whole reason the cascade
// returns a note instead of throwing is so the curator can be told what it
// skipped. So both stay on whatever page invoked them and revalidate every
// path the cascade (or its retraction) could have changed instead: the
// person's own two pages, the tree, the invites list (Task 8b nulls the "As"
// name and email for a live takedown), the members list (Task 8c masks the
// display name; the non-self branch also deletes the membership row
// outright), and every union this person is a partner in (Task 8/8b: the
// union page's partner cards, and its marriage/divorce facts, both key off
// takedownRepo.liveFor). unionIdsForPerson has no liveness filter of its own,
// so it returns the same rows whether read just before or just after the
// cascade runs.
async function revalidateTakedownPaths(slug: string, personId: string): Promise<void> {
  revalidatePath(personPath(slug, personId))
  revalidatePath(personDetailsPath(slug, personId))
  revalidatePath(treePath(slug))
  revalidatePath(invitesPath(slug))
  revalidatePath(membersPath(slug))
  const unionIds = await runInTenant(slug, (tx) => unionIdsForPerson(tx, personId))
  for (const unionId of unionIds) revalidatePath(unionPath(slug, unionId))
}

export type SubmitTakedownInput = {
  personId: string
  /** yyyy-mm-dd from <input type="date">, parsed here rather than in the
   *  client — the client never needs a Date object, only a string to submit. */
  requestedAt: string
  verificationMethod: TakedownPersonInput['verificationMethod']
  /** '' and undefined both mean "none supplied" — collapsed the same way
   *  optionalText() collapses a blank field for every other add/edit form in
   *  this file. */
  verificationRef?: string
}

// Not a <form action> — TakedownDialog calls this directly inside a
// transition, same reason submitRevealContact does: the payload isn't a
// single FormData shape a plain <form> naturally produces (a Date, an enum,
// an optional string), and the caller needs the resolved TakedownResult
// (specifically `note` and `membership`) to decide what to show next, not
// just an error string. See TakedownDialog.tsx for what it does with the
// result.
export async function submitTakedown(
  slug: string,
  input: SubmitTakedownInput,
): Promise<ActionResult<TakedownResult>> {
  const ref = input.verificationRef?.trim()
  const result = await takedownPersonAction(slug, {
    personId: input.personId,
    requestedAt: new Date(input.requestedAt),
    verificationMethod: input.verificationMethod,
    verificationRef: ref ? ref : null,
  })
  if (!result.ok) return result
  await revalidateTakedownPaths(slug, input.personId)
  return result
}

// The retract control (details/page.tsx's takedown banner) IS a plain
// <form>, unlike submitTakedown above: retraction has no fields to collect
// beyond the id already on the page, and it always runs on the details page
// it's rendered from — a page that never 404s under a live takedown (Task 8:
// getPersonBundleForDetails skips the liveness gate on purpose), so the
// ordinary useActionState + revalidatePath pattern this file uses everywhere
// else works fine here, with nothing to hand back but an error.
export async function submitRetractTakedown(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')

  const result = await retractTakedownAction(slug, { personId })
  if (!result.ok) return { error: result.error }
  await revalidateTakedownPaths(slug, personId)
  return OK
}

// ---- Contacts (Task 8) ----
//
// Same wrapper shape as everything above: the client island can't call
// @/lib/actions/contacts directly (that file has no 'use server' of its own
// and pulls in server-only code — crypto, the DB pool — that must never
// reach the client bundle), so these are the thin 'use server' layer that
// actually is the Server Action each form invokes.

export async function submitAddContact(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')

  const result = await addContactAction(slug, {
    personId,
    type: formData.get('type') as AddContactInput['type'],
    rawValue: String(formData.get('rawValue') ?? ''),
    visibility: formData.get('visibility') as AddContactInput['visibility'],
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

export async function submitUpdateContact(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const contactId = String(formData.get('contactId') ?? '')
  const rawValue = String(formData.get('rawValue') ?? '')
  // Absent (a caller that never rendered the select) and present-but-unchanged
  // are different things: undefined leaves visibility alone, a value sets it.
  // _updateContact refuses the case where both this and rawValue are empty.
  const visibility = formData.get('visibility')

  const result = await updateContactAction(slug, {
    contactId,
    rawValue,
    visibility: visibility === null
      ? undefined
      : String(visibility) as UpdateContactInput['visibility'],
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

export async function submitSuppressContact(
  slug: string,
  _prevState: DetailsFormState,
  formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const contactId = String(formData.get('contactId') ?? '')

  const result = await suppressContactAction(slug, { contactId })
  if (!result.ok) return { error: result.error }
  revalidatePath(personDetailsPath(slug, personId))
  return OK
}

// Not a <form action> — RevealButton calls this directly inside a
// transition, so it takes a plain typed argument instead of FormData. A
// 'use server' export is a Server Action regardless of its signature; the
// FormData shape above is only what <form action={fn}> requires for
// progressive enhancement, which a reveal (state-only, JS-required by
// nature) doesn't need. No revalidatePath: revealing doesn't change
// anything this page renders (contact_access has no UI here), and the
// return type carries the revealed value straight through — collapsing it
// into DetailsFormState's error-only shape would have nowhere to put it.
export async function submitRevealContact(
  slug: string,
  input: { contactId: string },
): Promise<ActionResult<{ value: string }>> {
  return revealContactAction(slug, input)
}

// ---- Audio ingest (Task 12) ----
//
// Same reason as submitRevealContact just above: RecordEntry calls these
// directly (not via a <form>), and @/lib/actions/ingest has no 'use server'
// of its own — these are the thin route-local wrappers that actually are
// the Server Actions the client component invokes.

export async function requestUploadUrl(
  slug: string,
  contentType: string,
): Promise<ActionResult<{ uploadUrl: string; r2Key: string }>> {
  return mintUploadUrlAction(slug, contentType)
}

export async function confirmUpload(
  slug: string,
  personId: string,
  r2Key: string,
): Promise<ActionResult<{ recordingId: string }>> {
  return confirmRecordingAction(slug, { personId, r2Key })
}
