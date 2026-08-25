import { describe, it, expect, beforeEach, vi } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { requestMagicLink } from '@/lib/auth/magic'
import { createSession } from '@/lib/auth/sessions'

/** GET /api/auth/magic/consume — what happens when the token is already gone.
 *
 *  Observed in production on 2026-08-18, during the first real walk of this
 *  path: the route was requested twice. The first request consumed the link,
 *  recorded consent, minted a session and set the cookie; the second found
 *  `consumed_at` already set and sent the (now signed-in) visitor to
 *  /login?error=link — "That link is expired or already used — request a new
 *  one." The person was authenticated and being told to start over.
 *
 *  That is not an exotic race. Mail scanners, link-preview generators and
 *  browser prefetch all fetch URLs out of inboxes, and consumeMagicLink is a
 *  single-shot UPDATE guarded by `consumed_at IS NULL`, so the human's own
 *  click is frequently the SECOND request.
 *
 *  The fix is to ask whether the request is already authenticated before
 *  blaming the link. These tests pin both directions, because the risk of the
 *  fix is that it turns a dead link into a way in — so the no-cookie and
 *  stale-cookie cases matter as much as the happy one. */

let sessionCookie = ''
const cookieJar = new Map<string, string>()
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      (name === 'ft_session' && sessionCookie ? { value: sessionCookie } : undefined),
    set: (name: string, value: string) => { cookieJar.set(name, value) },
  }),
}))

/** A consent-write failure is the one branch that cannot be provoked with real
 *  data — it needs the INSERT to fail. Wrapping the real helper rather than
 *  replacing it keeps every other test on the genuine implementation, so the
 *  "records both documents" case below is still evidence about the real code. */
let consentShouldThrow = false
vi.mock('@/lib/consent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/consent')>()
  return {
    ...actual,
    recordConsentIfNeeded: async (userId: string, ip?: string) => {
      if (consentShouldThrow) throw new Error('simulated consent write failure')
      return actual.recordConsentIfNeeded(userId, ip)
    },
  }
})

// Deferred so the next/headers mock is registered before the module loads —
// same reason as tests/password-set-route.test.ts.
const { GET } = await import('@/app/api/auth/magic/consume/route')

let inbox: Mail[]
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit, consent CASCADE')
  inbox = []
  setTransportForTests(async (m) => { inbox.push(m) })
  process.env.BASE_URL = 'http://localhost:3000'
  sessionCookie = ''
  cookieJar.clear()
  consentShouldThrow = false
})

function tokenFromMail(): string {
  return inbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]
}

function req(token: string): Request {
  return new Request(
    `http://localhost:3000/api/auth/magic/consume?token=${token}`,
    { headers: { 'x-forwarded-for': '203.0.113.7' } },
  )
}

/** redirect() throws a NEXT_REDIRECT error whose digest carries the target,
 *  e.g. "NEXT_REDIRECT;replace;/login?error=link;307;" — the same shape
 *  tests/actions-context.test.ts asserts on. Returning the destination keeps
 *  each test a one-line comparison. */
async function redirectTargetOf(request: Request): Promise<string> {
  try {
    await GET(request)
  } catch (err) {
    const digest = (err as { digest?: string }).digest ?? ''
    const m = digest.match(/^NEXT_REDIRECT;[^;]*;([^;]*);/)
    if (m) return m[1]
    throw err
  }
  throw new Error('expected the route to redirect, but it returned normally')
}

describe('GET /api/auth/magic/consume', () => {
  it('a fresh link signs in, records both consent documents, and lands on /app', async () => {
    await requestMagicLink('walker@example.com')
    expect(await redirectTargetOf(req(tokenFromMail()))).toBe('/app')

    const c = await adminQuery(`SELECT document, version FROM consent ORDER BY document`)
    expect(c.rows.map((r: { document: string }) => r.document)).toEqual(['privacy', 'tos'])
    expect(cookieJar.get('ft_session')).toBeTruthy()
  })

  it('a consumed link with NO session still errors — the fix must not open a door', async () => {
    await requestMagicLink('walker@example.com')
    const t = tokenFromMail()
    await redirectTargetOf(req(t))          // first request consumes it
    sessionCookie = ''                       // second arrives with no cookie
    expect(await redirectTargetOf(req(t))).toBe('/login?error=link')
  })

  it('a consumed link with a VALID session goes to /app instead of an error', async () => {
    await requestMagicLink('walker@example.com')
    const t = tokenFromMail()
    await redirectTargetOf(req(t))

    const u = await adminQuery(`SELECT id FROM app_user WHERE email = 'walker@example.com'`)
    sessionCookie = (await createSession(u.rows[0].id)).token

    expect(await redirectTargetOf(req(t))).toBe('/app')
  })

  it('a consumed link with a GARBAGE session cookie still errors', async () => {
    await requestMagicLink('walker@example.com')
    const t = tokenFromMail()
    await redirectTargetOf(req(t))
    sessionCookie = 'not-a-real-session-token'
    expect(await redirectTargetOf(req(t))).toBe('/login?error=link')
  })

  it('a consumed link with a REVOKED session still errors', async () => {
    await requestMagicLink('walker@example.com')
    const t = tokenFromMail()
    await redirectTargetOf(req(t))

    const u = await adminQuery(`SELECT id FROM app_user WHERE email = 'walker@example.com'`)
    sessionCookie = (await createSession(u.rows[0].id)).token
    await adminQuery(`UPDATE session SET revoked_at = now()`)

    expect(await redirectTargetOf(req(t))).toBe('/login?error=link')
  })

  it('a token that never existed errors', async () => {
    expect(await redirectTargetOf(req('never-minted'))).toBe('/login?error=link')
  })
  // Its own error code, not the link's. By the time consent fails the link is
  // already consumed, so "request a new one" — the advice attached to
  // error=link — sends this person round a loop that fails identically every
  // time. The distinct code is what lets the page say something true.
  it('a consent-write failure reports error=consent, not error=link', async () => {
    await requestMagicLink('walker@example.com')
    consentShouldThrow = true
    expect(await redirectTargetOf(req(tokenFromMail()))).toBe('/login?error=consent')
  })

  // ...and it must not sign them in anyway. recordConsentIfNeeded is called
  // BEFORE createSession precisely so a failed record cannot leave a
  // signed-in user with no consent row; this pins that ordering from outside.
  it('a consent-write failure leaves no session and sets no cookie', async () => {
    await requestMagicLink('walker@example.com')
    consentShouldThrow = true
    await redirectTargetOf(req(tokenFromMail()))
    const s = await adminQuery(`SELECT count(*)::int AS n FROM session`)
    expect(s.rows[0].n).toBe(0)
    expect(cookieJar.get('ft_session')).toBeUndefined()
  })
})
