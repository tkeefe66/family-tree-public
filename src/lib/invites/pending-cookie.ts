/** Carries an OPEN invite token across the sign-in round trip.
 *
 * An open invite has no address, so the invitee must sign in before it can be
 * bound to anybody — and both sign-in paths (the Google callback and the magic
 * link consume route) end in a hardcoded `redirect('/app')`. Threading a
 * `next` parameter through them instead would mean building a return-to
 * mechanism into the two most security-sensitive routes in the app, where the
 * failure mode is an open redirect. A cookie keeps that surface at zero: the
 * token goes nowhere near a URL, and /app picks it up on arrival.
 *
 * Deliberately mirrors oauthCookieOptions rather than the session cookie's:
 * this is short-lived round-trip state of exactly the same kind, not a
 * credential meant to outlive the visit. httpOnly because no client code has
 * any reason to read an invite token, and sameSite 'lax' because the return
 * leg is a top-level navigation back from Google.
 */
export const PENDING_INVITE_COOKIE = 'ft_pending_invite'

// Long enough to sign in — including a detour to a mail app for a magic link,
// which is the slow path — and no longer. An abandoned join leaves a dead
// cookie, so the cost of a generous window is a stale prompt on the next
// visit; the cost of a mean one is a join that silently fails to complete.
const PENDING_INVITE_MAX_AGE_SECONDS = 1800 // 30 minutes

export function pendingInviteCookieOptions(): {
  httpOnly: true
  sameSite: 'lax'
  secure: boolean
  path: '/'
  maxAge: number
} {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: PENDING_INVITE_MAX_AGE_SECONDS,
  }
}

/** maxAge 0 rather than delete(): the same attributes must be sent back for
 *  the browser to match and drop the cookie, and an options-less delete has
 *  bitten this codebase's cookie handling before. */
export function clearedPendingInviteCookieOptions(): ReturnType<typeof pendingInviteCookieOptions> {
  return { ...pendingInviteCookieOptions(), maxAge: 0 }
}
