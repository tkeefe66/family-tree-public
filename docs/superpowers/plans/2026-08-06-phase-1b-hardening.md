# Phase 1b Hardening: Graph and History Integrity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close five Critical and eleven Important integrity defects found by an adversarial audit of phase 1b, so that the DAG invariant and the never-lose-history guarantee are enforced at write time on every path — including undo — before the app is deployed with real family data.

**Architecture:** One shared write-time invariant check (`src/lib/db/queries/graph-guard.ts`) becomes the single choke point every relationship write routes through: the family actions, the add-relative pickers, and the undo path. It differs from the existing display traversal in two decisive ways — it is **uncapped** (fails closed, not open) and it **counts soft-deleted people** (a removed person is still in the graph and can be restored). Separately, every path that clears an `is_preferred` flag or writes a soft-delete audit column is made to record revisions, closing silent-history gaps. A per-tenant advisory lock serializes check-then-write so two concurrent members cannot jointly commit a cycle.

**Tech Stack:** Existing stack only. Next.js App Router, TypeScript, Drizzle 0.45.2, Postgres with RLS, vitest. No new runtime dependencies.

## Global Constraints

- **No new runtime dependencies.** Existing stack only.
- **Zero `any`** anywhere in this codebase. Type assertions over escaping the type system.
- **Soft delete only.** The `app_rw` role has no DELETE grant. Never add one.
- **Revision history is append-only.** The `revision` table rejects UPDATE even for the admin role (`drizzle/0001_rls.sql:24-34`). Undo appends a new revision; it never mutates one.
- **Every mutation goes through a server action** that verifies session, verifies membership, and runs inside `withTenant`. No direct db access from `src/app/**`.
- **Standing security rule:** every action verifies all client-supplied ids through a tenant-scoped read before any insert or update — FK checks bypass RLS, so the guard read is the boundary, not the FK.
- **pg one-connection rule:** never `Promise.all` two queries sharing a single `tx`. Sequential awaits only.
- **Capture-first:** an empty or fuzzy date never blocks saving; `date_text` is preserved verbatim.
- Suite is **266/266 green** at the starting commit (`305928f`); `npm run build`, `npx tsc --noEmit`, and `npm run lint` are clean. Keep all four.
- Commit trailer: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`. Output one `Skill candidate:` line immediately before each commit.
- **Test DB required.** These tests run against real Postgres via the existing `withTenant`/`adminQuery` harness and the Sullivan fixture. No mocking of the database.

## Audit Provenance

Every defect below traces to a report in `.superpowers/sdd/2026-08-06-phase-1b-tree/`: `audit-dag.md`, `audit-dataloss.md`, `audit-ui-guards.md`, `audit-tenancy.md`. The tenancy audit found **no violations** — RLS, the tenant-derivation pipeline, and undo's target re-verification all hold. Do not "fix" tenancy behavior; only Task 8 touches that area, and only the test.

**All audit findings were derived by reading code, not by executing it.** Every task here is test-first specifically so each defect is proven real before it is fixed. If a test you write to demonstrate a defect unexpectedly passes, **stop and report NEEDS_CONTEXT** — do not adjust the test until it fails. A defect that cannot be reproduced may not exist, and that is a finding worth surfacing rather than papering over.

---

## File Structure

```
src/lib/db/queries/graph-guard.ts        # NEW — uncapped, soft-delete-inclusive reachability + cycle assertions
src/lib/db/queries/traversal.ts          # UNCHANGED — display traversal, stays capped and deleted-filtered
src/lib/db/tenant.ts                     # MODIFY — add per-tenant advisory lock helper
src/lib/actions/family.ts                # MODIFY — route every relationship write through the guard
src/lib/actions/undo.ts                  # MODIFY — checked write: staleness + cycle checks, grouped date undo
src/lib/actions/person.ts                # MODIFY — self-link hijack, soft-deleted focus person
src/lib/db/repos/names.ts                # MODIFY — record revisions when clearing sibling is_preferred
src/lib/db/repos/events.ts               # MODIFY — same, plus soft-delete audit fields
src/lib/db/repos/person.ts               # MODIFY — real before-value on soft delete, deletedBy in revision
src/app/(authed)/person/[id]/add/[relation]/page.tsx  # MODIFY — picker uses guard sets
drizzle/0002_graph_integrity.sql         # NEW — CHECK constraint on family_union partner slots
tests/graph-guard.test.ts                # NEW
tests/undo-checked-write.test.ts         # NEW
tests/revision-capture.test.ts           # NEW
tests/actions-family.test.ts             # MODIFY — extend
tests/import-boundary.test.ts            # MODIFY — transitive + dynamic imports, real allowlist
```

---

### Task 1: Cycle-safe graph guard primitive

**Files:**
- Create: `src/lib/db/queries/graph-guard.ts`
- Test: `tests/graph-guard.test.ts`

**Interfaces:**
- Consumes: `TenantTx` from `src/lib/db/tenant.ts`.
- Produces, relied on by Tasks 2, 3, and 5:
  - `descendantIdsForGuard(tx: TenantTx, personId: string): Promise<string[]>`
  - `ancestorIdsForGuard(tx: TenantTx, personId: string): Promise<string[]>`
  - `wouldCreateCycle(tx: TenantTx, parentId: string, childId: string): Promise<boolean>`
  - `assertNoCycleForEdge(tx: TenantTx, parentId: string, childId: string, message: string): Promise<void>` — throws `ActionError(message)`
  - `assertNoCycleForUnionPartner(tx: TenantTx, unionId: string, partnerId: string): Promise<void>`

**Why this is separate from `traversal.ts`:** the existing `ancestorsOf`/`descendantsOf` are **display** queries. They cap at depth 12 and skip soft-deleted people, both correct for rendering a focus view. Both are wrong for an invariant check: the cap makes the guard **fail open** past 12 generations (audit-dag F2), and skipping soft-deleted people lets a removal hide a chain that a one-click undo then restores (audit-dag F3, Critical). Do not modify `traversal.ts`. Do not make the guard call it.

**Termination without a depth cap:** the recursive CTE carries a `path` array and refuses to revisit an id already on the path. The graph is finite, so recursion terminates even if the data is already cyclic. The cap is what makes the existing query unsafe as a guard; the path array is what makes removing the cap safe.

**Union deletion:** keep `fu.deleted_at IS NULL`. A soft-deleted union's edges are genuinely gone and cannot return — `family_union.deleted_at` is deliberately **not** in undo's whitelist (`src/lib/actions/undo.ts:40-42`), so deleted unions are unresurrectable. Person deletion is the opposite: `person.deleted_at` **is** whitelisted, so deleted people must still count.

- [ ] **Step 1: Write the failing tests**

Create `tests/graph-guard.test.ts`. Follow the harness pattern already used in `tests/actions-family.test.ts` (real Postgres, `withTenant`, Sullivan fixture, `adminQuery` for setup).

```typescript
import { describe, expect, it } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import {
  ancestorIdsForGuard, assertNoCycleForEdge, descendantIdsForGuard, wouldCreateCycle,
} from '@/lib/db/queries/graph-guard'
import { seedSullivan } from './fixtures/sullivan'
import { resetDomainTables } from './helpers/reset'

