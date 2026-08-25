# Whole-Tree View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/tree` route drawing every person in the tenant as one connected chart — great-grandparents, aunts, uncles, cousins — leaving the per-person focus view untouched.

**Architecture:** A new query loads the whole tenant; a new pure layout computes generations (contract partners into components, then layer the resulting DAG by longest path) and coordinates; the existing `TreeChart` is refactored into a renderer that takes a finished layout, so both views draw through one component.

**Tech Stack:** Next 16 App Router (server components), React 19, Drizzle, CSS Modules, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-11-whole-tree-view-design.md`

## Global Constraints

- **Read the Next docs before writing route code.** `node_modules/next/dist/docs/` — this is not the Next.js in your training data.
- **18px type floor** (`--font-size-body`). Nothing in the chart reads smaller.
- **No hardcoded colors or spacing** — tokens only, from `src/app/ui/tokens.css`.
- **44px minimum tap target**; controls use `--control-height`.
- **Server-first.** `TreeViewport` stays the only `'use client'` file. Layout is computed on the server.
- **No new dependencies.**
- **The chart must render with JavaScript disabled.**
- **The focus page must not change behaviour.** Its existing tests are the regression net; if any of them change, that is a bug in this work.
- Run `npm run lint`, `npx tsc --noEmit`, and `npm test` before any commit claiming a task is done.
- Pure-layout tests must not touch the database.

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/domain/tree-generations.ts` (new) | Partner contraction + DAG layering. Pure, no coordinates. |
| `src/lib/domain/whole-tree-layout.ts` (new) | Coordinates for the whole tree, using the above. |
| `src/lib/domain/tree-layout.ts` (modify) | Focus layout. `Band` widens to `number`; shared constants exported. |
| `src/lib/db/queries/profile.ts` (modify) | `getFamilyGraph`, `FamilyGraph`; export `buildCards`. |
| `src/app/(authed)/_components/TreeChart.tsx` (moved + modified) | Pure renderer over a finished layout, shared by both views. |
| `src/app/(authed)/tree/page.tsx` (new) | The `/tree` route. |
| `src/app/(authed)/layout.tsx` (modify) | Nav "Tree" → `/tree`. |
| `src/lib/fixtures/big-tree.ts` (new) | Synthetic N-person tree for scale measurement. |

`TreeChart` and its CSS move from `person/[id]/_components/` to
`(authed)/_components/` because two routes now use it. `TreeViewport` moves with
it for the same reason.

---

### Task 1: Generation assignment

**Files:**
- Create: `src/lib/domain/tree-generations.ts`
- Test: `tests/tree-generations.test.ts`

**Interfaces:**
- Consumes: `TreeUnion` from `@/lib/db/queries/profile`.
- Produces:

```ts
export type Generations = {
  /** personId -> generation, 0 = topmost. Every id passed in appears. */
  byPerson: Map<string, number>
  /** personId -> component id, for placing disconnected families apart. */
  componentOf: Map<string, string>
  /** Components whose layering could not be resolved because the data holds a
   *  cycle. Zero on healthy data; non-zero means someone is their own
   *  ancestor. */
  cyclicComponents: number
}

export function assignGenerations(
  personIds: string[], unions: TreeUnion[],
): Generations
```

- [ ] **Step 1: Write the failing tests**

Create `tests/tree-generations.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { assignGenerations } from '@/lib/domain/tree-generations'
import type { TreeUnion } from '@/lib/db/queries/profile'

const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})

describe('assignGenerations', () => {
  it('a three-generation chain lands on 0, 1, 2', () => {
    const g = assignGenerations(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ])
    expect(g.byPerson.get('gran')).toBe(0)
    expect(g.byPerson.get('mum')).toBe(1)
    expect(g.byPerson.get('me')).toBe(2)
  })

  it('siblings share a generation, and so do their children', () => {
    const g = assignGenerations(['p', 'a', 'b', 'a2', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'p', childIds: ['a', 'b'] }),
      union({ unionId: 'u2', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u3', partnerAId: 'b', childIds: ['b2'] }),
    ])
    expect(g.byPerson.get('a')).toBe(g.byPerson.get('b'))
    expect(g.byPerson.get('a2')).toBe(g.byPerson.get('b2'))
    expect(g.byPerson.get('a2')).toBe(2)
  })

  it('a couple is always level', () => {
    const g = assignGenerations(['h', 'w'], [
      union({ unionId: 'u', partnerAId: 'h', partnerBId: 'w' }),
    ])
    expect(g.byPerson.get('h')).toBe(g.byPerson.get('w'))
  })

  // Longest path, not shortest. `kid` is a child of `mum` AND of `gran`'s other
  // union; shortest path would put them beside their own mother.
  it('takes the longest path when a person is reachable two ways', () => {
    const g = assignGenerations(['gran', 'mum', 'kid'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum', 'kid'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['kid'] }),
    ])
    expect(g.byPerson.get('mum')).toBe(1)
    expect(g.byPerson.get('kid')).toBe(2)
  })

  // An uncle marrying his niece. Contraction puts them in one component, so
  // they draw level and she is pulled up to him — the documented compromise.
  it('pulls a partner up to their spouse, leaving that spouse’s siblings put', () => {
    const g = assignGenerations(['gp', 'uncle', 'dad', 'niece'], [
      union({ unionId: 'u1', partnerAId: 'gp', childIds: ['uncle', 'dad'] }),
      union({ unionId: 'u2', partnerAId: 'dad', childIds: ['niece'] }),
      union({ unionId: 'u3', partnerAId: 'uncle', partnerBId: 'niece' }),
    ])
    expect(g.byPerson.get('uncle')).toBe(g.byPerson.get('niece'))
    expect(g.byPerson.get('dad')).toBe(1)
  })

  it('two disconnected families both start at 0 and get different components', () => {
    const g = assignGenerations(['a', 'a2', 'b', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u2', partnerAId: 'b', childIds: ['b2'] }),
    ])
    expect(g.byPerson.get('a')).toBe(0)
    expect(g.byPerson.get('b')).toBe(0)
    expect(g.componentOf.get('a')).not.toBe(g.componentOf.get('b'))
  })

  it('a person with no relationships is their own component at generation 0', () => {
    const g = assignGenerations(['lonely'], [])
    expect(g.byPerson.get('lonely')).toBe(0)
    expect(g.componentOf.get('lonely')).toBeDefined()
  })

  // Unreachable through the app — every write path runs a cycle guard — but a
  // chart that 500s on bad data is worse than one that draws it oddly.
  it('does not throw on a cycle, and reports it', () => {
    const g = assignGenerations(['x', 'y'], [
      union({ unionId: 'u1', partnerAId: 'x', childIds: ['y'] }),
      union({ unionId: 'u2', partnerAId: 'y', childIds: ['x'] }),
    ])
    expect(g.cyclicComponents).toBeGreaterThan(0)
    expect(g.byPerson.get('x')).toBeDefined()
    expect(g.byPerson.get('y')).toBeDefined()
  })

  it('is deterministic — same input, same output', () => {
    const build = () => assignGenerations(['a', 'b', 'c'], [
      union({ unionId: 'u1', partnerAId: 'a', partnerBId: 'b', childIds: ['c'] }),
    ])
    expect([...build().byPerson]).toEqual([...build().byPerson])
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/tree-generations.test.ts`
Expected: FAIL — cannot resolve `@/lib/domain/tree-generations`.

