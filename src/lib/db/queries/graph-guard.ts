import { sql } from 'drizzle-orm'
import type { TenantTx } from '../tenant'

// INVARIANT GUARD — deliberately different from queries/traversal.ts.
//
// traversal.ts is for DISPLAY: capped at depth 12, soft-deleted people
// skipped. Both are wrong for an invariant check.
//   * Uncapped: a cap makes the guard fail OPEN past the cap (audit-dag F2).
//     Termination is guaranteed by the `path` visited-array, not by the cap,
//     so removing the cap is safe even on already-corrupt data — the graph
//     is finite, and a walk can never revisit an id already on its own path.
//   * Soft-deleted people are INCLUDED: person.deleted_at is undo-whitelisted
//     (src/lib/actions/undo.ts), so a removed person can return with one
//     click. Skipping them lets a removal hide a chain that undo then
//     restores as a cycle (audit-dag F3).
//   * Soft-deleted UNIONS stay excluded: family_union.deleted_at is NOT
//     undo-whitelisted, so those edges cannot come back.
//
// This module holds pure, throw-free predicates only — no ActionError, no
// dependency on the actions layer. db/queries is consumed BY src/lib/actions
// (see traversal.ts <- actions/family.ts), never the other way around; the
// throwing assert helpers built on top of these predicates live in
// src/lib/actions/graph-guard.ts, next to the layer that owns ActionError.

async function reachable(
  tx: TenantTx, personId: string, direction: 'down' | 'up',
): Promise<string[]> {
  const step = direction === 'down'
    ? sql`
        JOIN family_union fu
          ON (fu.partner_a_id = walk.id OR fu.partner_b_id = walk.id)
         AND fu.deleted_at IS NULL
        JOIN child_link cl ON cl.union_id = fu.id
        JOIN person nxt ON nxt.id = cl.person_id`
    : sql`
        JOIN child_link cl ON cl.person_id = walk.id
        JOIN family_union fu ON fu.id = cl.union_id AND fu.deleted_at IS NULL
        JOIN person nxt ON (nxt.id = fu.partner_a_id OR nxt.id = fu.partner_b_id)`

  const res = await tx.execute(sql`
    WITH RECURSIVE walk AS (
      SELECT p.id, ARRAY[p.id] AS path
      FROM person p WHERE p.id = ${personId}
      UNION ALL
      SELECT nxt.id, walk.path || nxt.id
      FROM walk
      ${step}
      WHERE NOT nxt.id = ANY(walk.path)
    )
    SELECT DISTINCT id FROM walk WHERE id <> ${personId}
  `)
  return (res.rows as unknown as { id: string }[]).map((r) => r.id)
}

export async function descendantIdsForGuard(tx: TenantTx, personId: string): Promise<string[]> {
  return reachable(tx, personId, 'down')
}

export async function ancestorIdsForGuard(tx: TenantTx, personId: string): Promise<string[]> {
  return reachable(tx, personId, 'up')
}

// Adding the edge parent -> child creates a cycle iff they are the same
// person, or the prospective parent already descends from the child.
export async function wouldCreateCycle(
  tx: TenantTx, parentId: string, childId: string,
): Promise<boolean> {
  if (parentId === childId) return true
  const descendants = await descendantIdsForGuard(tx, childId)
  return descendants.includes(parentId)
}
