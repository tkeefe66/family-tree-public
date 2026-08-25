import { cookies } from 'next/headers'
import { setPassword, ValidationError } from '@/lib/auth/current'
import { getSessionUser, revokeOtherSessions, SESSION_COOKIE } from '@/lib/auth/sessions'
import { clientIp } from '@/lib/auth/client-ip'
import { assertRateLimit, RateLimitError } from '@/lib/rate-limit'

export async function POST(req: Request): Promise<Response> {
  // getSessionUser rather than getCurrentUser: this route needs the session ID,
  // not just the user, so it can keep THIS session alive while dropping the
  // others. getCurrentUser discards it.
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  const session = token ? await getSessionUser(token) : null
  if (!session) {
    return Response.json({ ok: false, error: 'Not authenticated.' }, { status: 401 })
  }

  let password = ''
  let currentPassword: string | undefined
  try {
    const body = (await req.json()) as { password?: unknown; currentPassword?: unknown }
    if (typeof body.password === 'string') password = body.password
    if (typeof body.currentPassword === 'string') currentPassword = body.currentPassword
  } catch {
    return Response.json({ ok: false, error: 'Invalid request.' }, { status: 400 })
  }

  try {
    // Keyed on the account, and on the IP as a second bucket. The account key is
    // the one that matters: setPassword now refuses without the current password,
    // so this endpoint became somewhere an attacker holding a borrowed session
    // can guess it, and unlimited guesses would make that proof decorative.
    await assertRateLimit(`pwset:${session.user.id}`, 5, 900)
    await assertRateLimit(`pwset:ip:${clientIp(req)}`, 20, 900)

    await setPassword(session.user.id, password, currentPassword)

    // Only after the change succeeds. A password change is the action someone
    // takes when they think a credential leaked, so it has to evict whoever
    // else is holding a session — otherwise the thief keeps their access and
    // the new password protects nothing. This session survives, so the person
    // who just changed it stays signed in.
    await revokeOtherSessions(session.user.id, session.sessionId)
  } catch (err) {
    if (err instanceof ValidationError) {
      return Response.json({ ok: false, error: err.message }, { status: 400 })
    }
    if (err instanceof RateLimitError) {
      return Response.json(
        { ok: false, error: 'Too many attempts — please wait a few minutes and try again.' },
        { status: 429 },
      )
    }
    console.error('POST /api/auth/password/set: unexpected error', err)
    return Response.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  return Response.json({ ok: true })
}