describe('graph-guard', () => {
  it('reports a descendant as a cycle risk when made a parent', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      // Joseph descends from Patrick, so making Joseph Patrick's parent is a cycle.
      expect(await wouldCreateCycle(tx, f.josephId, f.patrickId)).toBe(true)
      // The reverse direction is the existing, legitimate relationship.
      expect(await wouldCreateCycle(tx, f.patrickId, f.josephId)).toBe(false)
    })
  })

  it('treats a person as their own cycle risk', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      expect(await wouldCreateCycle(tx, f.josephId, f.josephId)).toBe(true)
    })
  })

  it('counts soft-deleted people in the chain (audit-dag F3)', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      // Soft-delete an intermediate ancestor, then confirm the guard still sees through it.
      await tx.execute(
        sql`UPDATE person SET deleted_at = now() WHERE id = ${f.patrickId}`,
      )
      expect(await wouldCreateCycle(tx, f.josephId, f.patrickGrandparentId)).toBe(true)
      expect(await descendantIdsForGuard(tx, f.patrickGrandparentId)).toContain(f.josephId)
    })
  })

  it('is not depth-capped (audit-dag F2)', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      // Build a 15-generation chain from a fresh root; the display traversal
      // caps at 12, so this specifically proves the guard does not.
      const chain = await buildLineage(tx, f.tenantId, 15)
      expect(await descendantIdsForGuard(tx, chain[0])).toContain(chain[14])
      expect(await wouldCreateCycle(tx, chain[14], chain[0])).toBe(true)
    })
  })

  it('terminates on already-cyclic data instead of hanging', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      await forceCycle(tx, f.tenantId, f.josephId, f.patrickId)
      const ids = await descendantIdsForGuard(tx, f.josephId)
      expect(Array.isArray(ids)).toBe(true)
    })
  })

  it('assertNoCycleForEdge throws ActionError with the given message', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      await expect(
        assertNoCycleForEdge(tx, f.josephId, f.patrickId, 'nope'),
      ).rejects.toThrow('nope')
      await expect(
        assertNoCycleForEdge(tx, f.patrickId, f.josephId, 'nope'),
      ).resolves.toBeUndefined()
    })
  })

  it('ancestorIdsForGuard mirrors descendantIdsForGuard', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      expect(await ancestorIdsForGuard(tx, f.josephId)).toContain(f.patrickId)
      expect(await ancestorIdsForGuard(tx, f.patrickId)).not.toContain(f.josephId)
    })
  })
})
```

Write the two local helpers `buildLineage` (inserts N generations of single-parent unions and returns the ids oldest-first) and `forceCycle` (inserts a `child_link` making an ancestor a child of a descendant, bypassing the actions) at the bottom of the test file. Use `resetDomainTables` in a `beforeEach` exactly as the sibling test files do. Use the real fixture id names exported by `tests/fixtures/sullivan.ts` — read that file and use its actual exports rather than the placeholder names above if they differ.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/graph-guard.test.ts`
Expected: FAIL — module `@/lib/db/queries/graph-guard` not found.

- [ ] **Step 3: Implement the guard**

Create `src/lib/db/queries/graph-guard.ts`:

```typescript
import { sql } from 'drizzle-orm'
import type { TenantTx } from '../tenant'
import { ActionError } from '@/lib/actions/context'

// INVARIANT GUARD — deliberately different from queries/traversal.ts.
//
// traversal.ts is for DISPLAY: capped at depth 12, soft-deleted people
// skipped. Both are wrong for an invariant check.
//   * Uncapped: a cap makes the guard fail OPEN past the cap (audit-dag F2).
//     Termination is guaranteed by the `path` visited-array, not by the cap,
//     so removing the cap is safe even on already-corrupt data.
//   * Soft-deleted people are INCLUDED: person.deleted_at is undo-whitelisted,
//     so a removed person can return with one click. Skipping them lets a
//     removal hide a chain that undo then restores as a cycle (audit-dag F3).
//   * Soft-deleted UNIONS stay excluded: family_union.deleted_at is NOT
//     undo-whitelisted, so those edges cannot come back.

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

export async function assertNoCycleForEdge(
  tx: TenantTx, parentId: string, childId: string, message: string,
): Promise<void> {
  if (await wouldCreateCycle(tx, parentId, childId)) throw new ActionError(message)
}

// Putting `partnerId` into a slot on `unionId` makes them a parent of every
// child already linked to that union — so each of those edges must be checked.
// This is the case the add-relative picker structurally cannot cover, because
// the picker only ever knows the page's person, not their spouse (audit-dag F1).
export async function assertNoCycleForUnionPartner(
  tx: TenantTx, unionId: string, partnerId: string,
): Promise<void> {
  const res = await tx.execute(
    sql`SELECT person_id FROM child_link WHERE union_id = ${unionId}`,
  )
  const childIds = (res.rows as unknown as { person_id: string }[]).map((r) => r.person_id)
  for (const childId of childIds) {
    await assertNoCycleForEdge(
      tx, partnerId, childId,
      'That change would make someone their own ancestor.',
    )
  }
}
```

Note the sequential `for` loop in `assertNoCycleForUnionPartner` — do **not** `Promise.all` it; these queries share one `tx` and pg allows one statement per connection.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/graph-guard.test.ts`
Expected: PASS, all 7.

Then confirm nothing else regressed: `npm test` → 273/273 expected (266 + 7), `npx tsc --noEmit` clean, `npm run lint` clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/queries/graph-guard.ts tests/graph-guard.test.ts
git commit -m "feat: uncapped soft-delete-inclusive cycle guard primitive"
```

---

### Task 2: Route every family write through the guard

