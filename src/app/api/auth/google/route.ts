import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  googleAuthUrl,
  generateCodeVerifier,
  codeChallengeFromVerifier,
  generateOauthState,
  oauthCookieOptions,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
} from '@/lib/auth/google'

export async function GET(): Promise<Response> {
  const missing = [
    !process.env.GOOGLE_CLIENT_ID && 'GOOGLE_CLIENT_ID',
    !process.env.GOOGLE_CLIENT_SECRET && 'GOOGLE_CLIENT_SECRET',
  ].filter(Boolean)
  if (missing.length > 0) {
    return Response.json(
      { error: `Google sign-in is not configured (${missing.join(', ')} is not set)` },
      { status: 500 },
    )
  }

  const state = generateOauthState()
  const verifier = generateCodeVerifier()
  const challenge = codeChallengeFromVerifier(verifier)

  const cookieStore = await cookies()
  const opts = oauthCookieOptions()
  cookieStore.set(OAUTH_STATE_COOKIE, state, opts)
  cookieStore.set(OAUTH_VERIFIER_COOKIE, verifier, opts)

  redirect(googleAuthUrl(state, challenge))
}
