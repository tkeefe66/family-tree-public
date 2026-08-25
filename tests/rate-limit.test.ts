import { describe, it, expect, beforeEach } from 'vitest'
import { assertRateLimit, RateLimitError } from '@/lib/rate-limit'
import { adminQuery } from './helpers/db'

beforeEach(async () => { await adminQuery('TRUNCATE rate_limit_hit') })

describe('rate limiter', () => {
  it('allows up to the limit then throws 429', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k1', 3, 60)
    await expect(assertRateLimit('k1', 3, 60)).rejects.toThrow(RateLimitError)
    try {
      await assertRateLimit('k1', 3, 60)
      expect.unreachable('expected RateLimitError to be thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(RateLimitError)
      expect((e as RateLimitError).status).toBe(429)
      expect((e as Error).message).toMatch(/retry/i)
    }
  })
  it('keys are independent', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k2', 3, 60)
    await expect(assertRateLimit('k3', 3, 60)).resolves.toBeUndefined()
  })
  it('hits outside the window do not count', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k4', 3, 60)
    await adminQuery(`UPDATE rate_limit_hit SET at = at - interval '2 minutes' WHERE key = 'k4'`)
    await expect(assertRateLimit('k4', 3, 60)).resolves.toBeUndefined()
  })

  // The limiter used to INSERT before it counted, so a refused attempt still
  // wrote a row. The window then never drained while an attacker kept trying:
  // their own rejections topped it back up, turning a one-hour limit into a
  // lockout that lasts exactly as long as the attacker cares to continue.
  //
  // That matters because two of the three keys are the VICTIM's identity —
  // `magic:email:<address>` and `pw:<address>` — so anyone who knows an address
  // could hold it below the threshold indefinitely from any IP.
  it('a refused attempt records no hit, so hammering cannot extend the lockout', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k5', 3, 60)
    const before = await adminQuery(`SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = 'k5'`)

    for (let i = 0; i < 5; i++) {
      await expect(assertRateLimit('k5', 3, 60)).rejects.toThrow(RateLimitError)
    }

    const after = await adminQuery(`SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = 'k5'`)
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })
})
