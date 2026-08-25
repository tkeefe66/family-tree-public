import { describe, it, expect, beforeEach } from 'vitest'
import { POST } from '@/app/api/auth/password/login/route'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit CASCADE')
})

function requestFor(email: string, password: string, xff?: string): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (xff !== undefined) headers['x-forwarded-for'] = xff
  return new Request('http://localhost:3000/api/auth/password/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password }),
  })
}

describe('POST /api/auth/password/login — per-IP rate limit', () => {
  it('keys the IP limiter on the rightmost hop, ignoring a forged first hop', async () => {
    const res = await POST(requestFor('a@example.com', 'whatever-pass', 'a.b.c.d, 10.0.0.1'))
    expect(res.status).toBe(401) // unknown email — but the IP hit still lands
    const rows = await adminQuery(`SELECT key FROM rate_limit_hit WHERE key LIKE 'pw:ip:%'`)
    expect(rows.rows.map((r: { key: string }) => r.key)).toEqual(['pw:ip:10.0.0.1'])
  })

  it('keys headerless requests on the literal noip and still enforces the limit', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await POST(requestFor(`noip-${i}@example.com`, 'whatever-pass'))
      expect(res.status).toBe(401)
    }
    const res = await POST(requestFor('noip-20@example.com', 'whatever-pass'))
    expect(res.status).toBe(429)
    const rows = await adminQuery(
      `SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = 'pw:ip:noip'`,
    )
    // 20, not 21: the refused request records nothing. See the same assertion
    // in tests/magic-request-route.test.ts — the old 21 pinned insert-then-count,
    // which let refusals top the window back up indefinitely.
    expect(rows.rows[0].n).toBe(20)
  })
})