- [ ] **Step 3: Implement**

```ts
import type { TreeUnion } from '@/lib/db/queries/profile'

/*
 * Which generation each person belongs to, computed rather than assumed.
 *
 * Two stages, and the order is the whole point:
 *
 *   1. Contract partners. A couple is one generation by definition, so every
 *      union's two partners are merged into one component.
 *   2. Layer the component DAG by longest path.
 *
 * Doing it this way instead of relaxing to a fixed point is what makes the
 * result provable rather than probable: once partners are contracted, the
 * remaining graph is a plain DAG over components, and a DAG has a topological
 * order, so one pass is enough. The iterative version works too, but you have
 * to argue it converges.
 *
 * Longest path, not shortest: someone with a grandparent on one side and a
 * parent on the other must sit below both, and shortest path would draw them
 * beside their own parent.
 */

export type Generations = {
  byPerson: Map<string, number>
  componentOf: Map<string, string>
  cyclicComponents: number
}

function partnersOf(u: TreeUnion): string[] {
  return [u.partnerAId, u.partnerBId].filter((id): id is string => id !== null)
}

export function assignGenerations(
  personIds: string[], unions: TreeUnion[],
): Generations {
  // ---- 1. Union-find over partners.
  const parent = new Map<string, string>()
  for (const id of personIds) parent.set(id, id)

  const find = (id: string): string => {
    let root = id
    while (parent.get(root) !== root) root = parent.get(root) as string
    // Path compression, so repeated finds on a deep chain stay cheap.
    let walk = id
    while (parent.get(walk) !== root) {
      const next = parent.get(walk) as string
      parent.set(walk, root)
      walk = next
    }
    return root
  }
  const merge = (a: string, b: string) => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  for (const u of unions) {
    const ps = partnersOf(u).filter((id) => parent.has(id))
    for (let i = 1; i < ps.length; i++) merge(ps[0], ps[i])
  }

  // ---- 2. Build the component DAG: parents' component -> child's component.
  const edges = new Map<string, Set<string>>()
  const indegree = new Map<string, number>()
  const comps = new Set<string>()
  for (const id of personIds) {
    const c = find(id)
    comps.add(c)
    if (!edges.has(c)) edges.set(c, new Set())
    if (!indegree.has(c)) indegree.set(c, 0)
  }

  for (const u of unions) {
    const ps = partnersOf(u).filter((id) => parent.has(id))
    if (ps.length === 0) continue
    const from = find(ps[0])
    for (const childId of u.childIds) {
      if (!parent.has(childId)) continue
      const to = find(childId)
      // A self-edge means a partner is also a child of their own union — data
      // corruption, and skipping it keeps the DAG a DAG.
      if (to === from) continue
      const set = edges.get(from) as Set<string>
      if (!set.has(to)) {
        set.add(to)
        indegree.set(to, (indegree.get(to) ?? 0) + 1)
      }
    }
  }

  // ---- 3. Longest-path layering, Kahn's algorithm.
  // Sorted seeding and sorted queue insertion keep the output identical run to
  // run, which the chart depends on: an unstable order would redraw the family
  // differently on every visit.
  const layer = new Map<string, number>()
  const queue: string[] = [...comps].filter((c) => (indegree.get(c) ?? 0) === 0).sort()
  for (const c of queue) layer.set(c, 0)

  const remaining = new Map(indegree)
  let head = 0
  while (head < queue.length) {
    const c = queue[head++]
    for (const next of [...(edges.get(c) ?? [])].sort()) {
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(c) as number) + 1))
      const left = (remaining.get(next) as number) - 1
      remaining.set(next, left)
      if (left === 0) queue.push(next)
    }
  }

  // Anything never dequeued sits in a cycle. Park it below everything that did
  // resolve, so the page still draws instead of throwing.
  const unresolved = [...comps].filter((c) => !queue.includes(c)).sort()
  const deepest = layer.size > 0 ? Math.max(...layer.values()) : 0
  for (const c of unresolved) layer.set(c, deepest + 1)

  const byPerson = new Map<string, number>()
  const componentOf = new Map<string, string>()
  for (const id of personIds) {
    const c = find(id)
    componentOf.set(id, c)
    byPerson.set(id, layer.get(c) ?? 0)
  }

  return { byPerson, componentOf, cyclicComponents: unresolved.length }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/tree-generations.test.ts` → PASS (9 tests).

If the cycle test hangs, `queue.includes` is being called inside the loop — it
must only run after the loop finishes.

- [ ] **Step 5: Commit**

