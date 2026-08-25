'use server'

import { revalidatePath } from 'next/cache'
import { updateUnionDetailsAction, type UpdateUnionDetailsInput } from '@/lib/actions/family'
import { UNION_TYPE_OPTIONS } from '../../labels'
import { unionPath, personPath, personDetailsPath } from '@/lib/paths'
import type { FamilyUnion } from '@/lib/db/repos'

// The library actions in @/lib/actions/* are plain async functions, not
// 'use server' themselves, so a client form island can't invoke them as a
// <form action>. This is the thin route-local layer that actually is the
// Server Action — same pattern as person/[id]/details/_components/actions.ts.
//
// revalidatePath on success is required, not optional: per Next 16's Server
// Actions guide, an action that does none of revalidatePath/revalidateTag/
// redirect/cookie-mutation does NOT re-render the current route, so the write
// would land and the page would keep showing stale values.

export type UnionFormState = { error: string | null }
const OK: UnionFormState = { error: null }

/** A <select>'s posted value is untrusted text; anything outside the enum
 * falls back to UNKNOWN for the same reason parseGender falls back to 'U'. */
function parseUnionType(value: FormDataEntryValue | null): FamilyUnion['type'] {
  return UNION_TYPE_OPTIONS.includes(value as FamilyUnion['type'])
    ? (value as FamilyUnion['type'])
    : 'UNKNOWN'
}

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitUnionEdit(
  slug: string,
  _prevState: UnionFormState,
  formData: FormData,
): Promise<UnionFormState> {
  const unionId = String(formData.get('unionId') ?? '')
  const type = parseUnionType(formData.get('type'))

  // The marriage and divorce sections only render for a marriage, so their
  // absence means "the form did not offer these" — leave what is stored
  // alone. Present means a full patch of that event's own fields, blank
  // included, so "clear this" travels the same path as "change this" (the
  // rule submitEditFact already follows for person facts).
  const patch: UpdateUnionDetailsInput = {
    unionId,
    type,
    isCurrent: formData.get('isCurrent') === 'on',
  }
  if (formData.get('marriageDate') !== null) {
    patch.marriage = {
      date: { text: String(formData.get('marriageDate') ?? '') },
      placeText: String(formData.get('marriagePlace') ?? ''),
    }
  }
  if (formData.get('divorceDate') !== null) {
    patch.divorce = {
      date: { text: String(formData.get('divorceDate') ?? '') },
      placeText: String(formData.get('divorcePlace') ?? ''),
    }
  }

  const result = await updateUnionDetailsAction(slug, patch)
  if (!result.ok) return { error: result.error }
  revalidatePath(unionPath(slug, unionId))
  // Both partners' tree views print this union's line and derived status.
  for (const personId of [formData.get('partnerAId'), formData.get('partnerBId')]) {
    if (typeof personId === 'string' && personId !== '') {
      revalidatePath(personPath(slug, personId))
      revalidatePath(personDetailsPath(slug, personId))
    }
  }
  return OK
}
