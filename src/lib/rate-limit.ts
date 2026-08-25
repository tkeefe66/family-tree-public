import { eq, sql } from 'drizzle-orm'
import { db } from './db/client'
import { rateLimitHit } from './db/schema'

export class RateLimitError extends Error {
  status = 429
  constructor(key: string, windowSeconds: number) {
    super(`rate limit exceeded for ${key}; retry after up to ${windowSeconds}s`)
  }
}

// Count BEFORE inserting, and insert only when the request is allowed.
//
// The reverse order — insert, then count — meant a refused attempt still left a
// row behind, so an attacker's own rejections kept the window topped up and the
// limit never drained while they kept trying. Two of the three keys in this app
// are the victim's own identity (`magic:email:<address>`, `pw:<address>`), so
// that turned "five requests an hour" into "locked out for as long as someone
// bothers", from any IP, against any address they happened to know.
//
// The honest cost: count-then-insert is not atomic, so two simultaneous requests
// can both read the same count and both proceed, permitting limit+1 occasionally.
// That trade is deliberate — an occasional extra attempt is a far smaller problem
// than a denial of service that anyone can trigger and nobody can clear. Making
// it exact would need a transaction with a lock per key, which costs more than
// the failure it prevents at this app's scale.
export async function assertRateLimit(
  key: string, limit: number, windowSeconds: number, tenantId?: string,
): Promise<void> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM rate_limit_hit
    WHERE key = ${key} AND at > now() - make_interval(secs => ${windowSeconds})`)
  const n = (res.rows[0] as { n: number }).n
  if (n >= limit) throw new RateLimitError(key, windowSeconds)
  // tenantId is recorded, never counted. The count above keys on `key` alone
  // and must keep doing so: adding the tenant to that WHERE would silently
  // turn every shared key into a per-tenant limit.
  await db.insert(rateLimitHit).values({ key, tenantId })
}

export async function clearRateLimit(key: string): Promise<number> {
  const deleted = await db.delete(rateLimitHit).where(eq(rateLimitHit.key, key))
    .returning({ id: rateLimitHit.id })
  return deleted.length
}