```bash
git add src/lib/domain/tree-generations.ts tests/tree-generations.test.ts
git commit -m "feat: compute which generation each person belongs to"
```

---

### Task 2: Widen `Band` and export the shared constants

**Files:**
- Modify: `src/lib/domain/tree-layout.ts`
- Test: `tests/tree-layout.test.ts` (must keep passing unchanged)

**Interfaces:**
- Produces: `Band` becomes `number`; `LaidOutPerson.band` and
  `LaidOutUnion.band` are `number`. `TreeLayout` gains an optional
  `cyclicComponents?: number`.

- [ ] **Step 1: Widen the type**

In `src/lib/domain/tree-layout.ts` replace the `Band` definition:

```ts
/** A generation row. The focus view only ever emits 0–3; the whole-tree view
 * emits as many as the family has, which is why this is not a union of four
 * literals. */
export type Band = number
```

Then add to `TreeLayout`:

```ts
  /** Non-zero only when the data holds a cycle — see assignGenerations. The
   *  focus view never sets it. */
  cyclicComponents?: number
```

The internal `bandY` and the `(b + 1) as Band` casts still compile; the casts
become redundant but are harmless. Remove them for clarity:
`bandY((b + 1) as Band)` → `bandY(b + 1)`.

- [ ] **Step 2: Verify nothing regressed**

Run: `npx vitest run tests/tree-layout.test.ts tests/tree-view.test.ts` → PASS.
Run: `npx tsc --noEmit` → clean.

The focus layout is unchanged in behaviour; this only loosens a type.

- [ ] **Step 3: Commit**

```bash
git add src/lib/domain/tree-layout.ts
git commit -m "refactor: a generation band is any number, not one of four"
```

---

### Task 3: `getFamilyGraph`

**Files:**
- Modify: `src/lib/db/queries/profile.ts`
- Test: `tests/family-graph.test.ts`

**Interfaces:**
- Consumes: existing `buildTreeUnions`, `isEmptyUnion`, `loadUnionEvents`, `loadPeopleWithDeath`, `loadChildLinksByUnionIds`.
- Produces:

```ts
export type FamilyGraph = {
  people: Record<string, PersonCard>
  unions: TreeUnion[]
}
export async function getFamilyGraph(tx: TenantTx): Promise<FamilyGraph>
export async function buildCards(tx: TenantTx, peopleRows: Person[]): Promise<PersonCard[]>  // now exported
```

- [ ] **Step 1: Write the failing tests**

Create `tests/family-graph.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, unionRepo } from '@/lib/db/repos'
import { getFamilyGraph } from '@/lib/db/queries/profile'

let refs: SullivanRefs
beforeAll(async () => { refs = await seedSullivanFixture() })

describe('getFamilyGraph', () => {
  it('returns every live person in the tenant', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    for (const id of Object.values(refs.people)) {
      expect(g.people[id], `missing ${id}`).toBeDefined()
    }
  })

  it('returns every live union, with children attached', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    const byId = new Map(g.unions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.patrickNora)).toBeDefined()
    expect(new Set(byId.get(refs.unions.patrickNora)!.childIds)).toEqual(
      new Set([refs.people.james, refs.people.robert, refs.people.ellen]),
    )
  })

  // The whole point of "everyone": a person entered but not yet connected must
  // not silently vanish from the view that claims to show the whole family.
  it('includes a person with no relationships at all', async () => {
    const lonely = await withTenant(refs.tenantId, async (tx) =>
      (await personRepo.create(tx, { tenantId: refs.tenantId, sexAtBirth: 'U' })).id)
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    expect(g.people[lonely]).toBeDefined()
    expect(g.unions.some((u) =>
      u.partnerAId === lonely || u.partnerBId === lonely || u.childIds.includes(lonely),
    )).toBe(false)
  })

  it('drops a union carrying no information', async () => {
    const emptyId = await withTenant(refs.tenantId, async (tx) => (await unionRepo.create(tx, {
      tenantId: refs.tenantId, partnerAId: refs.people.kate, partnerBId: null, type: 'UNKNOWN',
    })).id)
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    expect(g.unions.map((u) => u.unionId)).not.toContain(emptyId)
  })

  it('every id referenced by a union resolves in people', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    for (const u of g.unions) {
      for (const id of [u.partnerAId, u.partnerBId, ...u.childIds]) {
        if (id !== null) expect(g.people[id], `unresolved ${id}`).toBeDefined()
      }
    }
  })

  it('carries union status', async () => {
    const g = await withTenant(refs.tenantId, (tx) => getFamilyGraph(tx))
    const byId = new Map(g.unions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.ellenDaniel)!.status).toBe('WIDOWED')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/family-graph.test.ts`
Expected: FAIL — `getFamilyGraph` is not exported.

- [ ] **Step 3: Implement**

In `src/lib/db/queries/profile.ts`, change `async function buildCards` to
`export async function buildCards` and add its doc comment:

```ts
/** Rows -> display cards, batching names and events for the whole set.
 *
 * Exported because three callers now need it: listPeople, loadCardMap, and
 * getFamilyGraph. src/lib/db/queries/union.ts reimplemented it while it was
 * private (see docs/FOLLOWUPS-union-editing.md, which calls that the
 * highest-value cleanup on its list) — adding a field to PersonCard meant
 * remembering two places. */
```

Then add, next to `getFocusBundle`:

