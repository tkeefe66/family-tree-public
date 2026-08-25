'use server'

import { redirect } from 'next/navigation'
import { addNameAction } from '@/lib/actions/person'
import { personPath } from '@/lib/paths'

// Same reasoning as person/new/actions.ts and details/_components/actions.ts:
// @/lib/actions/person.ts's functions are plain async functions, not
// themselves 'use server' — this route-local file is the actual Server
// Action MarriedNameForm's <form action> invokes.
export type MarriedNameFormState = { error: string | null }

// The workflow's one write, always shaped the same way per the brief:
// type MARRIED, always made preferred. Everything that turns this into a
// visible "née" — demoting the old preferred (birth) name, recording the
// revision — already happens inside nameRepo.add/addNameAction; this
// function only supplies the two inputs the guided form collects.
// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitMarriedName(
  slug: string,
  _prevState: MarriedNameFormState,
  formData: FormData,
): Promise<MarriedNameFormState> {
  const personId = String(formData.get('personId') ?? '')
  const given = String(formData.get('given') ?? '').trim()
  if (given === '') return { error: 'First name is required.' }
  const surname = String(formData.get('surname') ?? '').trim()

  const result = await addNameAction(slug, {
    personId, type: 'MARRIED', given, surname: surname || undefined, makePreferred: true,
  })
  if (!result.ok) return { error: result.error }
  // redirect() sits outside any try/catch — Next implements it by throwing,
  // and a catch here would swallow the navigation (same rule the sibling
  // add/[relation] action documents).
  redirect(personPath(slug, personId))
}
