'use server'

import { redirect } from 'next/navigation'
import { createPersonAction, updatePersonAction } from '@/lib/actions/person'
import { parseGender } from '../labels'
import { personPath } from '@/lib/paths'

// A 'use server' file may only export async functions (non-async/type
// exports break the build) — see src/lib/actions/person.ts, which can't
// carry this directive itself because it also exports types/other actions.
// This is the thin, route-local wrapper that actually is the Server Action
// the form invokes; it composes two already-tested actions rather than
// reimplementing either.
//
// The gender radio's posted value goes through parseGender (shared with the
// add-relative action) instead of a local M/F check: the two used to have
// their own copies, and a copy that accepts less than the column does drops
// the widened values on save without a type error anywhere.
export type NewPersonFormState = { error: string | null }

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitNewPerson(
  slug: string,
  _prevState: NewPersonFormState,
  formData: FormData,
): Promise<NewPersonFormState> {
  const given = String(formData.get('given') ?? '')
  const middle = String(formData.get('middle') ?? '').trim()
  const preferred = String(formData.get('preferred') ?? '').trim()
  const surname = String(formData.get('surname') ?? '').trim()
  const birthSurname = String(formData.get('birthSurname') ?? '').trim()
  const birthText = String(formData.get('birth') ?? '')
  const birthPlaceText = String(formData.get('birthPlace') ?? '').trim()
  const notes = String(formData.get('notes') ?? '').trim()
  const isSelf = formData.get('isSelf') === '1'
  const sex = parseGender(formData.get('sex'))

  const result = await createPersonAction(slug, {
    given,
    middle: middle || undefined,
    preferred: preferred || undefined,
    surname: surname || undefined,
    birthSurname: birthSurname || undefined,
    sex,
    birth: birthText.trim() ? { text: birthText } : undefined,
    birthPlaceText: birthPlaceText || undefined,
    isSelf,
  })

  if (!result.ok) {
    return { error: result.error }
  }

  // Notes has no home in createPersonAction's input (it's a plain-text
  // person field, not part of the name/birth capture-first path) — set it
  // with a follow-up updatePersonAction instead of widening createPerson's
  // contract for one optional field. If this second call fails, the person
  // was still created successfully; wrapAction already logs the failure
  // server-side, and redirecting the user to their new person page (where
  // notes can be added again via Task 9's details editor) beats blocking
  // on a secondary field.
  if (notes) {
    await updatePersonAction(slug, { personId: result.data.personId, notes })
  }

  redirect(personPath(slug, result.data.personId))
}
