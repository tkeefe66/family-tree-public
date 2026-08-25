import { Pool } from 'pg'
import { expect } from 'vitest'
import * as schemaModule from '@/lib/db/schema'
import { pool as appPool } from '@/lib/db/client'

// Owner connection: bypasses app-role restrictions for setup/assertions.
export const adminPool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })

export async function adminQuery(text: string, params?: unknown[]) {
  return adminPool.query(text, params)
}

/** Same shape as adminQuery, but on the app-role connection (app_rw, via
 *  DATABASE_URL / @/lib/db/client's pool) rather than the owner
 *  (MIGRATIONS_DATABASE_URL). Lifted out of tests/app-user-grants.test.ts,
 *  which exercised app_rw's column-level grants directly through
 *  `db.execute(sql\`...\`)` — this is the parameterized-query twin of that,
 *  for callers that want adminQuery's (text, params) shape against the
 *  restricted role instead of the owner. */
export async function appQuery(text: string, params?: unknown[]) {
  return appPool.query(text, params)
}

// drizzle-orm wraps the underlying pg driver error in a DrizzleQueryError whose
// own message is only "Failed query: ..."; the real Postgres message
// ("permission denied for table app_user") lives on `.cause`. A bare
// `.rejects.toThrow(/permission denied/i)` therefore fails even when the
// statement was refused for exactly the right reason — and, worse, would also
// have passed for a syntax error had the pattern been looser. Same pair as
// tests/rls-isolation.test.ts, and for the same reason. Lifted out of
// tests/app-user-grants.test.ts:24-38, which a second file now needs.
export function messageChain(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  while (cur instanceof Error) {
    parts.push(cur.message)
    cur = cur.cause
  }
  return parts.join(' | ')
}

export async function expectRejectsWith(promise: Promise<unknown>, pattern: RegExp) {
  let threw = false
  try {
    await promise
  } catch (err) {
    threw = true
    expect(messageChain(err)).toMatch(pattern)
  }
  expect(threw).toBe(true)
}

// TRUNCATE waits on every conflicting lock, forever and without complaint. One
// connection left `idle in transaction` by an abandoned test therefore parks
// this call indefinitely, and every later test queues behind it — surfacing as
// `Please sign in again` and 10001ms timeouts that read like auth or logic
// bugs and are neither. lock_timeout turns that silence into a named failure
// that says who is holding the lock. Diagnostic only: it changes no passing
// test, it only shortens the distance from symptom to cause.
const LOCK_TIMEOUT = process.env.TEST_LOCK_TIMEOUT ?? '10s'
const LOCK_NOT_AVAILABLE = '55P03'

export async function resetDomainTables() {
  const tables = [...schemaModule.DOMAIN_TABLES, 'membership', 'tenant', 'app_user']
  const client = await adminPool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`)
    await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`)
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if ((err as { code?: string }).code === LOCK_NOT_AVAILABLE) {
      throw new Error(await blockedTruncateMessage())
    }
    throw err
  } finally {
    client.release()
  }
}

// Read the blocking chain and hand it back in the error, so the first failure
// names the cause instead of the next three hundred inheriting it.
async function blockedTruncateMessage(): Promise<string> {
  let detail: string
  try {
    const { rows } = await adminPool.query(`
      SELECT pid, state, wait_event,
             pg_blocking_pids(pid) AS blocked_by,
             round(extract(epoch FROM now() - state_change)) AS idle_secs,
             left(coalesce(query, ''), 100) AS last_query
        FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()
       ORDER BY idle_secs DESC NULLS LAST
       LIMIT 10`)
    detail = rows.length
      ? rows
          .map(
            (r: Record<string, unknown>) =>
              `  pid ${r.pid} ${r.state} wait=${r.wait_event ?? '-'} ` +
              `blocked_by=[${(r.blocked_by as number[]).join(',')}] ` +
              `idle=${r.idle_secs}s last=${JSON.stringify(r.last_query)}`,
          )
          .join('\n')
      : '  (no other sessions on this database)'
  } catch (e) {
    detail = `  (could not read pg_stat_activity: ${(e as Error).message})`
  }
  return (
    `resetDomainTables: TRUNCATE could not take its lock within ${LOCK_TIMEOUT}.\n` +
    `Another session on this database is holding it. Sessions now:\n${detail}\n` +
    `An 'idle in transaction' row at the head of a blocked_by chain is the ` +
    `signature of an abandoned test transaction — the failures that follow are ` +
    `NOT yours. Note this database is shared by every worktree, so a suite ` +
    `running in another checkout produces the same result.`
  )
}