**Files:**
- Modify: `src/lib/actions/family.ts`
- Modify: `src/app/(authed)/person/[id]/add/[relation]/page.tsx`
- Test: `tests/actions-family.test.ts` (extend)

**Interfaces:**
- Consumes: `assertNoCycleForEdge`, `assertNoCycleForUnionPartner`, `descendantIdsForGuard`, `ancestorIdsForGuard` from Task 1.
- Produces: no new exports. Behavior change only.

**What this closes:** audit-dag F1 (Critical — the picker computes ancestors of the page's person, but `_addChild` writes to a union whose *other* partner was never checked; four ordinary clicks produce a cycle with no tampering), F2 (the picker's exclusion sets were depth-capped), F7, plus audit-ui-guards #4 (a relationship stored for a parent slot that does not exist) and #5 (a stripped `unionId` silently scaffolding a stray union).

Task 10 already added guards to `_addParent` and `_addSibling`. Those guards are correct but call the **capped, deleted-filtered** `traversal.ts` functions. Replace those calls with the Task 1 guard. Do not remove the guards.

- [ ] **Step 1: Write the failing tests**

Append to `tests/actions-family.test.ts`:

```typescript
it('_addChild checks the other partner of the union, not just the page person (audit-dag F1)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    // Y has a mother M. X marries Y. Adding M as a child of the X+Y union
    // would make M her own descendant, but X's own ancestor set is empty.
    const { unionId } = await _addSpouse(ctx, tx, {
      personId: f.unrelatedXId, spouse: { existingId: f.childWithMotherId },
    })
    await expect(
      _addChild(ctx, tx, { unionId, child: { existingId: f.motherId } }),
    ).rejects.toThrow(/own ancestor/i)
  })
})

it('_addChild rejects a relationship for a parent slot that is empty (audit-ui-guards #4)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    const single = await singleParentUnionId(tx, f)
    await expect(
      _addChild(ctx, tx, {
        unionId: single,
        child: { given: 'New', sex: 'U' },
        relationshipToParentB: 'ADOPTED',
      }),
    ).rejects.toThrow(/second parent/i)
  })
})

it('_addParent guard sees through a soft-deleted intermediate', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    await tx.execute(sql`UPDATE person SET deleted_at = now() WHERE id = ${f.patrickId}`)
    await expect(
      _addParent(ctx, tx, { childId: f.patrickGrandparentId, parent: { existingId: f.josephId } }),
    ).rejects.toThrow(/descendant/i)
  })
})
```

Use the real fixture exports; add the two small fixture people (`unrelatedXId`, `childWithMotherId`, `motherId`) to `tests/fixtures/sullivan.ts` only if equivalents do not already exist. Prefer reusing existing fixture people over growing the fixture.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/actions-family.test.ts`
Expected: the three new tests FAIL — the F1 case succeeds where it should reject, the empty-slot case succeeds, the soft-delete case succeeds.

- [ ] **Step 3: Implement**

In `src/lib/actions/family.ts`:

1. Replace the `ancestorsOf`/`descendantsOf` imports with the Task 1 guard imports.
2. In `_addChild`, after resolving `union` and the candidate child id, and before any insert:

```typescript
// The picker can only ever filter on the page's person; this union may have a
// second partner whose ancestry was never consulted (audit-dag F1). Check the
// real edge being created, for every partner slot that is filled.
for (const parentId of [union.partnerAId, union.partnerBId]) {
  if (parentId) {
    await assertNoCycleForEdge(
      tx, parentId, childId,
      'That change would make someone their own ancestor.',
    )
  }
}
```

3. In `_addChild`, reject a relationship for an empty slot:

```typescript
if (input.relationshipToParentB !== undefined && union.partnerBId === null) {
  throw new ActionError('This family has no second parent recorded yet.')
}
if (input.relationshipToParentA !== undefined && union.partnerAId === null) {
  throw new ActionError('This family has no first parent recorded yet.')
}
```

4. In `_addParent`, replace the Task 10 `descendantsOf` call with `assertNoCycleForEdge(tx, candidateId, input.childId, "That person is already a descendant — they can't also be a parent.")`, and additionally call `assertNoCycleForUnionPartner(tx, unionId, candidateId)` after the target union is known, because filling a slot affects every existing child of that union.
5. In `_addSibling`, replace the Task 10 `ancestorsOf` call with `assertNoCycleForEdge(tx, parentId, candidateId, "That person is already an ancestor — they can't also be a sibling.")` for each filled parent slot of the target's parent union.
6. In `_addChildToPerson`, apply the same edge check for `personId` and for `otherParent` when present.

In `src/app/(authed)/person/[id]/add/[relation]/page.tsx`, change `additionalExclusions` to call `ancestorIdsForGuard`/`descendantIdsForGuard` instead of `ancestorsOf`/`descendantsOf`. Keep the existing per-relation switch and directions exactly as Task 10 established them (`child` and `sibling` exclude ancestors; `parent` excludes descendants; `spouse` excludes nothing). The picker remains a usability filter; the action is the boundary.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/actions-family.test.ts`
Expected: PASS, all tests including the four Task 10 tests which must still pass unchanged.