```ts
/** Every person and every union in the tenant, for the whole-tree view.
 *
 * Deliberately unfiltered on people: someone entered but not yet connected to
 * anyone still appears, and the layout draws them as a single-card island. A
 * view that claims to show the whole family must not quietly drop the people
 * you have not linked up yet.
 *
 * Unions ARE filtered, by the same isEmptyUnion rule the focus view uses — a
 * union with no children and fewer than two visible partners records nothing. */
export type FamilyGraph = {
  people: Record<string, PersonCard>
  unions: TreeUnion[]
}

export async function getFamilyGraph(tx: TenantTx): Promise<FamilyGraph> {
  // Sequential, not Promise.all: a transaction is bound to a single pg
  // connection, so concurrent queries on the same tx would interleave.
  const peopleRows = await tx.select().from(person).where(isNull(person.deletedAt))
  const cards = await buildCards(tx, peopleRows)
  const cardMap = new Map(cards.map((c) => [c.id, c]))

  const unionRows = await tx.select().from(familyUnion)
    .where(isNull(familyUnion.deletedAt))
    .orderBy(familyUnion.createdAt, familyUnion.id)

  const unionIds = unionRows.map((u) => u.id)
  const childLinks = await loadChildLinksByUnionIds(tx, unionIds)
  const { marriageByUnion, divorcedUnionIds } = await loadUnionEvents(tx, unionIds)
  const deaths = await loadPeopleWithDeath(tx, peopleRows.map((p) => p.id))

  const placeIds = dedupe([...marriageByUnion.values()].map((e) => e.placeId))
  const placeRows = placeIds.length
    ? await tx.select().from(place).where(inArray(place.id, placeIds))
    : []
  const places: Record<string, Place> = Object.fromEntries(placeRows.map((p) => [p.id, p]))

  // personId '' is never a real id, so partnerIdOf inside buildTreeUnions falls
  // through to the A slot for every union — which is exactly right here, where
  // no union has a "focus person" to be relative to. WIDOWED therefore means
  // "partner A has died"; it only ever picks a line style.
  const unions = buildTreeUnions(
    unionRows, childLinks, cardMap, marriageByUnion, places, deaths, divorcedUnionIds, '',
  )

  return { people: Object.fromEntries(cardMap), unions }
}
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/family-graph.test.ts tests/profile-queries.test.ts` → PASS.
Run: `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/queries/profile.ts tests/family-graph.test.ts
git commit -m "feat: load the whole tenant as one family graph"
```

---

### Task 4: `layoutWholeTree`

**Files:**
- Create: `src/lib/domain/whole-tree-layout.ts`
- Test: `tests/whole-tree-layout.test.ts`

**Interfaces:**
- Consumes: `assignGenerations` (Task 1); `CARD_W`, `CARD_H`, `H_GAP`, `BAR_GAP`, `BAND_GAP`, `TreeLayout`, `LaidOutPerson`, `LaidOutUnion` from `tree-layout.ts`; `FamilyGraph` (Task 3).
- Produces: `export function layoutWholeTree(graph: FamilyGraph, focusId: string | null): TreeLayout`

- [ ] **Step 1: Write the failing tests**

Create `tests/whole-tree-layout.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { CARD_W, CARD_H } from '@/lib/domain/tree-layout'
import type { FamilyGraph } from '@/lib/db/queries/profile'
import type { TreeUnion } from '@/lib/db/queries/profile'

const card = (id: string) => ({ id, displayName: id, lifespan: '', sexAtBirth: 'U' as const })
const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})
const graphOf = (ids: string[], unions: TreeUnion[]): FamilyGraph => ({
  people: Object.fromEntries(ids.map((id) => [id, card(id)])),
  unions,
})
const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H

describe('layoutWholeTree', () => {
  it('places every person exactly once', () => {
    const l = layoutWholeTree(graphOf(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ]), null)
    const ids = l.people.map((p) => p.personId)
    expect(ids.sort()).toEqual(['gran', 'me', 'mum'])
  })

  it('generations become rows, top to bottom', () => {
    const l = layoutWholeTree(graphOf(['gran', 'mum', 'me'], [
      union({ unionId: 'u1', partnerAId: 'gran', childIds: ['mum'] }),
      union({ unionId: 'u2', partnerAId: 'mum', childIds: ['me'] }),
    ]), null)
    const y = (id: string) => l.people.find((p) => p.personId === id)!.y
    expect(y('gran')).toBeLessThan(y('mum'))
    expect(y('mum')).toBeLessThan(y('me'))
  })

  it('no two cards overlap, across a branching family', () => {
    const l = layoutWholeTree(graphOf(
      ['gp1', 'gp2', 'a', 'b', 'aw', 'bw', 'a1', 'a2', 'b1'],
      [
        union({ unionId: 'g', partnerAId: 'gp1', partnerBId: 'gp2', childIds: ['a', 'b'] }),
        union({ unionId: 'ua', partnerAId: 'a', partnerBId: 'aw', childIds: ['a1', 'a2'] }),
        union({ unionId: 'ub', partnerAId: 'b', partnerBId: 'bw', childIds: ['b1'] }),
      ]), null)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  it('aunts, uncles and cousins are all present in one layout', () => {
    const l = layoutWholeTree(graphOf(
      ['gp', 'mum', 'aunt', 'me', 'cousin'],
      [
        union({ unionId: 'g', partnerAId: 'gp', childIds: ['mum', 'aunt'] }),
        union({ unionId: 'm', partnerAId: 'mum', childIds: ['me'] }),
        union({ unionId: 'a', partnerAId: 'aunt', childIds: ['cousin'] }),
      ]), 'me')
    const ids = l.people.map((p) => p.personId)
    expect(ids).toContain('aunt')
    expect(ids).toContain('cousin')
    const y = (id: string) => l.people.find((p) => p.personId === id)!.y
    expect(y('me')).toBe(y('cousin'))
    expect(y('mum')).toBe(y('aunt'))
  })

  it('disconnected families do not overlap each other', () => {
    const l = layoutWholeTree(graphOf(['a', 'a2', 'b', 'b2'], [
      union({ unionId: 'u1', partnerAId: 'a', childIds: ['a2'] }),
      union({ unionId: 'u2', partnerAId: 'b', childIds: ['b2'] }),
    ]), null)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j])).toBe(false)
      }
    }
  })

  it('someone with no relationships is still drawn', () => {
    const l = layoutWholeTree(graphOf(['lonely'], []), null)
    expect(l.people).toHaveLength(1)
    expect(l.people[0].personId).toBe('lonely')
  })

  it('marks the focus person and anchors on them', () => {
    const l = layoutWholeTree(graphOf(['a', 'b'], [
      union({ unionId: 'u', partnerAId: 'a', partnerBId: 'b' }),
    ]), 'b')
    const b = l.people.find((p) => p.personId === 'b')!
    expect(b.isFocus).toBe(true)
    expect(l.anchor.x).toBe(b.x + CARD_W / 2)
  })

  it('every stub lands within its sibling bar', () => {
    const l = layoutWholeTree(graphOf(['p', 'q', 'a', 'b', 'c'], [
      union({ unionId: 'u', partnerAId: 'p', partnerBId: 'q', childIds: ['a', 'b', 'c'] }),
    ]), null)
    const u = l.unions[0]
    expect(u.siblingBar).not.toBeNull()
    for (const s of u.childStubs) {
      expect(s.x).toBeGreaterThanOrEqual(u.siblingBar!.x1)
      expect(s.x).toBeLessThanOrEqual(u.siblingBar!.x2)
    }
  })

  it('is deterministic — the same graph lays out identically twice', () => {
    const g = graphOf(['gp', 'a', 'b', 'a1'], [
      union({ unionId: 'g', partnerAId: 'gp', childIds: ['a', 'b'] }),
      union({ unionId: 'ua', partnerAId: 'a', childIds: ['a1'] }),
    ])
    const one = layoutWholeTree(g, null)
    const two = layoutWholeTree(g, null)
    expect(one.people).toEqual(two.people)
    expect(one.unions).toEqual(two.unions)
  })

  it('normalises the origin to zero', () => {
    const l = layoutWholeTree(graphOf(['a', 'b'], [
      union({ unionId: 'u', partnerAId: 'a', childIds: ['b'] }),
    ]), null)
    expect(Math.min(...l.people.map((p) => p.x))).toBe(0)
    expect(Math.min(...l.people.map((p) => p.y))).toBe(0)
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/whole-tree-layout.test.ts`
Expected: FAIL — cannot resolve `@/lib/domain/whole-tree-layout`.

