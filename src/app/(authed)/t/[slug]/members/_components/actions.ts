'use server'

import { revalidatePath } from 'next/cache'
import { removeMemberAction, changeMemberRoleAction } from '@/lib/actions/members'
import { membersPath } from '@/lib/paths'

export type RemoveMemberFormState = { error: string | null }

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitRemoveMember(
  slug: string,
  _prevState: RemoveMemberFormState,
  formData: FormData,
): Promise<RemoveMemberFormState> {
  const userId = String(formData.get('userId') ?? '')
  if (!userId) return { error: 'No member chosen.' }

  const result = await removeMemberAction(slug, { userId })
  if (!result.ok) return { error: result.error }

  // No redirect: the reader stays on the list and watches the row disappear,
  // which is the confirmation. Removing access has no undo, so bouncing them
  // somewhere else would hide the one thing they should check.
  revalidatePath(membersPath(slug))
  return { error: null }
}

export type ChangeRoleFormState = { error: string | null }

export async function submitChangeRole(
  slug: string,
  _prevState: ChangeRoleFormState,
  formData: FormData,
): Promise<ChangeRoleFormState> {
  const userId = String(formData.get('userId') ?? '')
  const role = String(formData.get('role') ?? '')
  if (!userId) return { error: 'No member chosen.' }
  if (role !== 'CURATOR' && role !== 'MEMBER') return { error: 'Unknown role.' }

  const result = await changeMemberRoleAction(slug, { userId, role })
  if (!result.ok) return { error: result.error }

  revalidatePath(membersPath(slug))
  return { error: null }
}
