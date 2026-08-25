import { sql } from 'drizzle-orm'
import type { TenantTx } from '../tenant'

export type TraversalRow = { id: string; depth: number }

// Both queries: depth cap + path-array visited guard (cycle-proof even on
// malformed data), DISTINCT ON minimum depth, soft-deleted excluded.
// RLS scopes every referenced table to the current tenant.

export async function ancestorsOf(tx: TenantTx, personId: string, maxDepth = 12): Promise<TraversalRow[]> {
  const res = await tx.execute(sql`
    WITH RECURSIVE anc AS (
      SELECT p.id, 0 AS depth, ARRAY[p.id] AS path
      FROM person p WHERE p.id = ${personId} AND p.deleted_at IS NULL
      UNION ALL
      SELECT parent.id, anc.depth + 1, anc.path || parent.id
      FROM anc
      JOIN child_link cl ON cl.person_id = anc.id
      JOIN family_union fu ON fu.id = cl.union_id AND fu.deleted_at IS NULL
      JOIN person parent
        ON (parent.id = fu.partner_a_id OR parent.id = fu.partner_b_id)
       AND parent.deleted_at IS NULL
      WHERE anc.depth < ${maxDepth}
        AND NOT parent.id = ANY(anc.path)
    )
    SELECT DISTINCT ON (id) id, depth::int AS depth FROM anc
    WHERE depth > 0
    ORDER BY id, depth ASC
  `)
  return res.rows as unknown as TraversalRow[]
}

export async function descendantsOf(tx: TenantTx, personId: string, maxDepth = 12): Promise<TraversalRow[]> {
  const res = await tx.execute(sql`
    WITH RECURSIVE des AS (
      SELECT p.id, 0 AS depth, ARRAY[p.id] AS path
      FROM person p WHERE p.id = ${personId} AND p.deleted_at IS NULL
      UNION ALL
      SELECT child.id, des.depth + 1, des.path || child.id
      FROM des
      JOIN family_union fu
        ON (fu.partner_a_id = des.id OR fu.partner_b_id = des.id)
       AND fu.deleted_at IS NULL
      JOIN child_link cl ON cl.union_id = fu.id
      JOIN person child ON child.id = cl.person_id AND child.deleted_at IS NULL
      WHERE des.depth < ${maxDepth}
        AND NOT child.id = ANY(des.path)
    )
    SELECT DISTINCT ON (id) id, depth::int AS depth FROM des
    WHERE depth > 0
    ORDER BY id, depth ASC
  `)
  return res.rows as unknown as TraversalRow[]
}
