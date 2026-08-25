'use server'

import { redirect } from 'next/navigation'
import { sendInviteAction } from '@/lib/actions/invites'
import { invitesPath } from '@/lib/paths'

// Route-local 'use server' layer, same as person/new/actions.ts and
// details/_components/actions.ts — @/lib/actions/invites.ts holds plain async
// functions, so a client form island cannot invoke them as a <form action>
// directly.
//
// Only the TYPE below crosses into InviteForm. A value exported from a
// 'use server' module and imported by a 'use client' one is undefined at
// runtime in this stack, and neither tsc nor `next build` says a word.

export type InviteFormState = { error: string | null; link: string | null }

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitInvite(
  slug: string,
  _prevState: InviteFormState,
  formData: FormData,
): Promise<InviteFormState> {
  const personId = String(formData.get('personId') ?? '')
  const email = String(formData.get('email') ?? '').trim()

  // The pressed submit button's own name/value. Two buttons post this one
  // form and which was pressed IS the choice, so it arrives as form data like
  // any other field. Compared against the literal rather than cast: an absent
  // value (a form submitted by pressing Enter in the email field, which names
  // no submitter) or a tampered one falls through to 'email', the path that
  // hands the sender nothing.
  const deliver = formData.get('deliver') === 'link' ? 'link' : 'email'

  // sendInviteAction re-validates the address itself (EMAIL_RE) and owns every
  // other rule — already a member, already invited, person removed or claimed,
  // rate limit. This layer deliberately adds no second opinion beyond catching
  // a wholly empty submit, so the two can never disagree about what is valid.
  // Only the email path needs an address here. An empty one on the link path
  // is the OPEN invite — the whole point of that button — so it must fall
  // through to the server rather than being refused by this layer.
  if (email === '' && deliver === 'email') {
    return { error: 'Enter an email address.', link: null }
  }

  const result = await sendInviteAction(slug, { personId, email, deliver })
  if (!result.ok) return { error: result.error, link: null }

  // Link mode must NOT redirect. The token is in this response and nowhere
  // else — the row stores only sha256(token) — so navigating away is exactly
  // what destroys it. The form renders the link instead, and /invites carries
  // a reissue action for the reader who closes the tab anyway.
  if (deliver === 'link') return { error: null, link: result.data.link }

  // Outside any try: Next implements redirect() by throwing, so a catch around
  // this would swallow the navigation and leave the user on a form that looks
  // like it did nothing. /invites is where the new PENDING row now lives, and
  // it renders fresh on its own next request, so no revalidatePath is needed.
  redirect(invitesPath(slug))
}