Then: `npm test` (expect 276/276), `npx tsc --noEmit`, `npm run lint`, `npm run build` — all clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/family.ts "src/app/(authed)/person/[id]/add/[relation]/page.tsx" tests/actions-family.test.ts
git commit -m "fix: check the real edge on every relationship write, not just the page person"
```

---

### Task 3: Make undo a checked write

**Files:**
- Modify: `src/lib/actions/undo.ts`
- Test: `tests/undo-checked-write.test.ts` (create)

**Interfaces:**
- Consumes: `assertNoCycleForUnionPartner` from Task 1.
- Produces: no new exports. `_undoRevision` gains two pre-flight checks.

**What this closes:** audit-dag F4 (Critical) and F5 (Important), plus audit-ui-guards #7.

**Why this task exists at all:** `_undoRevision` applies a revision's `old_value` through `applyFieldUpdate` (`src/lib/actions/undo.ts:80-107`), a raw per-table `tx.update` that deliberately bypasses the repos and the actions. `family_union.partner_a_id` and `partner_b_id` sit in the same flat whitelist as `person.notes` (`undo.ts:40-42`). So **every guard added in Task 2 is reachable around via undo.** The auditor built a concrete sequence using only the correctly-guarded picker: add a parent (revision R1), undo R1 (which records R2), add that person as a child — the picker's exclusion is genuinely correct at that moment — then undo R2, restoring the partner slot and closing the loop. No picker or action-layer change can prevent this. The check must happen at write time inside undo.

Separately, `_undoRevision` never confirms the column still holds `rev.new_value`. Undoing an old revision therefore silently clobbers every later change to that field — a lost update with no cycle involved.

- [ ] **Step 1: Write the failing tests**

Create `tests/undo-checked-write.test.ts`:

```typescript
describe('undo is a checked write', () => {
  it('refuses to restore a partner slot that would close a cycle (audit-dag F4)', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const ctx = memberCtx(f)
      // 1. Y is a parent of C, leaving union (Y, null).
      const { unionId } = await _addChildToPerson(ctx, tx, {
        personId: f.yId, child: { existingId: f.cId },
      })
      // 2. X fills the open slot. R1 = partner_b_id: null -> X.
      await _addParent(ctx, tx, { childId: f.cId, parent: { existingId: f.xId } })
      const r1 = await latestRevision(tx, 'family_union', unionId, 'partner_b_id')
      // 3. Undo R1. Slot empties; X is no longer C's parent. Records R2.
      await _undoRevision(ctx, tx, { revisionId: r1.id })
      const r2 = await latestRevision(tx, 'family_union', unionId, 'partner_b_id')
      // 4. X becomes C's child — legitimately allowed right now.
      await _addChildToPerson(ctx, tx, { personId: f.cId, child: { existingId: f.xId } })
      // 5. Undoing R2 would restore X to the parent slot, closing X -> C -> X.
      await expect(
        _undoRevision(ctx, tx, { revisionId: r2.id }),
      ).rejects.toThrow(/own ancestor/i)
    })
  })

  it('refuses to apply a revision whose field has since changed (audit-dag F5)', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const ctx = memberCtx(f)
      await _updatePerson(ctx, tx, { personId: f.josephId, notes: 'first' })
      const rev = await latestRevision(tx, 'person', f.josephId, 'notes')
      await _updatePerson(ctx, tx, { personId: f.josephId, notes: 'second' })
      await expect(
        _undoRevision(ctx, tx, { revisionId: rev.id }),
      ).rejects.toThrow(/changed since/i)
      const after = await personRepo.get(tx, f.josephId)
      expect(after?.notes).toBe('second')  // 'second' was NOT clobbered
    })
  })

  it('still undoes the most recent change to a field', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const ctx = memberCtx(f)
      await _updatePerson(ctx, tx, { personId: f.josephId, notes: 'only' })
      const rev = await latestRevision(tx, 'person', f.josephId, 'notes')
      await expect(_undoRevision(ctx, tx, { revisionId: rev.id })).resolves.toEqual({ undone: true })
    })
  })

  it('undo-of-undo still round-trips', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const ctx = memberCtx(f)
      await _updatePerson(ctx, tx, { personId: f.josephId, notes: 'A' })
      const r1 = await latestRevision(tx, 'person', f.josephId, 'notes')
      await _undoRevision(ctx, tx, { revisionId: r1.id })
      const r2 = await latestRevision(tx, 'person', f.josephId, 'notes')
      await _undoRevision(ctx, tx, { revisionId: r2.id })
      expect((await personRepo.get(tx, f.josephId))?.notes).toBe('A')
    })
  })
})
```

Write `latestRevision(tx, tableName, recordId, field)` as a local helper returning the newest matching revision row.

The fourth test is the regression guard that matters most: the staleness check must compare against `rev.new_value`, not "is this the newest revision," or undo-of-undo breaks. `tests/undo.test.ts`'s existing 11 tests must also keep passing untouched.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/undo-checked-write.test.ts`
Expected: tests 1 and 2 FAIL (both undos succeed where they must reject); tests 3 and 4 PASS already.

- [ ] **Step 3: Implement**

In `_undoRevision` (`src/lib/actions/undo.ts:177`), after the target-record read at line 195 and before `applyFieldUpdate` at line 202:

```typescript
// STALENESS (audit-dag F5). Undo restores old_value, so it is only correct
// while the column still holds new_value. Without this, undoing an old
// revision silently clobbers every later edit to that field.
const currentRaw = (target as Record<string, unknown>)[jsKey]
const current = toJsonValue(currentRaw) ?? null
if (JSON.stringify(current) !== JSON.stringify(rev.newValue ?? null)) {
  throw new ActionError(
    'This has changed since that edit — undo the newer change first.',
  )
}

// CYCLE (audit-dag F4). applyFieldUpdate is a raw table write that bypasses
// the family actions, so partner-slot restores must be re-checked here or
// every guard in family.ts is reachable around via undo.
if (rev.tableName === 'family_union'
  && (rev.field === 'partner_a_id' || rev.field === 'partner_b_id')
  && value !== null) {
  await assertNoCycleForUnionPartner(tx, rev.recordId, value as string)
}
```

Move the `const cast` / `const value` / `const jsKey` block above these checks so `jsKey` and `value` are in scope.

`getTargetRecord` already returns the full row for every table, so `target` carries the current field value — but it is typed as `{ id: string }`. Widen that return type to the union of the real row types rather than casting to `Record<string, unknown>` if you can do so without `any`; if the union proves unwieldy, a single documented `as Record<string, unknown>` at the read site is acceptable, since this codebase permits assertions but not `any`.

