import { describe, it, expect, beforeEach } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { wouldCreateCycle, descendantIdsForGuard } from '@/lib/db/queries/graph-guard'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addParent } from '@/lib/actions/family'
import { adminQuery, resetDomainTables } from './helpers/db'

// Task 7: every cycle guard (Tasks 1-6) reads the graph and then writes, in
// that order. Two members acting at the same moment can each pass their own
// check and jointly commit a cycle that neither would have created alone.
// lockTenantGraph (src/lib/db/tenant.ts) closes that gap with a per-tenant
// Postgres advisory lock taken as the first statement of every graph-
// mutating action, serializing check-then-write per family tree.

let userId: string
let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  userId = u.rows[0].id
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

describe('graph concurrency: per-tenant advisory lock', () => {
  it('withTenant runs at READ COMMITTED — the lock depends on it', async () => {
    // Not a tautology: lockTenantGraph is only sufficient because the waiter,
    // once it acquires the lock, re-reads the graph and SEES the winner's
    // committed rows. Under REPEATABLE READ its snapshot would be frozen at
    // its first statement, so it would re-check against the pre-lock graph,
    // pass, and commit the cycle — and the test below would still be green,
    // because from the outside exactly one call still succeeds either way.
    // Adding an `isolationLevel` to withTenant must therefore fail HERE,
    // loudly, rather than silently reopening the race. See the header on
    // lockTenantGraph in src/lib/db/tenant.ts.
    const level = await withTenant(fixture.tenantId, async (tx) => {
      const res = await tx.execute(sql`SHOW transaction_isolation`)
      return (res.rows[0] as { transaction_isolation: string }).transaction_isolation
    })
    expect(level).toBe('read committed')
  })

  it('two concurrent relationship writes cannot jointly create a cycle', async () => {
    // Daniel (Bridget's son, unknown father — an open parent slot on
    // unions.bridgetUnknown) and Mia (Joseph -> Liam -> Mia, four
    // generations down a completely separate branch) share no ancestry:
    // neither is an ancestor or descendant of the other in the fixture.
    // Making Mia a parent of Daniel is, on its own, safe. Making Daniel a
    // parent of Mia is, on its own, also safe. Committed together they
    // close a two-node cycle that neither write would create alone — the
    // first fills Daniel's open parent slot with Mia, the second scaffolds
    // a brand-new parent union for Mia with Daniel as the sole partner, so
    // the two operations don't even collide on the same row.
    const aId = fixture.people.daniel
    const bId = fixture.people.mia

    // Two independent transactions, each adding an edge that is
    // individually safe but jointly cyclic. Both are started before either
    // commits (Promise.allSettled over two separate withTenant calls, not a
    // Promise.all sharing one tx — this is two real connections racing).
    const results = await Promise.allSettled([
      withTenant(fixture.tenantId, async (tx) => {
        await _addParent(ctx, tx, { childId: aId, parent: { existingId: bId } })
      }),
      withTenant(fixture.tenantId, async (tx) => {
        await _addParent(ctx, tx, { childId: bId, parent: { existingId: aId } })
      }),
    ])

    const succeeded = results.filter((r) => r.status === 'fulfilled').length
    expect(succeeded).toBe(1) // exactly one wins; the other must be rejected

    await withTenant(fixture.tenantId, async (tx) => {
      expect(await wouldCreateCycle(tx, aId, aId)).toBe(true) // sanity: self is always a cycle
      const desc = await descendantIdsForGuard(tx, aId)
      expect(desc).not.toContain(aId) // no actual cycle was committed
    })
  })
})
