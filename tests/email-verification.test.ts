// tests/email-verification.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { consumeMagicLink, requestMagicLink } from '@/lib/auth/magic'
import { loginWithGoogleIdentity } from '@/lib/auth/google'
import { passwordLogin, setPassword } from '@/lib/auth/current'
import { setTransportForTests } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

/** The link text a sent mail carries, so a test can consume a REAL token
 *  rather than minting a row by hand — the row shape and the consume query
 *  have to agree, and a hand-made row would let them drift. */
let lastLink = ''

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  process.env.BASE_URL = 'http://localhost:3000'
  setTransportForTests(async (mail) => {
    lastLink = /token=([^\s"<]+)/.exec(mail.text)?.[1] ?? ''
  })
})
afterEach(() => setTransportForTests(null))

async function verifiedAtFor(email: string): Promise<Date | null> {
  const { rows } = await adminQuery(
    'SELECT email_verified_at FROM app_user WHERE email = $1', [email])
  return (rows[0] as { email_verified_at: Date | null } | undefined)?.email_verified_at ?? null
}

describe('email_verified_at — written only by proof of control', () => {
  it('is set by consuming a magic link', async () => {
    await requestMagicLink('new@example.com')
    expect(await verifiedAtFor('new@example.com')).toBeNull() // no account yet, nothing proved
    const result = await consumeMagicLink(lastLink)
    expect(result).not.toBeNull()
    expect(await verifiedAtFor('new@example.com')).toBeInstanceOf(Date)
  })

  // Keep the FIRST proof. A later link is the same fact re-proved, and moving
  // the timestamp forward would quietly turn "verified since" into "last
  // signed in", which is a different column with a different meaning.
  it('keeps the first timestamp when a second link is consumed', async () => {
    await requestMagicLink('twice@example.com')
    await consumeMagicLink(lastLink)
    const first = await verifiedAtFor('twice@example.com')

    await adminQuery(`DELETE FROM rate_limit_hit`)
    await requestMagicLink('twice@example.com')
    await consumeMagicLink(lastLink)
    expect((await verifiedAtFor('twice@example.com'))!.getTime()).toBe(first!.getTime())
  })

  it('is set when Google CREATES an account from a verified token', async () => {
    await loginWithGoogleIdentity({
      sub: 'sub-create', email: 'g-new@example.com', emailVerified: true, name: 'G',
    })
    expect(await verifiedAtFor('g-new@example.com')).toBeInstanceOf(Date)
  })

  it('is set when Google LINKS an existing account with a verified token', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('g-link@example.com', 'L')`)
    expect(await verifiedAtFor('g-link@example.com')).toBeNull()
    await loginWithGoogleIdentity({
      sub: 'sub-link', email: 'g-link@example.com', emailVerified: true,
    })
    expect(await verifiedAtFor('g-link@example.com')).toBeInstanceOf(Date)
  })

  // Rule 1 of THE linking rule (google.ts) matches on sub BEFORE either
  // verification check, deliberately, so an already-linked user is not locked
  // out by Google later reporting the address unverified. That path must
  // therefore not assert verification either.
  it('is NOT set by a sub-match sign-in whose token says unverified', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, google_sub, display_name)
       VALUES ('g-sub@example.com', 'sub-known', 'S')`)
    await loginWithGoogleIdentity({
      sub: 'sub-known', email: 'g-sub@example.com', emailVerified: false,
    })
    expect(await verifiedAtFor('g-sub@example.com')).toBeNull()
  })

  it('is NEVER set by setting or using a password', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('pw@example.com', 'P') RETURNING id`)
    const userId = (rows[0] as { id: string }).id
    await setPassword(userId, 'correct-horse-battery')
    expect(await verifiedAtFor('pw@example.com')).toBeNull()
    expect(await passwordLogin('pw@example.com', 'correct-horse-battery')).not.toBeNull()
    expect(await verifiedAtFor('pw@example.com')).toBeNull()
  })
})