- [ ] **Step 3: Implement**

Create `src/lib/domain/whole-tree-layout.ts`:

```ts
import type { FamilyGraph, TreeUnion } from '@/lib/db/queries/profile'
import { assignGenerations } from './tree-generations'
import {
  CARD_W, CARD_H, H_GAP, BAR_GAP, BAND_GAP,
  type LaidOutPerson, type LaidOutUnion, type TreeLayout,
} from './tree-layout'

/*
 * Coordinates for the whole family in one chart.
 *
 * Separate from layoutTree rather than a widening of it. The focus layout is
 * built around four fixed bands with known meanings and a person at the centre;
 * this one has as many generations as the data holds, no privileged person, and
 * disconnected families to place side by side. Sharing the code would mean two
 * sets of assumptions in one function, and the focus view is the app's most
 * used screen — it should not carry that risk.
 *
 * What IS shared is everything visible: the card size, the gaps, and the
 * LaidOutPerson/LaidOutUnion types, so both layouts draw through one renderer
 * and cannot drift apart.
 */

/** Horizontal gap between two unrelated families. Wider than H_GAP so the
 *  break reads as "different family", not "distant cousin". */
const COMPONENT_GAP = CARD_W * 2

export function layoutWholeTree(
  graph: FamilyGraph, focusId: string | null,
): TreeLayout {
  const personIds = Object.keys(graph.people).sort()
  const gens = assignGenerations(personIds, graph.unions)

  const x = new Map<string, number>()
  const unionsByParent = new Map<string, TreeUnion[]>()
  for (const u of graph.unions) {
    for (const p of [u.partnerAId, u.partnerBId]) {
      if (p === null) continue
      const list = unionsByParent.get(p) ?? []
      list.push(u)
      unionsByParent.set(p, list)
    }
  }

  // Components in a stable order, each laid out to the right of the last.
  const byComponent = new Map<string, string[]>()
  for (const id of personIds) {
    const c = gens.componentOf.get(id) as string
    const list = byComponent.get(c) ?? []
    list.push(id)
    byComponent.set(c, list)
  }

  let cursor = 0
  for (const comp of [...byComponent.keys()].sort()) {
    const members = (byComponent.get(comp) as string[]).slice().sort()
    const start = cursor
    let next = cursor
    const placed = new Set<string>()

    // Walk down from the component's topmost people. First visit wins a
    // person's x, which is what keeps one person to one card when a cousin
    // marriage makes them reachable by two routes.
    const topGen = Math.min(...members.map((id) => gens.byPerson.get(id) as number))
    const roots = members.filter((id) => gens.byPerson.get(id) === topGen)

    const place = (id: string) => {
      if (placed.has(id)) return
      placed.add(id)
      x.set(id, next)
      next += CARD_W + H_GAP

      for (const u of unionsByParent.get(id) ?? []) {
        // The partner sits beside them, then their children below.
        for (const p of [u.partnerAId, u.partnerBId]) {
          if (p !== null && p !== id && !placed.has(p)) {
            placed.add(p)
            x.set(p, next)
            next += CARD_W + BAR_GAP
          }
        }
        for (const c of u.childIds) place(c)
      }
    }
    for (const r of roots) place(r)
    // Anyone the walk missed — reachable only as a child of a union whose
    // partners are all outside this component, which the union-find makes
    // impossible, but leaving them unplaced would silently drop a card.
    for (const id of members) place(id)

    cursor = Math.max(next, start + CARD_W) + COMPONENT_GAP
  }

  // Per-generation collision pass, left to right.
  const rows = new Map<number, string[]>()
  for (const id of personIds) {
    const g = gens.byPerson.get(id) as number
    const list = rows.get(g) ?? []
    list.push(id)
    rows.set(g, list)
  }
  for (const list of rows.values()) {
    list.sort((a, b) => (x.get(a) as number) - (x.get(b) as number) || a.localeCompare(b))
    let limit = -Infinity
    for (const id of list) {
      const px = Math.max(x.get(id) as number, limit)
      x.set(id, px)
      limit = px + CARD_W + H_GAP
    }
  }

  const people: LaidOutPerson[] = personIds.map((id) => ({
    personId: id,
    band: gens.byPerson.get(id) as number,
    x: x.get(id) as number,
    y: (gens.byPerson.get(id) as number) * (CARD_H + BAND_GAP),
    isFocus: id === focusId,
  }))

  const minX = people.length ? Math.min(...people.map((p) => p.x)) : 0
  for (const p of people) p.x -= minX
  for (const [id, px] of x) x.set(id, px - minX)

  const unions: LaidOutUnion[] = graph.unions.map((u) => {
    const partnerXs = [u.partnerAId, u.partnerBId]
      .filter((id): id is string => id !== null && x.has(id))
      .map((id) => x.get(id) as number)
    const band = partnerXs.length > 0
      ? (gens.byPerson.get(
          [u.partnerAId, u.partnerBId].find((id) => id !== null && x.has(id)) as string,
        ) as number)
      : 0
    const y = band * (CARD_H + BAND_GAP)

    const bar = partnerXs.length >= 2
      ? { x1: Math.min(...partnerXs) + CARD_W, x2: Math.max(...partnerXs), y: y + CARD_H / 2 }
      : null
    const junction = {
      x: bar ? (bar.x1 + bar.x2) / 2 : (partnerXs[0] ?? 0) + CARD_W / 2,
      y: y + CARD_H / 2,
    }
    const stubs = u.childIds
      .filter((id) => x.has(id))
      .map((id) => ({
        personId: id,
        x: (x.get(id) as number) + CARD_W / 2,
        yTop: ((gens.byPerson.get(id) as number)) * (CARD_H + BAND_GAP),
      }))

    // The bar spans the children AND the junction, so the drop is always
    // vertical even when the couple could not be centred over them. Same rule,
    // and same reason, as the focus layout.
    const needsBar = stubs.length > 1 || (stubs.length === 1 && stubs[0].x !== junction.x)
    const siblingBar = needsBar
      ? {
          x1: Math.min(junction.x, ...stubs.map((s) => s.x)),
          x2: Math.max(junction.x, ...stubs.map((s) => s.x)),
          y: Math.min(...stubs.map((s) => s.yTop)) - BAND_GAP / 2,
        }
      : null

    return { unionId: u.unionId, status: u.status, band, bar, junction, siblingBar, childStubs: stubs }
  })

  const focus = people.find((p) => p.isFocus)
  return {
    people,
    unions,
    width: people.length ? Math.max(...people.map((p) => p.x)) + CARD_W : CARD_W,
    height: people.length ? Math.max(...people.map((p) => p.y)) + CARD_H : CARD_H,
    anchor: focus
      ? { x: focus.x + CARD_W / 2, y: focus.y + CARD_H / 2 }
      : { x: 0, y: 0 },
    cyclicComponents: gens.cyclicComponents,
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/whole-tree-layout.test.ts` → PASS (10 tests).

