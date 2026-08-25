import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  exchangeCode,
  verifyGoogleIdToken,
  loginWithGoogleIdentity,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
} from '@/lib/auth/google'
import { createSession, sessionCookieOptions, SESSION_COOKIE } from '@/lib/auth/sessions'
import { recordConsentIfNeeded } from '@/lib/consent'
import { clientIp } from '@/lib/auth/client-ip'

export async function GET(req: Request): Promise<Response> {
  const cookieStore = await cookies()
  const stateCookie = cookieStore.get(OAUTH_STATE_COOKIE)?.value
  const verifierCookie = cookieStore.get(OAUTH_VERIFIER_COOKIE)?.value
  // Clear both oauth cookies up front, on every outcome — they're single-use.
  cookieStore.delete(OAUTH_STATE_COOKIE)
  cookieStore.delete(OAUTH_VERIFIER_COOKIE)

  const url = new URL(req.url)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')

  // State must be verified before anything else touches the request.
  if (!state || !stateCookie || state !== stateCookie) {
    console.error('GET /api/auth/google/callback: oauth state mismatch or missing')
    redirect('/login?error=google')
  }
  if (!code || !verifierCookie) {
    console.error('GET /api/auth/google/callback: missing code or PKCE verifier')
    redirect('/login?error=google')
  }

  let userId: string
  try {
    const { idToken } = await exchangeCode(code, verifierCookie)
    const identity = await verifyGoogleIdToken(idToken)
    ;({ userId } = await loginWithGoogleIdentity(identity))
  } catch (err) {
    // Log the failure reason for diagnosis — never the tokens themselves.
    console.error(
      'GET /api/auth/google/callback: google sign-in failed',
      err instanceof Error ? err.message : err,
    )
    redirect('/login?error=google')
  }

  // Google sign-in is where an account is CREATED for a first-time user, so
  // this is where the consent record belongs. It also covers a returning user
  // after a version bump, which is why the helper is "IfNeeded" rather than a
  // plain insert. Before createSession, so a failed record does not leave a
  // signed-in user with no consent row.
  try {
    await recordConsentIfNeeded(userId, clientIp(req))
  } catch (err) {
    // Not `error=google` — Google did its job. Sending the visitor "Google
    // sign-in failed — try again or use email" points them at a door that is
    // not the broken one, and the email door calls this same helper and would
    // fail identically. Same reasoning as the magic-link route.
    console.error('GET /api/auth/google/callback: consent record failed', err)
    redirect('/login?error=consent')
  }

  const { token: sessionToken } = await createSession(userId)
  cookieStore.set(SESSION_COOKIE, sessionToken, sessionCookieOptions())

  redirect('/app')
}
