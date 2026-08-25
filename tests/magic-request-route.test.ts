import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setTransportForTests } from '@/lib/email/mailer'
import { POST } from '@/app/api/auth/magic/request/route'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  setTransportForTests(async () => {})
  process.env.BASE_URL = 'http://localhost:3000'
})
afterEach(() => setTransportForTests(null))

function requestFor(email: string, xff?: string): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (xff !== undefined) headers['x-forwarded-for'] = xff
  return new Request('http://localhost:3000/api/auth/magic/request', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email }),
  })
}

describe('POST /api/auth/magic/request — X-Forwarded-For handling', () => {
  it('keys the IP limiter on the rightmost hop, ignoring a forged first hop', async () => {
    const res = await POST(requestFor('a@example.com', 'a.b.c.d, 10.0.0.1'))
    expect(res.status).toBe(200)
    const rows = await adminQuery(
      `SELECT key FROM rate_limit_hit WHERE key LIKE 'magic:ip:%'`,
    )
    expect(rows.rows.map((r: { key: string }) => r.key)).toEqual(['magic:ip:10.0.0.1'])
  })

  it('keys headerless requests on the literal noip and still enforces the limit', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await POST(requestFor(`noip-${i}@example.com`))
      expect(res.status).toBe(200)
    }
    const res = await POST(requestFor('noip-20@example.com'))
    expect(res.status).toBe(429)
    const rows = await adminQuery(
      `SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = 'magic:ip:noip'`,
    )
    // 20, not 21: the refused request records nothing. This used to assert 21,
    // which pinned the old insert-then-count order — and that order is what let
    // an attacker's own rejections keep the window full, so the limit never
    // drained while they kept going. The count is asserted rather than dropped
    // because "refusals leave no trace" is the property, not a side effect.
    expect(rows.rows[0].n).toBe(20)
  })
})
