import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { requestMagicLink, consumeMagicLink } from '@/lib/auth/magic'
import { adminQuery, resetDomainTables } from './helpers/db'

let inbox: Mail[]
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  inbox = []
  setTransportForTests(async (m) => { inbox.push(m) })
  process.env.BASE_URL = 'http://localhost:3000'
})
afterEach(() => setTransportForTests(null))

function tokenFromMail(): string {
  const m = inbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)
  return m![1]
}

describe('magic link flow', () => {
  it('request → consume creates a user and returns userId', async () => {
    await requestMagicLink('New.Person@Example.com')
    const res = await consumeMagicLink(tokenFromMail())
    expect(res).not.toBeNull()
    const u = await adminQuery(`SELECT email, display_name FROM app_user`)
    expect(u.rows[0].email).toBe('new.person@example.com')
  })
  it('tokens are stored hashed, never plaintext', async () => {
    await requestMagicLink('a@example.com')
    const raw = await adminQuery(`SELECT token_hash FROM magic_link`)
    expect(raw.rows[0].token_hash).not.toBe(tokenFromMail())
  })
  it('a link is single-use', async () => {
    await requestMagicLink('a@example.com')
    const t = tokenFromMail()
    expect(await consumeMagicLink(t)).not.toBeNull()
    expect(await consumeMagicLink(t)).toBeNull()
  })
  it('expired links fail', async () => {
    await requestMagicLink('a@example.com')
    await adminQuery(`UPDATE magic_link SET expires_at = now() - interval '1 minute'`)
    expect(await consumeMagicLink(tokenFromMail())).toBeNull()
  })
  it('existing user is reused, not duplicated', async () => {
    await requestMagicLink('a@example.com'); await consumeMagicLink(tokenFromMail())
    await requestMagicLink('a@example.com'); await consumeMagicLink(tokenFromMail())
    const n = await adminQuery(`SELECT count(*)::int AS n FROM app_user`)
    expect(n.rows[0].n).toBe(1)
  })
  it('per-email rate limit throws after 5 in an hour', async () => {
    for (let i = 0; i < 5; i++) await requestMagicLink('a@example.com')
    await expect(requestMagicLink('a@example.com')).rejects.toThrow(/rate limit/)
  })
  it('garbage email is silently ignored — no insert, no mail, no enumeration signal', async () => {
    await expect(requestMagicLink('not-an-email')).resolves.toBeUndefined()
    const rows = await adminQuery(`SELECT count(*)::int AS n FROM magic_link`)
    expect(rows.rows[0].n).toBe(0)
    expect(inbox).toHaveLength(0)
  })
  it('consume ignores rows with a non-LOGIN purpose', async () => {
    await requestMagicLink('a@example.com')
    const t = tokenFromMail()
    await adminQuery(`UPDATE magic_link SET purpose = 'OTHER'`)
    expect(await consumeMagicLink(t)).toBeNull()
  })
})

describe('findOrCreateUser needs no UPDATE privilege on app_user', () => {
  // Local setup rather than reusing the outer describe's inbox/tokenFromMail
  // pattern: this block needs `lastLink`, copied from
  // tests/email-verification.test.ts (Task 1, Step 4).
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

  // The bite: this is the ONLY test that fails on the pre-change code, and it
  // fails for the real reason rather than a proxy for it. Task 3 revokes
  // table-level UPDATE on app_user permanently; this reproduces that state for
  // one test so the code half can land, be deployed, and be proven first.
  //
  // ON CONFLICT (email) DO UPDATE SET email = excluded.email is a no-op
  // assignment, but Postgres still checks UPDATE privilege on every column an
  // ON CONFLICT DO UPDATE assigns. So the old form needs UPDATE (email), which
  // the narrowing does not grant, and magic-link sign-in — the app's front
  // door — would start failing the moment migration 0015 landed.
  it('resolves an existing account with table UPDATE revoked', async () => {
    await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('already@example.com', 'Already')`)
    try {
      await adminQuery('REVOKE UPDATE ON app_user FROM app_rw')
      // Task 3's real target state, not a blanket revoke: spec §2 grants UPDATE on
      // these three columns and deliberately withholds `email`. A bare REVOKE would
      // also strip email_verified_at, which consumeMagicLink legitimately updates
      // (Task 1) — simulating a grant state no migration will ever produce.
      await adminQuery(
        'GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw')
      await requestMagicLink('already@example.com')
      const result = await consumeMagicLink(lastLink)
      expect(result).not.toBeNull()
    } finally {
      // Restore before any other file runs. fileParallelism is false, so
      // leaving app_rw stripped here would fail unrelated suites with a bare
      // "permission denied" a long way from its cause.
      //
      // Post-migration ambient state (drizzle/0015_app_user_column_grants.sql), not a
      // blanket table grant. Restoring table-level UPDATE here would re-open exactly what
      // 0015 closes and leak it into every later test file — including
      // tests/app-user-grants.test.ts, whose whole point is that the table grant is gone.
      await adminQuery('REVOKE UPDATE ON app_user FROM app_rw')
      await adminQuery(
        'GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw')
    }

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'already@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })

  it('creates exactly one row for an unknown address and returns it again next time', async () => {
    await requestMagicLink('fresh@example.com')
    const first = await consumeMagicLink(lastLink)
    await adminQuery('DELETE FROM rate_limit_hit')
    await requestMagicLink('fresh@example.com')
    const second = await consumeMagicLink(lastLink)
    expect(second!.userId).toBe(first!.userId)

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'fresh@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })
})
