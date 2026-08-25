import { sql } from 'drizzle-orm'
import type { TenantTx } from '@/lib/db/tenant'
import { wouldCreateCycle } from '@/lib/db/queries/graph-guard'
import { ActionError } from './context'

// Throwing wrappers around the pure db/queries/graph-guard predicates. These
// live here (not in db/queries) because ActionError belongs to the actions
// layer — db/queries must not depend on src/lib/actions (traversal.ts's
// existing consumers only ever go the other direction). Tasks 2, 3, and 5
// import assertNoCycleForEdge / assertNoCycleForUnionPartner from this file.

export async function assertNoCycleForEdge(
  tx: TenantTx, parentId: string, childId: string, message: string,
): Promise<void> {
  if (await wouldCreateCycle(tx, parentId, childId)) throw new ActionError(message)
}

// Putting `partnerId` into a slot on `unionId` makes them a parent of every
// child already linked to that union — so each of those edges must be
// checked. This is the case the add-relative picker structurally cannot
// cover, because the picker only ever knows the page's person, not their
// spouse (audit-dag F1).
export async function assertNoCycleForUnionPartner(
  tx: TenantTx, unionId: string, partnerId: string,
): Promise<void> {
  const res = await tx.execute(
    sql`SELECT person_id FROM child_link WHERE union_id = ${unionId}`,
  )
  const childIds = (res.rows as unknown as { person_id: string }[]).map((r) => r.person_id)
  // Sequential, not Promise.all: these queries share one `tx`, and pg
  // permits only one in-flight statement per connection.
  for (const childId of childIds) {
    await assertNoCycleForEdge(
      tx, partnerId, childId,
      'That change would make someone their own ancestor.',
    )
  }
}
