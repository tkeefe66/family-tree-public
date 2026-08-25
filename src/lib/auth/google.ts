import { randomBytes, createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { db } from '@/lib/db/client'
import { AuthTokenError } from '@/lib/auth/tokens'

export type GoogleIdentity = {
  sub: string
  email: string
  emailVerified: boolean
  name?: string
}

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']

function redirectUri(): string {
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000'
  return `${baseUrl}/api/auth/google/callback`
}

/** PKCE verifier: 64 random bytes, base64url. */
export function generateCodeVerifier(): string {
  return randomBytes(64).toString('base64url')
}

/** PKCE challenge: sha256(verifier), base64url (S256 method). */
export function codeChallengeFromVerifier(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function generateOauthState(): string {
  return randomBytes(32).toString('base64url')
}

export const OAUTH_STATE_COOKIE = 'ft_oauth_state'
export const OAUTH_VERIFIER_COOKIE = 'ft_oauth_verifier'

const OAUTH_COOKIE_MAX_AGE_SECONDS = 600 // 10 minutes — just long enough for the round trip to Google and back

export function oauthCookieOptions(): {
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
    maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS,
  }
}

export function googleAuthUrl(state: string, codeChallenge: string): string {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? ''
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  })
  return `${AUTH_ENDPOINT}?${params.toString()}`
}

export async function exchangeCode(code: string, codeVerifier: string): Promise<{ idToken: string }> {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? ''
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri(),
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  })

  let res: Response
  try {
    res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new AuthTokenError(`Google token exchange request failed: ${message}`, { cause: err })
  }

  if (!res.ok) {
    const bodyText = await res.text()
    throw new AuthTokenError(`Google token exchange error: ${res.status} ${bodyText}`, {
      status: res.status,
      body: bodyText,
    })
  }

  const json = (await res.json()) as { id_token?: string }
  if (!json.id_token) {
    throw new AuthTokenError('Google token exchange response missing id_token')
  }
  return { idToken: json.id_token }
}

// Cached at module scope — one JWKS fetcher per process, per jose's own
// internal caching/refresh behavior.
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null
function getJwks(): ReturnType<typeof createRemoteJWKSet> {
  if (!jwks) jwks = createRemoteJWKSet(new URL(JWKS_URL))
  return jwks
}

type GoogleVerifier = (idToken: string) => Promise<GoogleIdentity>
let testVerifier: GoogleVerifier | null = null

/** Test-only seam: tests never hit the network or real Google JWKS. */
export function setGoogleVerifierForTests(v: GoogleVerifier | null): void {
  testVerifier = v
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleIdentity> {
  if (testVerifier) return testVerifier(idToken)

  const clientId = process.env.GOOGLE_CLIENT_ID ?? ''
  const { payload } = await jwtVerify(idToken, getJwks(), {
    issuer: ISSUERS,
    audience: clientId,
  })

  const sub = payload.sub
  const email = typeof payload.email === 'string' ? payload.email : undefined
  if (!sub || !email) {
    throw new AuthTokenError('Google ID token is missing required sub or email claim')
  }
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true'
  const name = typeof payload.name === 'string' ? payload.name : undefined

  return { sub, email, emailVerified, name }
}

/**
 * THE linking rule (brief §4/§12):
 *  1. A user already tied to this Google account (sub match) → that user.
 *  2. Else a user already registered under this email, but ONLY if Google
 *     says the email is verified → link (set google_sub) → that user.
 *     An unverified email must never silently take over an existing
 *     account — that's an account-takeover vector, not a convenience.
 *  3. Else → create a new user, but ONLY if Google says the email is
 *     verified. An unverified address here is not yet an account, so there
 *     is nothing to "take over" — but creating the row IS the takeover:
 *     it plants an account under the victim's address carrying the
 *     attacker's sub, and invite acceptance and magic-link sign-in both
 *     resolve accounts BY EMAIL, so the victim's own place lands on it.
 *
 * Note the ordering: rule 1 wins before either verification check, so a
 * user who already linked this sub is never locked out by Google later
 * reporting the address as unverified.
 */
export async function loginWithGoogleIdentity(identity: GoogleIdentity): Promise<{ userId: string }> {
  const bySub = await db.execute(sql`SELECT id FROM app_user WHERE google_sub = ${identity.sub}`)
  const subRow = bySub.rows[0] as { id: string } | undefined
  if (subRow) return { userId: subRow.id }

  const byEmail = await db.execute(sql`SELECT id FROM app_user WHERE email = ${identity.email}`)
  const emailRow = byEmail.rows[0] as { id: string } | undefined
  if (emailRow) {
    if (!identity.emailVerified) {
      throw new Error(
        `Cannot link Google account: ${identity.email} is already registered, but Google reports this email as unverified. ` +
          'Sign in with the existing account method (or verify the email with Google) before linking.',
      )
    }
    const linked = await db.execute(sql`
      UPDATE app_user
      SET google_sub = ${identity.sub},
          email_verified_at = coalesce(email_verified_at, now())
      WHERE id = ${emailRow.id}
      RETURNING id`)
    return { userId: (linked.rows[0] as { id: string }).id }
  }

  if (!identity.emailVerified) {
    throw new Error(
      `Cannot create an account: Google reports ${identity.email} as unverified. ` +
        'Verify the email with Google, then sign in again.',
    )
  }

  const displayName = identity.name ?? identity.email.split('@')[0]
  // ON CONFLICT guards a race between two concurrent first-time sign-ins
  // for the same Google account (same sub, no existing row for either).
  const created = await db.execute(sql`
    INSERT INTO app_user (google_sub, email, display_name)
    VALUES (${identity.sub}, ${identity.email}, ${displayName})
    ON CONFLICT (google_sub) DO UPDATE SET google_sub = excluded.google_sub
    RETURNING id`)
  const userId = (created.rows[0] as { id: string }).id
  // Two statements, not one INSERT carrying the column. app_rw may UPDATE
  // email_verified_at and may not INSERT it — that asymmetry is the whole
  // guarantee (spec §2): a signup path that could write it on INSERT could
  // mint a pre-verified account. Both branches above are only reached when
  // identity.emailVerified is true; rule 1 (sub match) returns before here and
  // deliberately asserts nothing.
  await db.execute(sql`
    UPDATE app_user SET email_verified_at = coalesce(email_verified_at, now())
    WHERE id = ${userId}`)
  return { userId }
}