**Grouped date undo (audit-dataloss #4, Important).** `recordRevisions` writes one row per changed column, so re-parsing a date produces five independently undoable revisions and the History UI offers an Undo per row — a user can undo `date_text` alone and leave the structured fields contradicting it, despite the code's own "all five move together" comment. Fix by giving date-field revisions a shared group token: extend `recordRevisions`' options with `groupId?: string`, have `_updateEvent` and the date pipeline pass one `crypto.randomUUID()` for all five date columns, and have `_undoRevision` undo the whole group atomically when the target revision carries a `groupId`. This needs a nullable `group_id` column on `revision` — add it in the Task 5 migration, and note the dependency in your report. If this expands beyond a contained change, **stop and report DONE_WITH_CONCERNS** with the date-grouping part unimplemented rather than half-building it; it is the least severe item in this task.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/undo-checked-write.test.ts tests/undo.test.ts`
Expected: PASS — all new tests plus all 11 pre-existing undo tests.

Then: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` — all clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/undo.ts tests/undo-checked-write.test.ts
git commit -m "fix: undo is a checked write — staleness and cycle guards"
```

---

### Task 4: Record revisions when clearing preference and on soft delete

**Files:**
- Modify: `src/lib/db/repos/names.ts:20-47`
- Modify: `src/lib/db/repos/events.ts:22-35,56-65`
- Modify: `src/lib/db/repos/person.ts:36-45`
- Test: `tests/revision-capture.test.ts` (create)

**Interfaces:**
- Consumes: `recordRevisions` from `src/lib/db/revisions.ts` (signature unchanged).
- Produces: no new exports. The repos now emit revisions they previously skipped.

**What this closes:** audit-dataloss Critical 1 and 2, plus Important 3 and audit-ui-guards #6.

**The defect.** `nameRepo.add` (`names.ts:21-25`) and `nameRepo.setPreferred` (`names.ts:37-39`) clear `is_preferred` on a person's other names with a bare UPDATE and **no revision**. `eventRepo.create` (`events.ts:23-32`) does the same for events and, unlike `setPreferred`, records nothing at all for the operation. The audit rates both Critical because they are reachable in two or three ordinary UI actions and they permanently erase which assertion was preferred — the app's central promise is that nothing recorded is ever silently lost, and an un-undoable, invisible change is a loss even though no row was deleted. A later undo can also leave a person with **zero** preferred names.

Two audit findings on soft delete belong here too. `personRepo.softDelete` (`person.ts:41-44`) and `eventRepo.softDelete` (`events.ts:61-64`) hardcode `before: { deletedAt: null }` regardless of the row's real prior state, so a double soft-delete fabricates a false "null → date" audit entry. Both also write `deletedBy` in the same UPDATE without capturing it, so undoing a removal restores `deletedAt` but leaves `deletedBy` permanently stale.

- [ ] **Step 1: Write the failing tests**

Create `tests/revision-capture.test.ts`:

```typescript
describe('revision capture completeness', () => {
  it('records a revision for each name demoted by adding a preferred name', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const first = await nameRepo.add(tx, { ...baseName(f), given: 'First', isPreferred: true })
      await nameRepo.add(tx, { ...baseName(f), given: 'Second', isPreferred: true })
      const revs = await revisionsFor(tx, 'person_name', first.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].oldValue).toBe(true)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('records a revision for each name demoted by setPreferred', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const a = await nameRepo.add(tx, { ...baseName(f), given: 'A', isPreferred: true })
      const b = await nameRepo.add(tx, { ...baseName(f), given: 'B', isPreferred: false })
      await nameRepo.setPreferred(tx, b.id, f.userId)
      const revs = await revisionsFor(tx, 'person_name', a.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('records a revision for each event demoted by creating a preferred event', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const first = await eventRepo.create(tx, { ...baseEvent(f), isPreferred: true })
      await eventRepo.create(tx, { ...baseEvent(f), isPreferred: true })
      const revs = await revisionsFor(tx, 'event', first.id, 'is_preferred')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(false)
    })
  })

  it('undoing a demotion never leaves a person with zero preferred names', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      const a = await nameRepo.add(tx, { ...baseName(f), given: 'A', isPreferred: true })
      const b = await nameRepo.add(tx, { ...baseName(f), given: 'B', isPreferred: true })
      const demotion = (await revisionsFor(tx, 'person_name', a.id, 'is_preferred'))[0]
      await _undoRevision(memberCtx(f), tx, { revisionId: demotion.id })
      const preferred = await preferredNamesFor(tx, f.personId)
      expect(preferred.length).toBeGreaterThanOrEqual(1)
      expect(preferred.map((n) => n.id)).toContain(a.id)
      expect(b.id).toBeDefined()
    })
  })

  it('soft delete captures deletedBy and the real prior deletedAt', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      await personRepo.softDelete(tx, f.josephId, f.userId)
      const revs = await revisionsFor(tx, 'person', f.josephId, 'deleted_by')
      expect(revs).toHaveLength(1)
      expect(revs[0].newValue).toBe(f.userId)
    })
  })

  it('a second soft delete does not fabricate a null -> date revision', async () => {
    const f = await seedSullivan()
    await withTenant(f.tenantId, async (tx) => {
      await personRepo.softDelete(tx, f.josephId, f.userId)
      const firstCount = (await revisionsFor(tx, 'person', f.josephId, 'deleted_at')).length
      await personRepo.softDelete(tx, f.josephId, f.userId)
      const revs = await revisionsFor(tx, 'person', f.josephId, 'deleted_at')
      const fabricated = revs.filter((r) => r.oldValue === null).length
      expect(fabricated).toBe(firstCount)
    })
  })
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/revision-capture.test.ts`
Expected: FAIL — tests 1, 2, 3 find zero revisions; test 4 finds zero preferred names; tests 5 and 6 fail on the missing `deleted_by` revision and the fabricated entry.

- [ ] **Step 3: Implement**

`names.ts` — in both `add` and `setPreferred`, select the rows about to be demoted, then record one revision per demoted row:

```typescript
async function clearPreferredNames(
  tx: TenantTx, personId: string, tenantId: string, actor?: string, exceptId?: string,
): Promise<void> {
  const demoted = await tx.select().from(personName).where(
    and(eq(personName.personId, personId), eq(personName.isPreferred, true)),
  )
  for (const row of demoted) {
    if (row.id === exceptId) continue
    await tx.update(personName).set({ isPreferred: false }).where(eq(personName.id, row.id))
    // Demotion is a real, undoable change — recording it is what keeps the
    // "which assertion was preferred" history from vanishing (audit-dataloss C1).
    await recordRevisions(tx, {
      tenantId, tableName: 'person_name', recordId: row.id,
      before: { isPreferred: true }, after: { isPreferred: false }, changedBy: actor,
    })
  }
}
```

Call it from `add` (when `input.isPreferred`, passing `input.tenantId` and `input.createdBy`) and from `setPreferred` (passing `before.tenantId`, `actor`, and `exceptId: nameId`). `add` currently takes no actor parameter — use `input.createdBy`, which `PersonNameCreate` already carries.

`events.ts` — add the equivalent `clearPreferredEvents` scoped by `(subjectType, subjectId, type)`, matching the existing per-type semantics documented at `events.ts:17-21`. Call it from `create`.

`person.ts` and `events.ts` `softDelete` — use the row's real prior values and capture `deletedBy`:

```typescript
await recordRevisions(tx, {
  tenantId: before.tenantId, tableName: 'person', recordId: id,
  before: {
    deletedAt: before.deletedAt ? before.deletedAt.toISOString() : null,
    deletedBy: before.deletedBy ?? null,
  },
  after: { deletedAt: deletedAt.toISOString(), deletedBy: actor ?? null },
  changedBy: actor,
})
```

`recordRevisions` already skips fields whose before and after match (`revisions.ts:21`), so a repeat soft-delete of an already-deleted row emits nothing for unchanged columns rather than a false entry.

Finally, add `deleted_by` to undo's `person` and `event` whitelists (`undo.ts:33-35,46-50`) with the `identity` caster, so a restored removal also restores the audit column.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/revision-capture.test.ts tests/undo.test.ts tests/repos-revisions.test.ts`
Expected: PASS. The existing revision and repo tests must still pass — if any now sees extra revision rows, judge carefully whether the test's expectation was encoding the bug, and say so explicitly in your report rather than loosening an assertion silently.

Then: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` — all clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/repos/names.ts src/lib/db/repos/events.ts src/lib/db/repos/person.ts src/lib/actions/undo.ts tests/revision-capture.test.ts
git commit -m "fix: record revisions for preference demotion and soft-delete audit fields"
```

---

### Task 5: Partner-slot integrity constraint

**Files:**
- Create: `drizzle/0002_graph_integrity.sql`
- Modify: `src/lib/actions/family.ts` (`_addParent`)
- Modify: `src/lib/db/schema.ts` (add `group_id` to `revision` if Task 3 implemented date grouping)
- Test: `tests/actions-family.test.ts` (extend)

**Interfaces:**
- Consumes: nothing new.
- Produces: a DB-level `CHECK` that makes the invariant unbreakable regardless of application code.

**What this closes:** audit-dag F6. `_addParent` (`family.ts:239-247`) fills whichever partner slot is open without checking the other slot. `_addSpouse` has this check (`family.ts:109-111`); `_addParent` does not. Result: a union where both partner slots hold the same person, who then renders as their own spouse, and whose GEDCOM export emits `HUSB` and `WIFE` pointing at the same individual.

- [ ] **Step 1: Write the failing test**

```typescript
it('_addParent refuses to fill a slot with the person already in the other slot (audit-dag F6)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    const { unionId } = await _addChildToPerson(ctx, tx, {
      personId: f.xId, child: { existingId: f.cId },
    })
    await expect(
      _addParent(ctx, tx, { childId: f.cId, parent: { existingId: f.xId } }),
    ).rejects.toThrow(/already a parent/i)
    const u = await unionRepo.get(tx, unionId)
    expect(u?.partnerBId).toBeNull()
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/actions-family.test.ts -t 'other slot'`
Expected: FAIL — the add succeeds and `partnerBId` equals `partnerAId`.

- [ ] **Step 3: Implement**

In `_addParent`, before filling a slot:

```typescript
if (union.partnerAId === candidateId || union.partnerBId === candidateId) {
  throw new ActionError('That person is already a parent in this family.')
}
```

Create `drizzle/0002_graph_integrity.sql`:

```sql
-- Application-level guards can be bypassed by any future code path that
-- writes family_union directly (undo's applyFieldUpdate already does).
-- This makes the invariant unbreakable at the storage layer.
ALTER TABLE family_union
  ADD CONSTRAINT family_union_distinct_partners
  CHECK (partner_a_id IS DISTINCT FROM partner_b_id);
```

If Task 3 implemented grouped date undo, add to the same migration:

```sql
ALTER TABLE revision ADD COLUMN group_id uuid;
CREATE INDEX revision_group_id_idx ON revision (group_id) WHERE group_id IS NOT NULL;
```

and mirror the column in `src/lib/db/schema.ts`. Apply the migration the same way the repo's existing migrations are applied — check `package.json` scripts and the `drizzle/` directory conventions rather than inventing a command.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/actions-family.test.ts`
Expected: PASS.

Then: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` — all clean. Confirm the migration actually applied by querying the constraint, and paste the output in your report.

- [ ] **Step 5: Commit**

```bash
git add drizzle/0002_graph_integrity.sql src/lib/db/schema.ts src/lib/actions/family.ts tests/actions-family.test.ts
git commit -m "fix: partner slots must hold distinct people, enforced in DB"
```

---

### Task 6: Soft-deleted records stop being reachable

**Files:**
- Modify: `src/lib/actions/family.ts` (`resolvePerson`, and the focus-person read in each add action)
- Modify: `src/lib/actions/person.ts:87-90` (`_createPerson`)
- Test: `tests/actions-family.test.ts`, `tests/actions-person.test.ts` (extend)

**Interfaces:**
- Consumes: nothing new.
- Produces: no new exports.

**What this closes:** audit-ui-guards #1, #2, #3, and audit-dataloss #5.

`resolvePerson` (`family.ts:30-40`) resolves an `existingId` via `personRepo.get`, which has no `deletedAt` filter (`person.ts:17-20`), while the picker uses `listPeople`, which excludes removed people. A devtools-edited `existingId` therefore links a live union to a "removed" person. The same root cause runs the other way: the add-relative page 404s for a removed focus person, but the actions never re-check `personId`. And `_createPerson` unconditionally overwrites `membership.linkedPersonId` whenever `isSelf` is true, while the link that sets it is only rendered at cold start — an old bookmark to `/person/new?self=1` silently re-points your self-link.

- [ ] **Step 1: Write the failing tests**

```typescript
it('rejects an existingId pointing at a removed person (audit-ui-guards #1)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    await personRepo.softDelete(tx, f.aliceId, f.userId)
    await expect(
      _addSpouse(ctx, tx, { personId: f.josephId, spouse: { existingId: f.aliceId } }),
    ).rejects.toThrow(/removed/i)
  })
})

