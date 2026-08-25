import { describe, it, expect, beforeEach, vi } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { createSession, getSessionUser } from '@/lib/auth/sessions'
import { setPassword } from '@/lib/auth/current'

// The route reads the session cookie, so next/headers has to be mocked — the
// same shape tests/union-form-action.test.ts uses, and for the same reason:
// cookies() has no request scope under vitest. The import is deferred so the
// mock is registered before the module under test loads.
let sessionToken = ''
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'ft_session' && sessionToken ? { value: sessionToken } : undefined),
  }),
}))
const { POST } = await import('@/app/api/auth/password/set/route')

let userId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit CASCADE')
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('t@example.com', 'T') RETURNING id`)
  userId = r.rows[0].id
  sessionToken = ''
})

function post(body: unknown): Request {
  return new Request('http://localhost:3000/api/auth/password/set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/auth/password/set', () => {
  it('refuses with no session', async () => {
    expect((await POST(post({ password: 'a-long-password' }))).status).toBe(401)
  })

  it('refuses to replace an existing password without the current one', async () => {
    await setPassword(userId, 'the-first-password')
    sessionToken = (await createSession(userId)).token

    const res = await POST(post({ password: 'a-brand-new-password' }))

    expect(res.status).toBe(400)
    const rows = await adminQuery(`SELECT password_hash FROM app_user WHERE id = $1`, [userId])
    expect(rows.rows[0].password_hash).not.toBeNull()
  })

  // The whole point of the change: a password change has to evict anyone else
  // holding a session, or the credential it replaces still works for them.
  it('revokes every other session and keeps this one', async () => {
    await setPassword(userId, 'the-first-password')
    const other = await createSession(userId)
    const mine = await createSession(userId)
    sessionToken = mine.token

    const res = await POST(post({
      password: 'a-brand-new-password', currentPassword: 'the-first-password',
    }))

    expect(res.status).toBe(200)
    expect(await getSessionUser(other.token)).toBeNull()
    expect(await getSessionUser(mine.token)).not.toBeNull()
  })

  // Unlimited guesses would make the current-password proof decorative for
  // anyone holding a borrowed session.
  it('limits attempts per account', async () => {
    await setPassword(userId, 'the-first-password')
    sessionToken = (await createSession(userId)).token

    for (let i = 0; i < 5; i++) {
      const res = await POST(post({ password: 'a-long-password', currentPassword: 'wrong' }))
      expect(res.status).toBe(400)
    }
    expect((await POST(post({ password: 'a-long-password', currentPassword: 'wrong' }))).status).toBe(429)
  })
})