If the no-overlap test fails, the collision pass is not running for every
generation — check that `rows` is keyed on generation, not component.

- [ ] **Step 5: Commit**

```bash
git add src/lib/domain/whole-tree-layout.ts tests/whole-tree-layout.test.ts
git commit -m "feat: lay out the whole family as one chart"
```

---

### Task 5: `TreeChart` becomes a renderer

**Files:**
- Move: `src/app/(authed)/person/[id]/_components/TreeChart.tsx` → `src/app/(authed)/_components/TreeChart.tsx`
- Move: `src/app/(authed)/person/[id]/_components/TreeChart.module.css` → `src/app/(authed)/_components/TreeChart.module.css`
- Move: `src/app/(authed)/person/[id]/_components/TreeViewport.tsx` and `.module.css` → `src/app/(authed)/_components/`
- Modify: `src/app/(authed)/person/[id]/page.tsx`

**Interfaces:**
- Produces:

```ts
export type TreeChartProps = {
  layout: TreeLayout
  people: Record<string, PersonCard>
  unions: TreeUnion[]
  focusId: string | null
  bandLabel: (band: number) => string | null
}
export function TreeChart(props: TreeChartProps)
export const FOCUS_BAND_LABEL: (band: number) => string | null
```

- [ ] **Step 1: Move the four files**

```bash
git mv "src/app/(authed)/person/[id]/_components/TreeChart.tsx" "src/app/(authed)/_components/TreeChart.tsx"
git mv "src/app/(authed)/person/[id]/_components/TreeChart.module.css" "src/app/(authed)/_components/TreeChart.module.css"
git mv "src/app/(authed)/person/[id]/_components/TreeViewport.tsx" "src/app/(authed)/_components/TreeViewport.tsx"
git mv "src/app/(authed)/person/[id]/_components/TreeViewport.module.css" "src/app/(authed)/_components/TreeViewport.module.css"
```

Fix `TreeChart.tsx`'s import of `unionLine`: `from '../../labels'` becomes
`from '../person/labels'`.

- [ ] **Step 2: Change the props**

In `TreeChart.tsx`, replace the `BAND_HEADING` constant and the signature:

```ts
/** The focus view's four bands have fixed meanings, so they get fixed names.
 *  Exported so the page that uses that layout supplies the matching labels. */
export const FOCUS_BAND_LABEL = (band: number): string | null =>
  ['Grandparents', 'Parents', 'This generation', 'Children'][band] ?? null

export type TreeChartProps = {
  layout: TreeLayout
  people: Record<string, PersonCard>
  unions: TreeUnion[]
  focusId: string | null
  /** Screen-reader label opening each generation row, or null for none. */
  bandLabel: (band: number) => string | null
}

export function TreeChart({
  layout, people, unions, focusId, bandLabel,
}: TreeChartProps) {
```

Delete the `const layout = layoutTree(graph)` line and the `layoutTree` import —
the layout now arrives finished. Then replace every `graph.people` with
`people`, every `graph.focusId` with `focusId`, and build `allUnions` from the
`unions` prop instead of the three banded arrays:

