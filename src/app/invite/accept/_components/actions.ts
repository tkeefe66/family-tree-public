'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { acceptInvite, acceptOpenInvite } from '@/lib/actions/invites'
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth/sessions'
import { recordConsentIfNeeded } from '@/lib/consent'
import { clientIpFromHeaders } from '@/lib/auth/client-ip'
import { getCurrentUser } from '@/lib/auth/current'
import {
  PENDING_INVITE_COOKIE,
  pendingInviteCookieOptions,
  clearedPendingInviteCookieOptions,
} from '@/lib/invites/pending-cookie'
import { ActionError } from '@/lib/actions/context'
import { treePath } from '@/lib/paths'

// This is the only place an invite is actually consumed, and it is reachable
// only by POST — a Server Action always runs as a POST against the page that
// invoked it. The accept page's GET does nothing but preview. That split is
// the whole security design: the token rides in the query string, so a browser
// prefetch, a link-preview bot in a mail client, or a Referer leak would
// otherwise burn the invite and mint a session nobody asked for.
//
// Only AcceptState crosses to AcceptForm — a type, never a value.

export type AcceptState = { error: string | null }

export async function submitAccept(
  _prevState: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const token = String(formData.get('token') ?? '')

  try {
    // acceptInvite binds the new session to the INVITED address, not to
    // whatever session is already in this browser — see its header comment.
    const { userId, sessionToken } = await acceptInvite(token)
    // An invitee never passes through the magic-link or Google routes on this
    // path — acceptInvite mints the session itself — so without this they would
    // hold an account and no consent row at all. It stays BEFORE the cookie is
    // set: on a failure the invite is already consumed and the membership made,
    // but the cookie never gets written, so nobody ends up signed in without a
    // consent row. Its own catch, rather than the outer one, because "nothing
    // was saved" would be a lie here — a great deal was saved.
    try {
      await recordConsentIfNeeded(userId, clientIpFromHeaders(await headers()))
    } catch (e) {
      console.error('submitAccept: consent record failed after invite was consumed', e)
      return {
        error: "You've joined the tree, but we couldn't finish recording your "
          + 'acceptance. Sign in with the invited email address to continue.',
      }
    }
    const store = await cookies()
    store.set(SESSION_COOKIE, sessionToken, sessionCookieOptions())
  } catch (e) {
    if (e instanceof ActionError) return { error: e.message }
    console.error('submitAccept: unexpected error', e)
    return { error: 'Something went wrong — nothing was saved.' }
  }

  // Outside the try, and it has to be: Next implements redirect() by throwing,
  // so a catch wrapped around it would swallow the navigation — the invite
  // would be consumed and the session set, and the user would sit on the
  // accept page as though nothing had happened.
  redirect('/app')
}

/** Signed-out visitor on an OPEN invite: stash the token and send them to sign
 *  in. Consumes nothing — the invite is still PENDING when they come back, and
 *  an abandoned sign-in leaves it that way. */
export async function startOpenAccept(
  _prevState: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const token = String(formData.get('token') ?? '')
  if (token === '') return { error: 'That link is no longer valid.' }

  const store = await cookies()
  store.set(PENDING_INVITE_COOKIE, token, pendingInviteCookieOptions())

  // Outside any try, same reason as submitAccept's redirect.
  redirect('/login')
}

/** Completes an OPEN invite for a visitor who IS signed in — either because
 *  they already were when they opened the link, or because they have just come
 *  back from signing in and /app is finishing the job.
 *
 *  Clears the cookie on every outcome, success or failure. A token that has
 *  been refused will be refused again, so leaving it set would re-show the
 *  same prompt and the same error on every page load with no way to dismiss
 *  it. */
export async function completeOpenAccept(
  _prevState: AcceptState,
  formData: FormData,
): Promise<AcceptState> {
  const token = String(formData.get('token') ?? '')
  const store = await cookies()

  // Read the session here rather than trusting a userId from the form: a
  // client-supplied id would let anyone bind an open invite to any account.
  const user = await getCurrentUser()
  if (!user) {
    // Session expired mid-flow. Keep the cookie — signing in again lands back
    // on /app and picks the join up where it left off.
    return { error: 'Please sign in again to finish joining.' }
  }

  let slug: string
  try {
    const accepted = await acceptOpenInvite(token, user.id)
    slug = accepted.slug
  } catch (e) {
    store.set(PENDING_INVITE_COOKIE, '', clearedPendingInviteCookieOptions())
    if (e instanceof ActionError) return { error: e.message }
    console.error('completeOpenAccept: unexpected error', e)
    return { error: 'Something went wrong — nothing was saved.' }
  }

  store.set(PENDING_INVITE_COOKIE, '', clearedPendingInviteCookieOptions())
  // acceptOpenInvite just inserted (or confirmed) this user's membership in
  // THAT tenant, so the slug is not a guess — building the real /t/<slug>/tree
  // link here means a fresh joiner lands directly in their tree instead of
  // bouncing through the bare-route stub, which exists for old links, not
  // for a flow that already knows exactly where it is going.
  redirect(treePath(slug))
}
