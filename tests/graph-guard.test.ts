import {
  describe, it, expect, beforeEach,
} from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import type { TenantTx } from '@/lib/db/tenant'
import { personRepo, unionRepo } from '@/lib/db/repos'
import {
  ancestorIdsForGuard, descendantIdsForGuard, wouldCreateCycle,
} from '@/lib/db/queries/graph-guard'
import { assertNoCycleForEdge, assertNoCycleForUnionPartner } from '@/lib/actions/graph-guard'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

// ---- local test helpers ----

// Inserts `count` generations of single-parent unions, oldest first. Used to
// prove the guard is NOT depth-capped the way traversal.ts's display queries
// are (audit-dag F2) — 15 generations exceeds traversal.ts's cap of 12.
async function buildLineage(tx: TenantTx, tenantId: string, count: number): Promise<string[]> {
  const ids: string[] = []
  let prev: string | null = null
  for (let i = 0; i < count; i += 1) {
    const p = await personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, sexAtBirth: 'U' })
    ids.push(p.id)
    if (prev !== null) {
      const union = await unionRepo.create(tx, {
        createdBy: TEST_ACTOR,
        tenantId, partnerAId: prev, partnerBId: null, type: 'UNKNOWN',
      })
      await unionRepo.addChild(tx, {
        createdBy: TEST_ACTOR,
        tenantId, unionId: union.id, personId: p.id,
        relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
      })
    }
    prev = p.id
  }
  return ids
}

// Inserts a child_link that makes `ancestorId` a child of a fresh union
// headed by `descendantId` — bypassing every action-layer guard, directly at
// the data layer. If `ancestorId` is already a real ancestor of
// `descendantId`, this closes a genuine cycle in the graph.
async function forceCycle(
  tx: TenantTx, tenantId: string, ancestorId: string, descendantId: string,
): Promise<void> {
  const union = await unionRepo.create(tx, {
    createdBy: TEST_ACTOR,
    tenantId, partnerAId: descendantId, partnerBId: null, type: 'UNKNOWN',
  })
  await unionRepo.addChild(tx, {
    createdBy: TEST_ACTOR,
    tenantId, unionId: union.id, personId: ancestorId,
    relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
  })
}

let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
})

describe('graph-guard', () => {
  it('reports a descendant as a cycle risk when made a parent', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      // Joseph descends from Patrick (Patrick -> James/Robert -> Thomas/
      // Margaret -> Joseph, per tests/traversal.test.ts), so making Joseph
      // Patrick's parent would close a cycle.
      expect(await wouldCreateCycle(tx, f.people.joseph, f.people.patrick)).toBe(true)
      // The reverse direction is a legitimate (if indirect) relationship.
      expect(await wouldCreateCycle(tx, f.people.patrick, f.people.joseph)).toBe(false)
    })
  })

  it('treats a person as their own cycle risk', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      expect(await wouldCreateCycle(tx, f.people.joseph, f.people.joseph)).toBe(true)
    })
  })

  it('counts soft-deleted people in the chain (audit-dag F3)', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      // Joseph -> Liam -> Mia is a single, unambiguous path (unlike the
      // Patrick/Joseph pair above, which has two routes through the cousin
      // marriage) — soft-deleting the sole intermediate, Liam, is the only
      // way this chain can still connect, so it isolates exactly the
      // soft-delete-inclusion behavior under test.
      await tx.execute(
        sql`UPDATE person SET deleted_at = now() WHERE id = ${f.people.liam}`,
      )
      expect(await descendantIdsForGuard(tx, f.people.joseph)).toContain(f.people.mia)
      expect(await wouldCreateCycle(tx, f.people.mia, f.people.joseph)).toBe(true)
    })
  })

  it('is not depth-capped (audit-dag F2)', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      // traversal.ts's display queries cap at depth 12; 15 generations
      // specifically proves the guard does not share that cap.
      const chain = await buildLineage(tx, f.tenantId, 15)
      expect(await descendantIdsForGuard(tx, chain[0])).toContain(chain[14])
      expect(await wouldCreateCycle(tx, chain[14], chain[0])).toBe(true)
    })
  })

  it('terminates on already-cyclic data instead of hanging', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      // Patrick is a genuine ancestor of Joseph; forcing Patrick to also be
      // Joseph's child closes a real cycle directly in the data, bypassing
      // every action-layer guard.
      await forceCycle(tx, f.tenantId, f.people.patrick, f.people.joseph)
      const ids = await descendantIdsForGuard(tx, f.people.joseph)
      expect(Array.isArray(ids)).toBe(true)
    })
  }, 5000)

  it('assertNoCycleForEdge throws ActionError with the given message', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      await expect(
        assertNoCycleForEdge(tx, f.people.joseph, f.people.patrick, 'nope'),
      ).rejects.toThrow('nope')
      await expect(
        assertNoCycleForEdge(tx, f.people.patrick, f.people.joseph, 'nope'),
      ).resolves.toBeUndefined()
    })
  })

  it('ancestorIdsForGuard mirrors descendantIdsForGuard', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      expect(await ancestorIdsForGuard(tx, f.people.joseph)).toContain(f.people.patrick)
      expect(await ancestorIdsForGuard(tx, f.people.patrick)).not.toContain(f.people.joseph)
    })
  })

  it('assertNoCycleForUnionPartner checks every existing child of the union', async () => {
    const f = fixture
    await withTenant(f.tenantId, async (tx) => {
      // Liam descends from Joseph; putting Liam on the open partner slot of
      // Joseph's own parents' union would make Liam a parent of Joseph
      // (thomasMargaret's existing child) — a cycle the add-relative picker
      // structurally cannot see, because it only knows the page's person,
      // never their spouse (audit-dag F1).
      await expect(
        assertNoCycleForUnionPartner(tx, f.unions.thomasMargaret, f.people.liam),
      ).rejects.toThrow()
      // Alice is unrelated to Joseph's line — must not be over-rejected.
      await expect(
        assertNoCycleForUnionPartner(tx, f.unions.thomasMargaret, f.people.alice),
      ).resolves.toBeUndefined()
    })
  })
})