```ts
  const unionById = new Map(unions.map((u) => [u.unionId, u]))
  const parentUnionOf = new Map<string, string>()
  for (const u of unions) {
    for (const id of u.childIds) parentUnionOf.set(id, u.unionId)
  }
```

Replace the band-heading lookup:

```ts
        const heading = i === 0 || ordered[i - 1].band !== p.band
          ? bandLabel(p.band)
          : null
```

`isFocusUnion` was `u.band === 2`. That is focus-view-specific and wrong for the
whole tree. Replace it with a test on the data:

```ts
        // "With X" reads as the focus person's relationship with X, so it only
        // applies to a union they are actually in. On any other couple's bar it
        // would name one of the two people sitting either side of it.
        const isFocusUnion = focusId !== null
          && (source.partnerAId === focusId || source.partnerBId === focusId)
```

- [ ] **Step 3: Update the focus page**

In `src/app/(authed)/person/[id]/page.tsx`:

```tsx
import { layoutTree } from '@/lib/domain/tree-layout'
import { TreeChart, FOCUS_BAND_LABEL } from '../../_components/TreeChart'
import { TreeViewport } from '../../_components/TreeViewport'
```

and:

```tsx
      <TreeViewport>
        <TreeChart
          layout={layoutTree(graph)}
          people={graph.people}
          unions={[...graph.grandparentUnions, ...graph.parentUnions, ...graph.focusUnions]}
          focusId={graph.focusId}
          bandLabel={FOCUS_BAND_LABEL}
        />
      </TreeViewport>
```

- [ ] **Step 4: Verify the focus view did not change**

Run: `npx tsc --noEmit` → clean.
Run: `npm test` → all pass, including `tests/tree-view.test.ts`.
Run: `npm run build` → succeeds.

Then run the existing browser check, which covers the focus page end to end:

```bash
npm run dev &
TOKEN=$(npx tsx scripts/qa-session.ts <a personId> | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
QA_TOKEN=$TOKEN QA_PERSON=<same personId> QA_OUT=/tmp/qa NODE_PATH=$SP/node_modules \
  node scripts/qa-viewport.js
```

Expected: 17/17, unchanged. This refactor touches the app's most-used screen; a
green unit suite is not sufficient evidence on its own.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: TreeChart draws a layout it is given, not one it computes"
```

---

### Task 6: The `/tree` route

**Files:**
- Create: `src/app/(authed)/tree/page.tsx`
- Modify: `src/app/(authed)/layout.tsx:17`

**Interfaces:**
- Consumes: `getFamilyGraph` (Task 3), `layoutWholeTree` (Task 4), `TreeChart` (Task 5).

- [ ] **Step 1: Write the page**

```tsx
import { redirect } from 'next/navigation'
import { requireUser, membershipsFor } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getFamilyGraph } from '@/lib/db/queries/profile'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { TreeChart } from '../_components/TreeChart'
import { TreeViewport } from '../_components/TreeViewport'

/** Generation labels for the whole tree, relative to the viewer.
 *
 * "Generation 6" tells a screen-reader user nothing about their family, so the
 * bands are named by their distance from the viewer's own person. With no
 * linked person there is no relationship to describe, and the labels say so
 * plainly rather than inventing one. */
function bandLabelFor(viewerBand: number | null) {
  return (band: number): string | null => {
    if (viewerBand === null) return `Generation ${band + 1}`
    const d = band - viewerBand
    if (d === 0) return 'Your generation'
    if (d === -1) return "Your parents' generation"
    if (d === -2) return "Your grandparents' generation"
    if (d === -3) return "Your great-grandparents' generation"
    if (d === 1) return "Your children's generation"
    if (d === 2) return "Your grandchildren's generation"
    return d < 0 ? `${-d} generations above you` : `${d} generations below you`
  }
}

export default async function WholeTreePage() {
  const user = await requireUser()
  const memberships = await membershipsFor(user.id)
  const first = memberships[0]
  if (!first) redirect('/app')

  const graph = await withTenant(first.tenantId, (tx) => getFamilyGraph(tx))
  const people = Object.values(graph.people)

  if (people.length === 0) {
    return (
      <div>
        <PageHeader title={first.tenantName} />
        <EmptyState
          title="Start your family tree"
          body="Add the first person to begin. Add yourself, or start with someone else — you can connect everyone else in as you go."
        />
      </div>
    )
  }

  const viewerId = first.linkedPersonId && graph.people[first.linkedPersonId]
    ? first.linkedPersonId
    : null
  const layout = layoutWholeTree(graph, viewerId)
  const viewerBand = viewerId
    ? layout.people.find((p) => p.personId === viewerId)?.band ?? null
    : null

  return (
    <div>
      <PageHeader title={first.tenantName} />
      <TreeViewport>
        <TreeChart
          layout={layout}
          people={graph.people}
          unions={graph.unions}
          focusId={viewerId}
          bandLabel={bandLabelFor(viewerBand)}
        />
      </TreeViewport>
    </div>
  )
}
```

- [ ] **Step 2: Point the nav at it**

`src/app/(authed)/layout.tsx:17` — `<Link href="/app">Tree</Link>` becomes
`<Link href="/tree">Tree</Link>`.

`/app` keeps its existing job: resolve the viewer to a person and redirect.
Every post-add redirect relies on it, so it must not change.

- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build` — all clean.

Then in a browser, signed in: `/tree` draws every person in the tenant,
including aunts, uncles and cousins; the viewer's own card is emphasised;
clicking a person opens their focused page; pan, zoom and Fit work.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat: /tree draws the whole family in one chart"
```

---

### Task 7: Measure the ceiling

**Files:**
- Create: `src/lib/fixtures/big-tree.ts`
- Test: `tests/whole-tree-scale.test.ts`
- Create: `docs/GATE-whole-tree-view.md`

**Interfaces:**
- Produces: `export function buildBigFamilyGraph(people: number): FamilyGraph` — in-memory, no database.

- [ ] **Step 1: Write the generator**

```ts
import type { FamilyGraph, TreeUnion } from '@/lib/db/queries/profile'

