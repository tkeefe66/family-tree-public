import { describe, it, expect, beforeEach } from 'vitest'
import { loginWithGoogleIdentity } from '@/lib/auth/google'
import { requestMagicLink, consumeMagicLink } from '@/lib/auth/magic'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
})

describe('google account linking (brief §4/§12)', () => {
  it('magic-link user + later google sign-in on same verified email → linked, not duplicated', async () => {
    const inbox: Mail[] = []
    setTransportForTests(async (m) => { inbox.push(m) })
    process.env.BASE_URL = 'http://localhost:3000'
    await requestMagicLink('tom@example.com')
    const token = inbox[0].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    const first = await consumeMagicLink(token)
    setTransportForTests(null)

    const g = await loginWithGoogleIdentity({ sub: 'g-123', email: 'tom@example.com', emailVerified: true })
    expect(g.userId).toBe(first!.userId)
    const rows = await adminQuery(`SELECT google_sub FROM app_user WHERE email = 'tom@example.com'`)
    expect(rows.rowCount).toBe(1)
    expect(rows.rows[0].google_sub).toBe('g-123')
  })
  it('repeat google sign-in resolves by sub', async () => {
    const a = await loginWithGoogleIdentity({ sub: 's1', email: 'x@example.com', emailVerified: true })
    const b = await loginWithGoogleIdentity({ sub: 's1', email: 'renamed@example.com', emailVerified: true })
    expect(b.userId).toBe(a.userId)
  })
  it('UNVERIFIED email does NOT link to an existing account', async () => {
    await adminQuery(`INSERT INTO app_user (email, display_name) VALUES ('victim@example.com', 'V')`)
    await expect(
      loginWithGoogleIdentity({ sub: 's2', email: 'victim@example.com', emailVerified: false }),
    ).rejects.toThrow(/verified/i)
  })
  it('fresh google user is created with sub + email', async () => {
    const r = await loginWithGoogleIdentity({ sub: 's3', email: 'new@example.com', emailVerified: true, name: 'New Person' })
    const row = await adminQuery(`SELECT display_name, google_sub FROM app_user WHERE id = $1`, [r.userId])
    expect(row.rows[0]).toEqual({ display_name: 'New Person', google_sub: 's3' })
  })

  // Branch 3 (create) used to skip the emailVerified check that branch 2
  // (link) enforces, so a token asserting an unowned address with
  // email_verified:false minted an app_user for that address carrying the
  // attacker's sub. A later invite to the victim's address resolves BY EMAIL
  // (invites.ts loadUsableInvite) and would attach the membership to that row.
  it('UNVERIFIED email with NO existing account is refused', async () => {
    await expect(
      loginWithGoogleIdentity({ sub: 'attacker-sub', email: 'victim@example.com', emailVerified: false }),
    ).rejects.toThrow(/unverified/i)
  })
  it('the refused unverified sign-in creates NO app_user row', async () => {
    await expect(
      loginWithGoogleIdentity({ sub: 'attacker-sub', email: 'victim@example.com', emailVerified: false }),
    ).rejects.toThrow()
    const byEmail = await adminQuery(`SELECT id FROM app_user WHERE email = 'victim@example.com'`)
    expect(byEmail.rowCount).toBe(0)
    const bySub = await adminQuery(`SELECT id FROM app_user WHERE google_sub = 'attacker-sub'`)
    expect(bySub.rowCount).toBe(0)
  })
  it('an already-linked sub signs in even when Google now reports the email unverified', async () => {
    // Branch 1 runs before any verification check, on purpose: a user who
    // already linked must not be locked out by a later unverified assertion.
    const first = await loginWithGoogleIdentity({ sub: 's4', email: 'linked@example.com', emailVerified: true })
    const again = await loginWithGoogleIdentity({ sub: 's4', email: 'linked@example.com', emailVerified: false })
    expect(again.userId).toBe(first.userId)
  })
})
