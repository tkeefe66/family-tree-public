'use server'

import { revalidatePath } from 'next/cache'
import { reissueInviteAction, revokeInviteAction } from '@/lib/actions/invites'
import { invitesPath } from '@/lib/paths'

// Same reasoning as details/_components/actions.ts: the library actions in
// @/lib/actions/* are plain async functions, not themselves 'use server', so
// a client island can't invoke them as a <form action>. This route-local file
// is the actual Server Action RevokeButton posts to.
//
// Only a TYPE ever crosses to RevokeButton from here (RevokeFormState).
// Exporting a value from a 'use server' module into a 'use client' one is
// undefined at runtime in this stack and invisible to tsc and the build.

export type RevokeFormState = { error: string | null }

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitRevoke(
  slug: string,
  _prevState: RevokeFormState,
  formData: FormData,
): Promise<RevokeFormState> {
  const inviteId = String(formData.get('inviteId') ?? '')

  const result = await revokeInviteAction(slug, { inviteId })
  if (!result.ok) return { error: result.error }

  // The revoked invite stays in the list — it just reads "Cancelled" now — so
  // this is a re-render of the current route, not a navigation. Without the
  // revalidate, the mutation succeeds and the row keeps showing "Waiting to be
  // accepted" until a manual reload (see the Next 16 server-actions guide,
  // "A single response carries data and UI").
  revalidatePath(invitesPath(slug))
  return { error: null }
}

export type ReissueFormState = { error: string | null; link: string | null }

export async function submitReissue(
  slug: string,
  _prevState: ReissueFormState,
  formData: FormData,
): Promise<ReissueFormState> {
  const inviteId = String(formData.get('inviteId') ?? '')

  const result = await reissueInviteAction(slug, { inviteId })
  if (!result.ok) return { error: result.error, link: null }

  // No revalidatePath here, deliberately — the opposite of submitRevoke above.
  // Re-rendering this route now would flip the row that owns this island from
  // "Waiting to be accepted" to "Cancelled", which drops the Cancel/New-link
  // actions from its cell and unmounts the component holding the only copy of
  // the link. NewLinkButton refreshes the route itself once the reader has
  // dismissed the link, which is the same update a moment later and after the
  // one thing worth keeping has been read.
  return { error: null, link: result.data.link }
}
