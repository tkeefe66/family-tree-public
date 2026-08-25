import { sql } from 'drizzle-orm'
import { db } from './client'

type Db = typeof db
export type TenantTx = Parameters<Parameters<Db['transaction']>[0]>[0]

export async function withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  if (!tenantId) throw new Error('withTenant requires a tenant id')
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`)
    return fn(tx)
  })
}

// Serializes graph mutations per tenant. Every cycle guard reads-then-writes,
// so without this two concurrent writers can each pass their own check and
// jointly commit a cycle. Transaction-scoped: released on commit or rollback.
// Contention is a non-issue at family-tree scale.
//
// LOAD-BEARING DEPENDENCY: this is only sufficient because withTenant above
// runs at Postgres's default READ COMMITTED. The lock makes the second writer
// wait, but what actually saves it is that its guard re-read afterwards sees
// the first writer's committed rows. Under REPEATABLE READ (or SERIALIZABLE)
// the waiter's snapshot is frozen at its first statement, so it would re-run
// its check against the pre-lock graph and pass — reopening the exact race
// this closes, with every existing test still green, because no test can
// observe the difference from the outside. If you ever pass an
// `isolationLevel` to db.transaction(), this lock is no longer enough on its
// own. tests/graph-concurrency.test.ts asserts the effective isolation level
// so that change fails loudly instead of silently.
export async function lockTenantGraph(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`)
}