/** A synthetic family of roughly `target` people: a branching tree where each
 * couple has three children, every adult pairs off, and one late union crosses
 * two branches so the graph is a DAG rather than a tree — the shape that makes
 * layout hard. In memory only; the database is not involved. */
export function buildBigFamilyGraph(target: number): FamilyGraph {
  const people: Record<string, { id: string; displayName: string; lifespan: string; sexAtBirth: 'U' }> = {}
  const unions: TreeUnion[] = []
  let n = 0
  const add = () => {
    const id = `p${n}`
    people[id] = { id, displayName: `Person ${n}`, lifespan: '', sexAtBirth: 'U' }
    n++
    return id
  }

  let frontier = [add()]
  while (n < target) {
    const nextFrontier: string[] = []
    for (const parent of frontier) {
      if (n >= target) break
      const partner = add()
      const kids = [add(), add(), add()].filter(Boolean)
      unions.push({
        unionId: `u${unions.length}`, partnerAId: parent, partnerBId: partner,
        marriage: null, type: 'MARRIAGE', status: 'CURRENT', childIds: kids,
      })
      nextFrontier.push(...kids)
    }
    if (nextFrontier.length === 0) break
    frontier = nextFrontier
  }

  // A cousin marriage, so the graph is a genuine DAG.
  if (frontier.length >= 2) {
    unions.push({
      unionId: `u${unions.length}`, partnerAId: frontier[0], partnerBId: frontier[1],
      marriage: null, type: 'MARRIAGE', status: 'CURRENT', childIds: [],
    })
  }
  return { people, unions }
}
```

- [ ] **Step 2: Write the measurement test**

```ts
import { describe, it, expect } from 'vitest'
import { buildBigFamilyGraph } from '@/lib/fixtures/big-tree'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { CARD_W, CARD_H } from '@/lib/domain/tree-layout'

describe('whole-tree layout at scale', () => {
  for (const size of [100, 500, 1000]) {
    it(`lays out ~${size} people, and reports its cost`, () => {
      const g = buildBigFamilyGraph(size)
      const t0 = performance.now()
      const l = layoutWholeTree(g, null)
      const ms = performance.now() - t0
      console.log(
        `${Object.keys(g.people).length} people: ${ms.toFixed(1)}ms, `
        + `${Math.round(l.width)}x${Math.round(l.height)} units, `
        + `fit-to-1280 scale ${(1280 / l.width).toFixed(3)}`)
      expect(l.people).toHaveLength(Object.keys(g.people).length)
    })
  }

  // A budget, not a benchmark: this exists so a change that makes the layout
  // quadratic fails rather than merely feeling slow.
  it('stays under 2 seconds for 1000 people', () => {
    const g = buildBigFamilyGraph(1000)
    const t0 = performance.now()
    layoutWholeTree(g, null)
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('still places every card without overlap at 500 people', () => {
    const l = layoutWholeTree(buildBigFamilyGraph(500), null)
    const byRow = new Map<number, typeof l.people>()
    for (const p of l.people) {
      const list = byRow.get(p.y) ?? []
      list.push(p)
      byRow.set(p.y, list)
    }
    for (const row of byRow.values()) {
      const xs = row.map((p) => p.x).sort((a, b) => a - b)
      for (let i = 1; i < xs.length; i++) {
        expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(CARD_W)
      }
    }
    expect(CARD_H).toBeGreaterThan(0)
  })
})
```

- [ ] **Step 3: Run it and record the numbers**

Run: `npx vitest run tests/whole-tree-scale.test.ts --silent=false --reporter=verbose`

Copy the printed lines into `docs/GATE-whole-tree-view.md`, following the format
of `docs/GATE-connected-tree-view.md`. Record **two separate ceilings**:

- **Fast enough** — the largest size laying out comfortably inside the budget.
- **Readable** — the size at which fit-to-screen scale drops below `MIN_SCALE`
  (0.4), past which the overview is shapes rather than names. Compute from the
  printed `fit-to-1280 scale`.

Also record what is NOT covered: DOM node count at 1000 people on a real device,
and behaviour on a 390px viewport at that size — neither is measured by this
test, and both need a browser.

- [ ] **Step 4: Commit**

```bash
git add src/lib/fixtures/big-tree.ts tests/whole-tree-scale.test.ts docs/GATE-whole-tree-view.md
git commit -m "test: measure where the whole-tree layout stops being fast, and readable"
```

---

## Self-Review

**Spec coverage:**

| Spec section | Task |
|---|---|
| §1 two views, one renderer; `TreeChartProps` | 5 |
| §1 `Band` widens to `number` | 2 |
| §2 `getFamilyGraph`, everyone included, empty unions dropped | 3 |
| §2 export `buildCards` | 3 |
| §3 generations: contraction + longest path | 1 |
| §3 uncle/niece compromise | 1 (test) |
| §3 cycle tolerance | 1 |
| §4 horizontal placement, components apart | 4 |
| §5 accessibility, viewer-relative band labels | 6 |
| §6 route, nav, empty state | 6 |
| §7 scale measured, two ceilings recorded | 7 |
| §8 testing | 1, 3, 4, 7 |

No gaps.

**Placeholder scan:** none — every code step carries real code.

**Type consistency:** `Generations` / `assignGenerations` / `FamilyGraph` /
`layoutWholeTree` / `TreeChartProps` / `FOCUS_BAND_LABEL` /
`buildBigFamilyGraph` are spelled identically across tasks. `TreeLayout`,
`LaidOutPerson` and `LaidOutUnion` are imported from `tree-layout.ts` in Task 4
and used unchanged in Task 5. `cyclicComponents` is added to `TreeLayout` in
Task 2 and set in Task 4.

**One risk worth naming:** Task 5 moves and rewires the app's most-used screen
without changing its behaviour. Its verification step deliberately includes the
browser check as well as the unit suite, because the focus page's tests cover
the query and layout but not the rendered result.