it('rejects adding a relative to a removed focus person (audit-ui-guards #2)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    await personRepo.softDelete(tx, f.josephId, f.userId)
    await expect(
      _addSpouse(ctx, tx, { personId: f.josephId, spouse: { given: 'New', sex: 'U' } }),
    ).rejects.toThrow(/removed/i)
  })
})

it('does not re-point an existing self-link (audit-ui-guards #3)', async () => {
  const f = await seedSullivan()
  await withTenant(f.tenantId, async (tx) => {
    const ctx = memberCtx(f)
    const first = await _createPerson(ctx, tx, { given: 'Me', sex: 'U', isSelf: true })
    await expect(
      _createPerson(ctx, tx, { given: 'Impostor', sex: 'U', isSelf: true }),
    ).rejects.toThrow(/already linked/i)
    expect(await linkedPersonId(tx, ctx)).toBe(first.personId)
  })
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/actions-family.test.ts tests/actions-person.test.ts`
Expected: the three new tests FAIL — all three operations currently succeed.

- [ ] **Step 3: Implement**

In `family.ts`, add a shared helper and use it everywhere a person id is resolved:

```typescript
async function requireLivePerson(tx: TenantTx, id: string): Promise<Person> {
  const p = await personRepo.get(tx, id)
  if (!p) throw new ActionError('Record not found')
  if (p.deletedAt) throw new ActionError('That person has been removed from the tree.')
  return p
}
```

Replace the `personRepo.get` calls in `resolvePerson` and in the focus-person reads of `_addSpouse`, `_addParent`, `_addSibling`, `_addChild`, and `_addChildToPerson`. Do **not** change `personRepo.get` itself — undo's `getTargetRecord` depends on it returning soft-deleted rows so a removal can be undone.

In `person.ts` `_createPerson`, make the self-link claim conditional:

```typescript
if (input.isSelf) {
  const existing = await linkedPersonIdFor(tx, ctx)
  if (existing) throw new ActionError('You are already linked to a person in this tree.')
  // ...existing link-setting code
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/actions-family.test.ts tests/actions-person.test.ts`
Expected: PASS. Cold-start self-linking must still work — verify the existing cold-start test still passes.

Then: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` — all clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/family.ts src/lib/actions/person.ts tests/actions-family.test.ts tests/actions-person.test.ts
git commit -m "fix: removed people are not linkable and self-link cannot be hijacked"
```

---

### Task 7: Serialize check-then-write against concurrent mutation

**Files:**
- Modify: `src/lib/db/tenant.ts`
- Modify: `src/lib/actions/family.ts`, `src/lib/actions/undo.ts` (take the lock)
- Test: `tests/graph-concurrency.test.ts` (create)

**Interfaces:**
- Consumes: `TenantTx`.
- Produces: `lockTenantGraph(tx: TenantTx, tenantId: string): Promise<void>`

**What this closes:** the gap every auditor flagged and none could rule out. Each cycle guard reads the graph and then writes, in that order. Two members acting at the same moment can each pass their own check and jointly commit a cycle that neither would have created alone. **The Task 2 and Task 3 guards are vulnerable to this too** — this task is what makes them actually sound, not merely correct in isolation.

A per-tenant Postgres advisory lock, taken inside the transaction before the first guard read, serializes graph mutations per family tree. Contention is irrelevant at this scale — a family tree sees single-digit concurrent writers — and it is far simpler to reason about than SERIALIZABLE isolation with retry.

- [ ] **Step 1: Write the failing test**

```typescript
it('two concurrent relationship writes cannot jointly create a cycle', async () => {
  const f = await seedSullivan()
  // Two independent transactions, each adding an edge that is individually
  // safe but jointly cyclic. Start both before either commits.
  const results = await Promise.allSettled([
    withTenant(f.tenantId, async (tx) => {
      await _addParent(memberCtx(f), tx, { childId: f.aId, parent: { existingId: f.bId } })
    }),
    withTenant(f.tenantId, async (tx) => {
      await _addParent(memberCtx(f), tx, { childId: f.bId, parent: { existingId: f.aId } })
    }),
  ])
  const succeeded = results.filter((r) => r.status === 'fulfilled').length
  expect(succeeded).toBe(1)  // exactly one wins; the other must be rejected
  await withTenant(f.tenantId, async (tx) => {
    expect(await wouldCreateCycle(tx, f.aId, f.aId)).toBe(true)  // sanity: self is always a cycle
    const desc = await descendantIdsForGuard(tx, f.aId)
    expect(desc).not.toContain(f.aId)  // no actual cycle was committed
  })
})
```

This test is inherently timing-dependent. If it proves flaky or cannot reliably interleave the two transactions with this harness, **say so plainly in your report and describe what you observed** rather than deleting it or weakening it into a test that always passes. A documented untestable-here is far more useful than a green test that verifies nothing.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/graph-concurrency.test.ts`
Expected: FAIL — both transactions succeed and a cycle is committed.

- [ ] **Step 3: Implement**

In `src/lib/db/tenant.ts`:

```typescript
// Serializes graph mutations per tenant. Every cycle guard reads-then-writes,
// so without this two concurrent writers can each pass their own check and
// jointly commit a cycle. Transaction-scoped: released on commit or rollback.
// Contention is a non-issue at family-tree scale.
export async function lockTenantGraph(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`)
}
```

Call `await lockTenantGraph(tx, ctx.tenantId)` as the first statement in `_addChild`, `_addChildToPerson`, `_addParent`, `_addSibling`, `_addSpouse`, and in `_undoRevision` when the revision targets `family_union` or `child_link` or is a `person.deleted_at` restore.

Take the lock **before** the first guard read, never between the read and the write.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/graph-concurrency.test.ts`
Expected: PASS — exactly one transaction succeeds, no cycle committed.

Then the full suite plus tsc, lint, and build. Watch specifically for tests that now deadlock or time out — a lock taken in the wrong order will surface as a hang, not a failure.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/tenant.ts src/lib/actions/family.ts src/lib/actions/undo.ts tests/graph-concurrency.test.ts
git commit -m "fix: serialize graph check-then-write with a per-tenant advisory lock"
```

---

### Task 8: Make the import-boundary test enforce what it claims

**Files:**
- Modify: `tests/import-boundary.test.ts`
- Test: same file

**Interfaces:** none.

**What this closes:** audit-tenancy's one finding. The test currently greps `src/app/**` for the literal string `from '@/lib/db/client'`. It does not catch a transitive import (a new `src/lib` helper that wraps `db` unsafely and is imported by an app file), it does not catch dynamic `import()`, and the allowlist it describes exists only as a prose comment enforced against nothing.

This task does **not** resolve whether `src/lib/actions/undo.ts` should be importing the db client directly — that is a ledgered decision for the final review. Encode the current state as the allowlist and leave the ruling to the human.

- [ ] **Step 1: Write the failing test**

Add to `tests/import-boundary.test.ts`:

```typescript
it('catches a transitive path from src/app to the db client', () => {
  const offenders = appFilesReaching('@/lib/db/client')
  expect(offenders).toEqual([])
})

it('enforces the db-client allowlist as data, not a comment', () => {
  const actual = filesImporting('@/lib/db/client').sort()
  expect(actual).toEqual(DB_CLIENT_ALLOWLIST)
})

it('catches dynamic imports of the db client from src/app', () => {
  const dynamic = grepAll(/import\(\s*['"]@\/lib\/db\/client['"]\s*\)/, 'src/app')
  expect(dynamic).toEqual([])
})
```

Define `DB_CLIENT_ALLOWLIST` as an explicit sorted array of the files that legitimately import the client today — determine it by reading the repo, and include `src/lib/actions/undo.ts` with an inline comment marking it as the pending ledgered exception. Implement `appFilesReaching` by building an import graph from `src/app/**` and following relative and `@/`-aliased imports until it either reaches the client module or exhausts the graph; guard against import cycles with a visited set.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/import-boundary.test.ts`
Expected: FAIL — the helpers do not exist yet.

- [ ] **Step 3: Implement the helpers**

Build the import graph with Node's `fs` and a regex over `import ... from '...'` and `import('...')`, resolving `@/` to `src/`. Keep it in the test file — this is test infrastructure, not production code, and it has no other consumer.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/import-boundary.test.ts`
Expected: PASS. If a real transitive violation surfaces, that is a genuine finding — **report it, do not silently add it to the allowlist.**

Then the full suite plus tsc, lint, and build.

- [ ] **Step 5: Commit**

```bash
git add tests/import-boundary.test.ts
git commit -m "test: import boundary catches transitive and dynamic db-client imports"
```

---

### Task 9: Verify the audit's Critical sequences are actually closed

**Files:**
- Test: `tests/audit-regression.test.ts` (create)

**Interfaces:** none. This task adds no production code.

**Why it is separate.** Tasks 1-8 each fix a defect and test that fix in isolation. This task re-runs the auditors' original end-to-end attack sequences against the hardened code, as one suite, so a future refactor that quietly reopens one of them fails loudly. These are the sequences a reviewer would otherwise have to trust were covered.

- [ ] **Step 1: Write the tests**

Create `tests/audit-regression.test.ts` with one test per audit Critical, each named for its finding and each carrying a comment citing the audit report and the original repro. Reproduce, exactly as written in the audit reports:

1. **audit-dag F1** — Y has mother M; X marries Y; on X's page add M as a child of the X+Y union. Must reject.
2. **audit-dag F3** — A→B→C; soft-delete B; add A as C's child; undo the removal. The add must reject, so the removal-undo never gets the chance to close the loop.
3. **audit-dag F4** — the five-step add-parent / undo / add-child / undo-the-undo sequence from Task 3. Must reject at step 5.
4. **audit-dataloss C1** — add two preferred names in sequence, then undo the demotion; the person must still have at least one preferred name and the demotion must appear in history.
5. **audit-dataloss C2** — create two preferred events of the same type; the demotion must appear in history.

Each test asserts both the rejection or recorded revision **and** that the database is in the expected state afterward — a rejected action must leave no partial rows behind.

- [ ] **Step 2: Run**

Run: `npx vitest run tests/audit-regression.test.ts`
Expected: PASS, all five, with no production changes needed. **If any fails, that is the real deliverable of this task** — a Critical the earlier tasks did not actually close. Report it as DONE_WITH_CONCERNS with the failing sequence, do not patch production code inside this task.

- [ ] **Step 3: Commit**

```bash
git add tests/audit-regression.test.ts
git commit -m "test: end-to-end regression suite for every audited Critical"
```

---

## Deferred — not in this plan

Recorded so the phase gate can state them explicitly rather than leaving them implicit:

- **Live RLS verification against a running database.** The tenancy audit's conclusion is static-code only. Worth a one-off live check before real family data lands, but it is verification, not a code change.
- **Pre-existing corrupt data.** A code audit cannot find already-committed cycles. Production has zero person records today, so there is nothing to clean — but if that changes before this plan lands, a data audit is needed first.
- **`unionRepo.updateChild` has no production caller**, and its comment claiming undo calls it is stale (`repos/unions.ts:51-53`). Harmless; fix the comment opportunistically if a task touches that file.
- **Duplicate `child_link` rows** are possible (no unique index) — audit-dag F8, Minor.
- **`eventRepo.update`'s type surface allows `isPreferred`** with no clearing logic. Currently unreachable, since no action passes it, but it is a landmine for future code. Consider removing it from `EventPatch`.
- Task 9 minors already ledgered: "Also recorded" lines omit place, add-forms carry unmandated "Make preferred" checkboxes, generic Undo button labels, MARRIAGE/DIVORCE offered as person-subject events.

---

## Self-Review (performed)

**Spec coverage.** Every Critical and Important from the four audit reports maps to a task: DAG F1→T2, F2→T1+T2, F3→T1, F4→T3, F5→T3, F6→T5, F7→T2, F8→deferred (Minor); dataloss C1/C2→T4, deletedBy→T4, date-group undo→T3, soft-deleted editability→T6; ui-guards #1/#2→T6, #3→T6, #4→T2, #5→T2, #6→T4, #7→T3, #8→deferred (Minor); tenancy boundary-test weakness→T8. Concurrency, which no audit could rule out, →T7. Audit sequences re-verified end-to-end →T9.

**Placeholder scan.** No TBDs. Every code step carries real code. Three places deliberately defer to the implementer's reading of the repo rather than guessing: the exact Sullivan fixture export names, the migration-apply command, and the `DB_CLIENT_ALLOWLIST` contents — each is stated as "read the file and use its actual values," which is an instruction, not a placeholder. Task 3's date-grouping and Task 7's concurrency test both carry explicit escape hatches with instructions to report rather than fake success.

**Type consistency.** `descendantIdsForGuard`/`ancestorIdsForGuard`/`wouldCreateCycle`/`assertNoCycleForEdge`/`assertNoCycleForUnionPartner` are defined in Task 1 and consumed under those exact names in Tasks 2, 3, and 5. `lockTenantGraph` is defined in Task 7 and used only there. `requireLivePerson` is defined and used within Task 6. `clearPreferredNames`/`clearPreferredEvents` are internal to Task 4. Task 5's `revision.group_id` is conditional on Task 3 implementing date grouping, and both tasks state that dependency.

**Ordering.** Task 1 must precede 2, 3, and 5. Task 3's optional date-grouping needs Task 5's migration column, so if implemented, Task 5's migration must land first or Task 3 must defer that piece — stated in both tasks. Tasks 6 and 8 are independent and may run in any order. Task 9 must run last.
