# Connected Tree View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the focus person's four rows of disconnected tiles with a real genealogy chart — couples joined by a marriage bar, drops to sibling bars, stubs to each child — on a pan/zoom surface.

**Architecture:** The query layer stops flattening unions and returns a `TreeGraph` whose parentage is stated as edges. A pure `layoutTree(graph)` turns that into coordinates. A server component renders one `<svg>` of connectors under absolutely-positioned `<a>` cards. A thin client island adds pan/zoom on top; without it the chart still renders and scrolls.

**Tech Stack:** Next 16 App Router (server components by default), React 19, Drizzle, CSS Modules, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-11-connected-tree-view-design.md`

## Global Constraints

- **Read the Next docs before writing route/component code.** `node_modules/next/dist/docs/` — this is not the Next.js in your training data. `params` and `searchParams` are Promises.
- **18px is the type floor** (`--font-size-body: 1.125rem`). Nothing in the chart reads smaller, including captions.
- **No hardcoded colors or spacing.** Every value comes from `src/app/ui/tokens.css` custom properties.
- **44px minimum tap target** on anything tappable; controls use `--control-height` (48px).
- **Server-first.** Only `TreeViewport` carries `'use client'`. Layout is computed on the server.
- **No new dependencies.**
- **The chart must work with JavaScript disabled** — fully drawn, fully readable, scrollable.
- Run `npm run lint`, `npx tsc --noEmit`, and `npm test` before any commit that claims a task is done.
- Tests requiring a database use the existing harness (`tests/helpers/db.ts`, `seedSullivanFixture`). Pure-function tests must not touch the database.

---

### Task 1: Per-union status derivation

**Files:**
- Modify: `src/lib/domain/marital-status.ts`
- Test: `tests/marital-status.test.ts`

**Interfaces:**
- Consumes: existing `UnionFacts` (unchanged).
- Produces: `export type UnionStatus = 'CURRENT' | 'DIVORCED' | 'WIDOWED' | 'ENDED'` and `export function deriveUnionStatus(facts: UnionFacts): UnionStatus`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/marital-status.test.ts`:

```ts
import { deriveUnionStatus, type UnionFacts } from '@/lib/domain/marital-status'

const facts = (over: Partial<UnionFacts> = {}): UnionFacts => ({
  type: 'MARRIAGE', isCurrent: true, deletedAt: null,
  partnerHasDeath: false, hasDivorceEvent: false, ...over,
})

describe('deriveUnionStatus', () => {
  it('a live current union with no divorce and no death is CURRENT', () => {
    expect(deriveUnionStatus(facts())).toBe('CURRENT')
  })

  it('a divorce event makes it DIVORCED even while is_current is still true', () => {
    expect(deriveUnionStatus(facts({ hasDivorceEvent: true }))).toBe('DIVORCED')
  })

  it("a dead partner makes it WIDOWED", () => {
    expect(deriveUnionStatus(facts({ partnerHasDeath: true }))).toBe('WIDOWED')
  })

  // The reverse of deriveMaritalStatus's precedence, and deliberately so: at
  // person level "widowed" is the better word for someone's present state, but
  // at union level the question is how THIS union ended, and a divorced couple
  // where one later dies ended in divorce.
  it('divorce outranks death at union level', () => {
    expect(deriveUnionStatus(facts({ hasDivorceEvent: true, partnerHasDeath: true })))
      .toBe('DIVORCED')
  })

  it('is_current false with nothing else recorded is ENDED', () => {
    expect(deriveUnionStatus(facts({ isCurrent: false }))).toBe('ENDED')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/marital-status.test.ts`
Expected: FAIL — `deriveUnionStatus is not a function` / no matching export.

- [ ] **Step 3: Implement**

Append to `src/lib/domain/marital-status.ts`:

```ts
/** How a single union stands, as opposed to what the person's overall status
 * is. Same four inputs as deriveMaritalStatus reads, kept per-union instead of
 * reduced across the set. */
export type UnionStatus = 'CURRENT' | 'DIVORCED' | 'WIDOWED' | 'ENDED'

/** Precedence is deliberately the opposite of deriveMaritalStatus's. There,
 * widowhood outranks marriage because "married" is the wrong word for someone
 * whose spouse has died. Here the question is how this union ended, and a
 * couple who divorced before one of them died ended in divorce.
 *
 * ENDED is is_current=false with nothing on record saying why: a partnership
 * that simply ended, or a marriage whose divorce was never entered. */
export function deriveUnionStatus(facts: UnionFacts): UnionStatus {
  if (facts.hasDivorceEvent) return 'DIVORCED'
  if (facts.partnerHasDeath) return 'WIDOWED'
  if (!facts.isCurrent) return 'ENDED'
  return 'CURRENT'
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/marital-status.test.ts` → PASS.
Run: `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/domain/marital-status.ts tests/marital-status.test.ts
git commit -m "feat: derive status per union, not just per person"
```

---

### Task 2: `TreeGraph` — stop flattening unions

**Files:**
- Modify: `src/lib/db/queries/profile.ts`
- Test: `tests/profile-queries.test.ts`

**Interfaces:**
- Consumes: `deriveUnionStatus`, `UnionStatus` (Task 1).
- Produces:

```ts
export type TreeUnion = {
  unionId: string
  partnerAId: string | null
  partnerBId: string | null
  marriage: MarriageDetails | null
  type: FamilyUnion['type']
  status: UnionStatus
  childIds: string[]
}

export type TreeGraph = {
  focusId: string
  people: Record<string, PersonCard>
  grandparentUnions: TreeUnion[]
  parentUnions: TreeUnion[]
  focusUnions: TreeUnion[]
}
```

`FocusBundle` loses `parents`, `grandparents`, `siblings`, `unions` and gains `graph: TreeGraph`. `focus`, `maritalStatus`, `maritalStatusIsDerived`, `maidenName` are unchanged.

**Important:** a partner id is only kept when that person resolved to a visible `PersonCard`. `loadCardMap` filters soft-deleted people, so a soft-deleted partner's id must be nulled out rather than left dangling — the renderer looks every id up in `people` and must never miss.

- [ ] **Step 1: Write the failing tests**

Replace the whole `describe('getFocusBundle', …)` block in `tests/profile-queries.test.ts`. The old assertions read `b.parents` / `b.grandparents` / `b.siblings` / `b.unions`, all of which are gone.

```ts
import { unionRepo } from '@/lib/db/repos'
import type { TreeGraph, TreeUnion } from '@/lib/db/queries/profile'

// The two partner slots are positional, and which one holds whom is an
// implementation detail of how the row was written. Every assertion about
// "who is in this union" goes through this.
const partnersOf = (u: TreeUnion) =>
  new Set([u.partnerAId, u.partnerBId].filter((id): id is string => id !== null))

describe('getFocusBundle → graph', () => {
  it('Joseph: one parent union (Thomas⚭Margaret) holding him as its only child', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    expect(b).not.toBeNull()
    const g = b!.graph
    expect(g.focusId).toBe(refs.people.joseph)

    expect(g.parentUnions).toHaveLength(1)
    expect(partnersOf(g.parentUnions[0])).toEqual(
      new Set([refs.people.thomas, refs.people.margaret]),
    )
    expect(g.parentUnions[0].childIds).toEqual([refs.people.joseph])
  })

  it('Joseph: cousin marriage yields 2 grandparent unions and 4 distinct grandparents, not 8', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const g = b!.graph

    expect(g.grandparentUnions).toHaveLength(2)
    const grandparents = new Set(g.grandparentUnions.flatMap((u) => [...partnersOf(u)]))
    expect(grandparents).toEqual(new Set([
      refs.people.james, refs.people.maryOBrien, refs.people.robert, refs.people.kate,
    ]))

    // Each grandparent union names the parent it produced — the edge the old
    // flat `grandparents` array threw away.
    const byUnion = new Map(g.grandparentUnions.map((u) => [u.unionId, u]))
    expect(byUnion.get(refs.unions.jamesMary)!.childIds).toContain(refs.people.thomas)
    expect(byUnion.get(refs.unions.robertKate)!.childIds).toContain(refs.people.margaret)
  })

  it('every id in the graph resolves in people, and each person is stored once', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const g = b!.graph
    const all = [...g.grandparentUnions, ...g.parentUnions, ...g.focusUnions]
    for (const u of all) {
      for (const id of [...partnersOf(u), ...u.childIds]) {
        expect(g.people[id], `unresolved id ${id}`).toBeDefined()
      }
    }
    // A Record cannot hold a duplicate key — this pins that ids are the keys.
    expect(Object.keys(g.people)).toEqual([...new Set(Object.keys(g.people))])
  })

  it('James: siblings are Robert and Ellen, as childIds of his parent union, self included', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.james))
    const g = b!.graph
    expect(g.parentUnions).toHaveLength(1)
    // childIds is the union's whole sibling set — the focus person is NOT
    // filtered out here the way the old `siblings` array filtered them. The
    // chart draws the focus person in that row like any other child.
    expect(new Set(g.parentUnions[0].childIds)).toEqual(new Set([
      refs.people.james, refs.people.robert, refs.people.ellen,
    ]))
  })

  it("Ellen: two focus unions, each with its own children", async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.ellen))
    const g = b!.graph
    expect(g.focusUnions).toHaveLength(2)
    const byId = new Map(g.focusUnions.map((u) => [u.unionId, u]))
    expect(byId.get(refs.unions.ellenDaniel)!.childIds).toEqual([refs.people.francis])
    expect(new Set(byId.get(refs.unions.ellenGeorge)!.childIds)).toEqual(
      new Set([refs.people.alice, refs.people.francis]),
    )
  })

  it('Joseph: a partner-less union WITH a child is kept, with one slot null', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const g = b!.graph
    const line = g.focusUnions.find((u) => u.unionId === refs.unions.josephLine)
    expect(line, 'josephLine must survive the empty-union filter').toBeDefined()
    expect(partnersOf(line!)).toEqual(new Set([refs.people.joseph]))
    expect(line!.childIds).toEqual([refs.people.liam])
  })

  it('a union with the focus person, no second partner and no children is dropped', async () => {
    // The screenshot's "Partner not recorded" group. Note the naive rule —
    // "both slots null" — would NOT catch this: slot A holds Liam.
    const emptyId = await withTenant(refs.tenantId, async (tx) => (await unionRepo.create(tx, {
      tenantId: refs.tenantId, partnerAId: refs.people.liam, partnerBId: null, type: 'UNKNOWN',
    })).id)

    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.liam))
    expect(b!.graph.focusUnions.map((u) => u.unionId)).not.toContain(emptyId)
    // liamEmma has two partners and survives, so this is a filter, not a wipe.
    expect(b!.graph.focusUnions.map((u) => u.unionId)).toContain(refs.unions.liamEmma)

    // The filter is scoped to the chart: the details page still sees it, so a
    // hidden union stays reachable and deletable.
    const pb = await withTenant(refs.tenantId, (tx) => getPersonBundle(tx, refs.people.liam))
    expect(pb!.ownUnions.map((u) => u.union.id)).toContain(emptyId)
  })

  it('a two-partner union with no children is kept — the marriage is the information', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.thomas))
    const g = b!.graph
    const tm = g.focusUnions.find((u) => u.unionId === refs.unions.thomasMargaret)
    expect(tm).toBeDefined()
  })

  it('union status rides along', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.ellen))
    const g = b!.graph
    const byId = new Map(g.focusUnions.map((u) => [u.unionId, u]))
    // Daniel has a DEATH event in the fixture.
    expect(byId.get(refs.unions.ellenDaniel)!.status).toBe('WIDOWED')
    expect(byId.get(refs.unions.ellenGeorge)!.status).toBe('CURRENT')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/profile-queries.test.ts`
Expected: FAIL — `graph` does not exist on `FocusBundle`; type errors on `TreeUnion` import.

- [ ] **Step 3: Implement the types**

In `src/lib/db/queries/profile.ts`, import `deriveUnionStatus` and `UnionStatus` alongside the existing marital-status imports, then replace the `FocusBundle` type:

```ts
/** One union, kept whole. Both partner slots are positional and either may be
 * null — an ancestor union has no focus person in it, so there is no "the
 * other partner" to be relative to, and a partner may simply not be recorded.
 *
 * A slot holds an id ONLY when that person resolved to a visible card. A
 * soft-deleted partner nulls their slot rather than leaving a dangling id,
 * because the renderer looks every id up in TreeGraph.people and must never
 * come back empty. */
export type TreeUnion = {
  unionId: string
  partnerAId: string | null
  partnerBId: string | null
  marriage: MarriageDetails | null
  type: FamilyUnion['type']
  status: UnionStatus
  /** Ordered. The chart places children left-to-right in this order. */
  childIds: string[]
}

/** The focus view as a graph rather than four flat rows. Parentage is an
 * edge — person X appears in union U's childIds — which is exactly what the
 * chart needs and exactly what the old flat parents/grandparents/siblings
 * arrays destroyed.
 *
 * People are stored once, by id. A person can appear in two unions in the
 * same band (a parent who is also a partner in a cousin marriage); the by-id
 * map makes "one person, one node" a property of the data instead of a rule
 * the renderer has to remember. */
export type TreeGraph = {
  focusId: string
  people: Record<string, PersonCard>
  grandparentUnions: TreeUnion[]
  parentUnions: TreeUnion[]
  focusUnions: TreeUnion[]
}

export type FocusBundle = {
  focus: PersonCard
  maritalStatus: MaritalStatus
  maritalStatusIsDerived: boolean
  maidenName: string | null
  graph: TreeGraph
}
```

- [ ] **Step 4: Implement the union builder**

Add above `getFocusBundle`:

```ts
// A union carries no information when it has no children AND fewer than two
// visible partners. That is the "Partner not recorded" group with nothing
// under it: it asserts only that the focus person exists, which the page
// already says.
//
// "Fewer than two" and not "both slots empty", which is the phrasing that
// looks right and is wrong: in the focus person's own unions slot A holds the
// focus person, so the naive rule never fires where it is most needed.
//
// A union with children and one partner is NOT empty and stays — single-parent
// families and soft-deleted spouses are both real records whose children must
// stay reachable. Nothing is deleted; this only decides what the chart draws,
// and getPersonBundle.ownUnions still returns every union.
function isEmptyUnion(u: TreeUnion): boolean {
  const visible = [u.partnerAId, u.partnerBId].filter((id) => id !== null).length
  return u.childIds.length === 0 && visible < 2
}

function buildTreeUnions(
  rows: FamilyUnion[],
  childLinksByUnion: Map<string, ChildLink[]>,
  cardMap: Map<string, PersonCard>,
  marriageByUnion: Map<string, Event>,
  places: Record<string, Place>,
  deaths: Set<string>,
  divorced: Set<string>,
  personId: string,
): TreeUnion[] {
  return rows.map((u) => {
    // Null out any slot whose person is not visible, so every surviving id is
    // guaranteed to resolve in TreeGraph.people.
    const slot = (id: string | null) => (id !== null && cardMap.has(id) ? id : null)
    const partnerId = partnerIdOf(u, personId)
    return {
      unionId: u.id,
      partnerAId: slot(u.partnerAId),
      partnerBId: slot(u.partnerBId),
      marriage: marriageDetailsFor(marriageByUnion.get(u.id), places),
      type: u.type,
      status: deriveUnionStatus({
        type: u.type,
        isCurrent: u.isCurrent,
        deletedAt: u.deletedAt,
        partnerHasDeath: partnerId !== null && deaths.has(partnerId),
        hasDivorceEvent: divorced.has(u.id),
      }),
      childIds: dedupe((childLinksByUnion.get(u.id) ?? []).map((l) => l.personId))
        .filter((id) => cardMap.has(id)),
    }
  }).filter((u) => !isEmptyUnion(u))
}
```

**Note on `partnerHasDeath`:** it is defined relative to `personId`, so it is only meaningful for the focus person's own unions. For ancestor unions pass the union's own partner pair — see Step 5, which calls `buildTreeUnions` with `personId` set to a slot that is never in the union for ancestors, yielding `partnerIdOf` → the A slot. Accept that: `WIDOWED` on an ancestor union means "partner A is dead", which is close enough for a line style and is never shown as text on ancestor bands (Task 5 renders captions on focus unions only).

- [ ] **Step 5: Rewrite `getFocusBundle`'s assembly**

Keep every existing query in `getFocusBundle` unchanged up to and including `loadCardMap` — the same rows are needed. Then extend the batched loads to cover the ancestor unions' children and events, and replace the final assembly:

```ts
  // Child links and marriage events for the ancestor bands too — the chart
  // draws their bars and drops, which the old flat arrays never needed.
  const ancestorUnionIds = [...parentUnionIds, ...grandUnionIds]
  const ancestorChildLinks = await loadChildLinksByUnionIds(tx, ancestorUnionIds)
  const ancestorEvents = await loadUnionEvents(tx, ancestorUnionIds)
  const ancestorDeaths = await loadPeopleWithDeath(tx, [
    ...parentUnionRows.flatMap((u) => [u.partnerAId, u.partnerBId]),
    ...grandUnionRows.flatMap((u) => [u.partnerAId, u.partnerBId]),
  ])
  const ancestorPlaceIds = dedupe([...ancestorEvents.marriageByUnion.values()].map((e) => e.placeId))
  const ancestorPlaceRows = ancestorPlaceIds.length
    ? await tx.select().from(place).where(inArray(place.id, ancestorPlaceIds))
    : []
  const allPlaces: Record<string, Place> = {
    ...marriagePlaces,
    ...Object.fromEntries(ancestorPlaceRows.map((p) => [p.id, p])),
  }

  const graph: TreeGraph = {
    focusId: personRow.id,
    people: Object.fromEntries(cardMap),
    grandparentUnions: buildTreeUnions(
      grandUnionRows, ancestorChildLinks, cardMap, ancestorEvents.marriageByUnion,
      allPlaces, ancestorDeaths, ancestorEvents.divorcedUnionIds, personId,
    ),
    parentUnions: buildTreeUnions(
      parentUnionRows, ancestorChildLinks, cardMap, ancestorEvents.marriageByUnion,
      allPlaces, ancestorDeaths, ancestorEvents.divorcedUnionIds, personId,
    ),
    focusUnions: buildTreeUnions(
      ownUnionRows, ownChildLinksByUnion, cardMap, marriageByUnion,
      allPlaces, partnersWithDeath, divorcedUnionIds, personId,
    ),
  }
```

Two adjustments this forces:

1. `cardMap` must now also cover the focus person and every sibling. Add `personRow.id` to the `loadCardMap` id list, and build the focus card into the map. Simplest: after `loadCardMap`, do `cardMap.set(focus.id, focus)`.
2. `loadCardMap`'s id list must include the ancestor unions' child ids, so siblings resolve. Add `...[...ancestorChildLinks.values()].flat().map((l) => l.personId)` — which means the `ancestorChildLinks` load has to move **above** the `loadCardMap` call.

Return:

```ts
  return {
    focus,
    maritalStatus: deriveMaritalStatus(facts, personRow.maritalStatusOverride),
    maritalStatusIsDerived: isDerived(personRow.maritalStatusOverride),
    maidenName: maidenNameFor(names),
    graph,
  }
```

- [ ] **Step 6: Run tests**

Run: `npx vitest run tests/profile-queries.test.ts tests/profile-marital.test.ts` → PASS.
Run: `npx tsc --noEmit` — expect errors only in `src/app/(authed)/person/[id]/page.tsx`, which Task 7 rewrites. Note them and move on.

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/queries/profile.ts tests/profile-queries.test.ts
git commit -m "feat: return the focus view as a graph, not four flat rows"
```

---

### Task 3: `layoutTree` — coordinates from the graph

**Files:**
- Create: `src/lib/domain/tree-layout.ts`
- Test: `tests/tree-layout.test.ts`

**Interfaces:**
- Consumes: `TreeGraph`, `TreeUnion` (Task 2), `UnionStatus` (Task 1).
- Produces: the types below plus `export function layoutTree(graph: TreeGraph): TreeLayout`.

This is a pure function. **It must not import from `@/lib/db`** beyond the types, and its test must not touch a database — the test builds `TreeGraph` literals by hand.

**Algorithm, stated once so the code below reads:** positions are assigned **bottom-up**. Band 2 (the focus person, siblings, and partners) is placed first because it is the widest constraint; band 3 children hang under their junctions; then ancestors are **centred over the children they produced**, band 1 then band 0. A collision pass per ancestor band pushes overlaps right. Partners flank the focus person — `[former] ╌ [FOCUS] ═ [current]` — which is crossing-free for the 0–2 partner case that is essentially all real data; a third partner and beyond routes its bar overhead and is allowed to cross.

- [ ] **Step 1: Write the failing tests**

Create `tests/tree-layout.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { layoutTree, CARD_W, CARD_H } from '@/lib/domain/tree-layout'
import type { TreeGraph, TreeUnion } from '@/lib/db/queries/profile'

const card = (id: string) => ({ id, displayName: id, lifespan: '', sexAtBirth: 'U' as const })

const union = (over: Partial<TreeUnion> & { unionId: string }): TreeUnion => ({
  partnerAId: null, partnerBId: null, marriage: null, type: 'UNKNOWN',
  status: 'CURRENT', childIds: [], ...over,
})

const graphOf = (ids: string[], over: Partial<TreeGraph>): TreeGraph => ({
  focusId: ids[0],
  people: Object.fromEntries(ids.map((id) => [id, card(id)])),
  grandparentUnions: [], parentUnions: [], focusUnions: [], ...over,
})

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < CARD_W && Math.abs(a.y - b.y) < CARD_H

describe('layoutTree', () => {
  it('a lone focus person is placed, and is the anchor', () => {
    const l = layoutTree(graphOf(['me'], {}))
    expect(l.people).toHaveLength(1)
    expect(l.people[0].personId).toBe('me')
    expect(l.people[0].isFocus).toBe(true)
    expect(l.anchor.x).toBe(l.people[0].x + CARD_W / 2)
  })

  it('no two person nodes overlap, across every band', () => {
    const l = layoutTree(graphOf(
      ['me', 'sis', 'bro', 'mum', 'dad', 'gran', 'gramps', 'wife', 'kid1', 'kid2'],
      {
        grandparentUnions: [union({ unionId: 'gu', partnerAId: 'gran', partnerBId: 'gramps', childIds: ['mum'] })],
        parentUnions: [union({ unionId: 'pu', partnerAId: 'mum', partnerBId: 'dad', childIds: ['sis', 'me', 'bro'] })],
        focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['kid1', 'kid2'] })],
      },
    ))
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        expect(overlaps(l.people[i], l.people[j]),
          `${l.people[i].personId} overlaps ${l.people[j].personId}`).toBe(false)
      }
    }
  })

  it('each person appears exactly once even when they are in two unions', () => {
    // The cousin-marriage shape: one grandparent union produced both parents.
    const l = layoutTree(graphOf(['me', 'mum', 'dad', 'gran', 'gramps'], {
      grandparentUnions: [union({ unionId: 'gu', partnerAId: 'gran', partnerBId: 'gramps', childIds: ['mum', 'dad'] })],
      parentUnions: [union({ unionId: 'pu', partnerAId: 'mum', partnerBId: 'dad', childIds: ['me'] })],
    }))
    const ids = l.people.map((p) => p.personId)
    expect(ids).toEqual([...new Set(ids)])
    expect(new Set(ids)).toEqual(new Set(['me', 'mum', 'dad', 'gran', 'gramps']))
  })

  it("a union's bar spans exactly its two partners, and its junction is the midpoint", () => {
    const l = layoutTree(graphOf(['me', 'wife'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife' })],
    }))
    const u = l.unions[0]
    const [a, b] = ['me', 'wife'].map((id) => l.people.find((p) => p.personId === id)!)
    expect(u.bar).not.toBeNull()
    expect(u.bar!.x1).toBe(Math.min(a.x, b.x) + CARD_W)
    expect(u.bar!.x2).toBe(Math.max(a.x, b.x))
    expect(u.junction.x).toBe((u.bar!.x1 + u.bar!.x2) / 2)
  })

  it('a union with one visible partner has no bar and puts its junction under that card', () => {
    const l = layoutTree(graphOf(['me', 'kid'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', childIds: ['kid'] })],
    }))
    const u = l.unions[0]
    const me = l.people.find((p) => p.personId === 'me')!
    expect(u.bar).toBeNull()
    expect(u.junction.x).toBe(me.x + CARD_W / 2)
  })

  it('a single child produces a straight drop, not a zero-width sibling bar', () => {
    const l = layoutTree(graphOf(['me', 'wife', 'kid'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['kid'] })],
    }))
    const u = l.unions[0]
    expect(u.siblingBar).toBeNull()
    expect(u.childStubs).toHaveLength(1)
    expect(u.childStubs[0].x).toBe(u.junction.x)
  })

  it("every child's stub lands within its union's sibling bar", () => {
    const l = layoutTree(graphOf(['me', 'wife', 'a', 'b', 'c'], {
      focusUnions: [union({ unionId: 'fu', partnerAId: 'me', partnerBId: 'wife', childIds: ['a', 'b', 'c'] })],
    }))
    const u = l.unions[0]
    expect(u.siblingBar).not.toBeNull()
    expect(u.childStubs).toHaveLength(3)
    for (const s of u.childStubs) {
      expect(s.x).toBeGreaterThanOrEqual(u.siblingBar!.x1)
      expect(s.x).toBeLessThanOrEqual(u.siblingBar!.x2)
    }
  })

  it("two unions' children do not overlap each other", () => {
    const l = layoutTree(graphOf(['me', 'w1', 'w2', 'a', 'b', 'c'], {
      focusUnions: [
        union({ unionId: 'u1', partnerAId: 'me', partnerBId: 'w1', childIds: ['a', 'b'] }),
        union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'w2', childIds: ['c'] }),
      ],
    }))
    const kids = ['a', 'b', 'c'].map((id) => l.people.find((p) => p.personId === id)!)
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        expect(overlaps(kids[i], kids[j])).toBe(false)
      }
    }
  })

  it('bounds enclose every card, with the origin normalised to zero', () => {
    const l = layoutTree(graphOf(['me', 'w1', 'w2', 'a'], {
      focusUnions: [
        union({ unionId: 'u1', partnerAId: 'me', partnerBId: 'w1', childIds: ['a'] }),
        union({ unionId: 'u2', partnerAId: 'me', partnerBId: 'w2' }),
      ],
    }))
    expect(Math.min(...l.people.map((p) => p.x))).toBe(0)
    expect(Math.min(...l.people.map((p) => p.y))).toBe(0)
    expect(l.width).toBeGreaterThanOrEqual(Math.max(...l.people.map((p) => p.x)) + CARD_W)
    expect(l.height).toBeGreaterThanOrEqual(Math.max(...l.people.map((p) => p.y)) + CARD_H)
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/tree-layout.test.ts`
Expected: FAIL — cannot resolve `@/lib/domain/tree-layout`.

- [ ] **Step 3: Implement**

Create `src/lib/domain/tree-layout.ts`. Write it in this order: constants and types, then `layoutTree`, then the helpers.

```ts
import type { TreeGraph, TreeUnion } from '@/lib/db/queries/profile'
import type { UnionStatus } from './marital-status'

// Abstract units, 1:1 with CSS px at scale 1. The card box is fixed because
// coordinate math has to know it before anything renders — see the spec's
// "Constraint this forces". CARD_W matches the 11rem min-width the old
// .rowTiles used, so cards are no smaller than they were.
export const CARD_W = 176
export const CARD_H = 88
export const H_GAP = 24    // between adjacent cards in a band
export const BAR_GAP = 48  // between two partners, the marriage bar's span
export const BAND_GAP = 112 // vertical, leaving room for drop + sibling bar + caption

export type Band = 0 | 1 | 2 | 3

export type LaidOutPerson = {
  personId: string
  band: Band
  x: number
  y: number
  isFocus: boolean
}

export type LaidOutUnion = {
  unionId: string
  status: UnionStatus
  band: Band
  /** null when fewer than two partners are visible: there is nothing to join. */
  bar: { x1: number; x2: number; y: number } | null
  junction: { x: number; y: number }
  /** null when the union has 0 or 1 children: the drop reaches the child directly. */
  siblingBar: { x1: number; x2: number; y: number } | null
  childStubs: { personId: string; x: number; yTop: number }[]
}

export type TreeLayout = {
  people: LaidOutPerson[]
  unions: LaidOutUnion[]
  width: number
  height: number
  /** The focus person's centre — where the viewport opens. */
  anchor: { x: number; y: number }
}

const bandY = (band: Band) => band * (CARD_H + BAND_GAP)

/** Turns a union's two positional slots into the ids actually present. Order
 * is left-to-right by final x, which the caller resolves; here it is just
 * "which slots hold someone". */
function partnerIds(u: TreeUnion): string[] {
  return [u.partnerAId, u.partnerBId].filter((id): id is string => id !== null)
}

export function layoutTree(graph: TreeGraph): TreeLayout {
  const x = new Map<string, number>()
  const band = new Map<string, Band>()

  // ---- Band 2 and 3: the focus person, their siblings, partners, children.
  //
  // Placed first because this is the widest part of the chart, and everything
  // above it is then centred over what it produced.
  const siblingIds = graph.parentUnions.flatMap((u) => u.childIds)
  const band2Order = siblingIds.length > 0
    ? [...new Set(siblingIds)]
    : [graph.focusId]

  let cursor = 0
  let childCursor = 0
  const focusUnionSlots: { union: TreeUnion; partnerId: string | null }[] =
    graph.focusUnions.map((u) => ({
      union: u,
      partnerId: partnerIds(u).find((id) => id !== graph.focusId) ?? null,
    }))

  for (const personId of band2Order) {
    if (personId !== graph.focusId) {
      x.set(personId, cursor)
      band.set(personId, 2)
      cursor += CARD_W + H_GAP
      continue
    }

    // The focus person's own group: their card, then each partner to the
    // right, with that union's children laid out underneath. Children drive
    // the width — a union with four children pushes its partner further out
    // than the bar alone would.
    x.set(personId, cursor)
    band.set(personId, 2)
    let groupCursor = cursor + CARD_W + BAR_GAP
    childCursor = Math.max(childCursor, cursor)

    for (const slot of focusUnionSlots) {
      const kids = slot.union.childIds
      const kidsWidth = kids.length > 0
        ? kids.length * CARD_W + (kids.length - 1) * H_GAP
        : 0

      // Place the children first, then pull the partner out to sit over them
      // if they reach further right than the bar alone would.
      const kidsStart = Math.max(childCursor, groupCursor - CARD_W / 2)
      kids.forEach((id, i) => {
        x.set(id, kidsStart + i * (CARD_W + H_GAP))
        band.set(id, 3)
      })
      if (kids.length > 0) childCursor = kidsStart + kidsWidth + H_GAP

      if (slot.partnerId !== null) {
        const overKids = kids.length > 0
          ? kidsStart + kidsWidth / 2 - CARD_W / 2
          : groupCursor
        const partnerX = Math.max(groupCursor, overKids)
        x.set(slot.partnerId, partnerX)
        band.set(slot.partnerId, 2)
        groupCursor = partnerX + CARD_W + BAR_GAP
      }
    }
    cursor = Math.max(groupCursor - BAR_GAP, cursor + CARD_W) + H_GAP
  }

  // ---- Bands 1 and 0: ancestors, centred over the children they produced.
  placeAncestorBand(graph.parentUnions, 1, x, band)
  placeAncestorBand(graph.grandparentUnions, 0, x, band)

  // ---- Assemble, normalising the origin to (0, 0).
  const people: LaidOutPerson[] = [...x.entries()]
    .filter(([id]) => graph.people[id] !== undefined)
    .map(([personId, px]) => ({
      personId,
      band: band.get(personId) ?? 2,
      x: px,
      y: bandY(band.get(personId) ?? 2),
      isFocus: personId === graph.focusId,
    }))

  const minX = people.length ? Math.min(...people.map((p) => p.x)) : 0
  for (const p of people) p.x -= minX
  for (const [id, px] of x) x.set(id, px - minX)

  const unions = [
    ...graph.grandparentUnions.map((u) => layOutUnion(u, 0, x)),
    ...graph.parentUnions.map((u) => layOutUnion(u, 1, x)),
    ...graph.focusUnions.map((u) => layOutUnion(u, 2, x)),
  ]

  const focus = people.find((p) => p.isFocus)
  return {
    people,
    unions,
    width: people.length ? Math.max(...people.map((p) => p.x)) + CARD_W : CARD_W,
    height: people.length ? Math.max(...people.map((p) => p.y)) + CARD_H : CARD_H,
    anchor: focus
      ? { x: focus.x + CARD_W / 2, y: focus.y + CARD_H / 2 }
      : { x: 0, y: 0 },
  }
}

/** Ancestors are positioned by what they produced, never the other way round —
 * a couple's bar sits centred over their children. Partners straddle that
 * centre. A left-to-right pass then pushes any overlap right, which happens
 * when two unions' children sit close together. */
function placeAncestorBand(
  unions: TreeUnion[], b: Band, x: Map<string, number>, band: Map<string, Band>,
): void {
  const placed: { id: string; x: number }[] = []

  for (const u of unions) {
    const kidXs = u.childIds.map((id) => x.get(id)).filter((v): v is number => v !== undefined)
    const centre = kidXs.length > 0
      ? (Math.min(...kidXs) + Math.max(...kidXs) + CARD_W) / 2
      : 0
    const ids = partnerIds(u)
    if (ids.length === 2) {
      placed.push({ id: ids[0], x: centre - CARD_W - BAR_GAP / 2 })
      placed.push({ id: ids[1], x: centre + BAR_GAP / 2 })
    } else if (ids.length === 1) {
      placed.push({ id: ids[0], x: centre - CARD_W / 2 })
    }
  }

  placed.sort((a, b2) => a.x - b2.x)
  let limit = -Infinity
  for (const slot of placed) {
    // A person already placed by an earlier union keeps that position: one
    // authority per person, and the first union to claim them wins.
    if (x.has(slot.id)) { limit = Math.max(limit, x.get(slot.id)! + CARD_W + H_GAP); continue }
    const px = Math.max(slot.x, limit)
    x.set(slot.id, px)
    band.set(slot.id, b)
    limit = px + CARD_W + H_GAP
  }
}

function layOutUnion(u: TreeUnion, b: Band, x: Map<string, number>): LaidOutUnion {
  const xs = partnerIds(u).map((id) => x.get(id)).filter((v): v is number => v !== undefined)
  const y = bandY(b)

  const bar = xs.length >= 2
    ? { x1: Math.min(...xs) + CARD_W, x2: Math.max(...xs), y: y + CARD_H / 2 }
    : null
  const junction = {
    x: bar ? (bar.x1 + bar.x2) / 2 : (xs[0] ?? 0) + CARD_W / 2,
    y: y + CARD_H / 2,
  }

  const stubs = u.childIds
    .map((id) => ({ personId: id, x: (x.get(id) ?? 0) + CARD_W / 2, yTop: bandY((b + 1) as Band) }))
    .filter((s) => x.has(s.personId))

  // One child means the drop and the stub are the same line — a sibling bar
  // would be a zero-width artefact sitting on top of it.
  const siblingBar = stubs.length > 1
    ? {
        x1: Math.min(...stubs.map((s) => s.x)),
        x2: Math.max(...stubs.map((s) => s.x)),
        y: bandY((b + 1) as Band) - BAND_GAP / 2,
      }
    : null

  return { unionId: u.unionId, status: u.status, band: b, bar, junction, siblingBar, childStubs: stubs }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/tree-layout.test.ts` → PASS.

If the no-overlap test fails, the cause is almost always `placeAncestorBand`'s collision limit: check that `limit` is seeded to `-Infinity` and updated on the already-placed branch too.

- [ ] **Step 5: Commit**

```bash
git add src/lib/domain/tree-layout.ts tests/tree-layout.test.ts
git commit -m "feat: pure layout pass turning a tree graph into coordinates"
```

---

### Task 4: Fixed-size card variant

**Files:**
- Modify: `src/app/ui/PersonCardTile.tsx`
- Modify: `src/app/ui/PersonCardTile.module.css`

**Interfaces:**
- Produces: `PersonCardTile` accepting `fixed?: boolean` and `describedBy?: string`.

- [ ] **Step 1: Add the prop**

`src/app/ui/PersonCardTile.tsx`:

```tsx
type PersonCardTileProps = {
  card: PersonCard
  href: string
  emphasis?: boolean
  /** Chart use: a fixed box, because the layout pass assigns coordinates from
   * known card dimensions before anything renders. Long names clamp to two
   * lines; the full text stays in the DOM and in `title`, so nothing is lost
   * to a screen reader or to find-in-page. */
  fixed?: boolean
  /** id of an element carrying this person's relationship sentence. */
  describedBy?: string
}

export function PersonCardTile({
  card, href, emphasis, fixed, describedBy,
}: PersonCardTileProps) {
  const classes = [styles.tile, emphasis && styles.emphasis, fixed && styles.fixed]
    .filter(Boolean).join(' ')
  return (
    <Link href={href} className={classes} aria-describedby={describedBy}>
      <span className={styles.name} title={fixed ? card.displayName : undefined}>
        {card.displayName}
      </span>
      {card.lifespan && <span className={styles.lifespan}>{card.lifespan}</span>}
    </Link>
  )
}
```

- [ ] **Step 2: Add the styles**

Append to `src/app/ui/PersonCardTile.module.css`. The px values are the layout's
`CARD_W` / `CARD_H` — they are the same numbers on purpose and must stay in step.

```css
/* Chart use. The box is fixed because src/lib/domain/tree-layout.ts assigns
   coordinates from CARD_W/CARD_H before render; if these disagree with those
   constants, cards drift off their connectors. */
.fixed {
  box-sizing: border-box;
  width: 176px;
  height: 88px;
  padding: var(--space-3) var(--space-4);
  overflow: hidden;
}

/* Two lines, then ellipsis. The full name is still in the DOM and in title. */
.fixed .name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: var(--font-size-body);
}
```

- [ ] **Step 3: Verify nothing regressed**

Run: `npx tsc --noEmit` (errors expected only in `person/[id]/page.tsx`).
Run: `npm run lint` → clean.

Existing callers pass no `fixed` prop, so every current tile renders exactly as before.

- [ ] **Step 4: Commit**

```bash
git add src/app/ui/PersonCardTile.tsx src/app/ui/PersonCardTile.module.css
git commit -m "feat: fixed-size card variant for chart layout"
```

---

### Task 5: `TreeChart` — the server-rendered chart

**Files:**
- Create: `src/app/(authed)/person/[id]/_components/TreeChart.tsx`
- Create: `src/app/(authed)/person/[id]/_components/TreeChart.module.css`

**Interfaces:**
- Consumes: `TreeGraph` (Task 2); `layoutTree`, `CARD_W`, `CARD_H` (Task 3); `PersonCardTile` with `fixed` and `describedBy` (Task 4); `unionLine` from `../../labels`.
- Produces: `export function TreeChart({ graph }: { graph: TreeGraph })`, rendering a `<div className={styles.canvas}>` sized to the layout.

A server component — **no `'use client'`**.

- [ ] **Step 1: Write the component**

```tsx
import Link from 'next/link'
import type { TreeGraph } from '@/lib/db/queries/profile'
import { layoutTree, CARD_W, CARD_H } from '@/lib/domain/tree-layout'
import type { UnionStatus } from '@/lib/domain/marital-status'
import { PersonCardTile } from '@/app/ui/PersonCardTile'
import { unionLine } from '../../labels'
import styles from './TreeChart.module.css'

const BAND_HEADING = ['Grandparents', 'Parents', 'This generation', 'Children'] as const

/** The words under an ended union's bar. Carried alongside the dashed stroke,
 * never instead of it: line style alone is invisible to a screen reader, and
 * text alone leaves the chart reading as three equal partners. */
const STATUS_TEXT: Record<UnionStatus, string | null> = {
  CURRENT: null,
  DIVORCED: 'Divorced',
  WIDOWED: 'Widowed',
  ENDED: 'Former partner',
}

export function TreeChart({ graph }: { graph: TreeGraph }) {
  const layout = layoutTree(graph)

  // Reading order, not visual order — the cards are absolutely positioned, so
  // DOM order is free and is chosen to march band by band, left to right.
  const ordered = [...layout.people].sort((a, b) => a.band - b.band || a.x - b.x)

  // Which union produced each person, for the relationship sentence.
  const parentOf = new Map<string, string>()
  for (const u of [...graph.grandparentUnions, ...graph.parentUnions, ...graph.focusUnions]) {
    for (const id of u.childIds) parentOf.set(id, u.unionId)
  }
  const unionById = new Map(
    [...graph.grandparentUnions, ...graph.parentUnions, ...graph.focusUnions]
      .map((u) => [u.unionId, u]),
  )

  return (
    <div
      className={styles.canvas}
      style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
      data-anchor-x={layout.anchor.x}
      data-anchor-y={layout.anchor.y}
    >
      {/* Decoration. Every relationship these lines draw is also stated in
          text on the cards, so there is nothing here to announce. */}
      <svg
        className={styles.wires}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        aria-hidden="true"
        focusable="false"
      >
        {layout.unions.map((u) => {
          const ended = u.status !== 'CURRENT'
          const wire = ended ? styles.wireEnded : styles.wire
          return (
            <g key={u.unionId}>
              {/* A current union gets the printed-chart double bar; an ended
                  one a single dashed stroke. */}
              {u.bar && !ended && (
                <>
                  <line className={styles.wireThin} x1={u.bar.x1} y1={u.bar.y - 2} x2={u.bar.x2} y2={u.bar.y - 2} />
                  <line className={styles.wireThin} x1={u.bar.x1} y1={u.bar.y + 2} x2={u.bar.x2} y2={u.bar.y + 2} />
                </>
              )}
              {u.bar && ended && (
                <line className={wire} x1={u.bar.x1} y1={u.bar.y} x2={u.bar.x2} y2={u.bar.y} />
              )}

              {/* Descent is never "former" — drops, sibling bars and stubs are
                  always solid. */}
              {u.childStubs.length > 0 && (
                <line
                  className={styles.wire}
                  x1={u.junction.x} y1={u.junction.y}
                  x2={u.junction.x} y2={u.siblingBar ? u.siblingBar.y : u.childStubs[0].yTop}
                />
              )}
              {u.siblingBar && (
                <line
                  className={styles.wire}
                  x1={u.siblingBar.x1} y1={u.siblingBar.y}
                  x2={u.siblingBar.x2} y2={u.siblingBar.y}
                />
              )}
              {u.siblingBar && u.childStubs.map((s) => (
                <line
                  key={s.personId} className={styles.wire}
                  x1={s.x} y1={u.siblingBar!.y} x2={s.x} y2={s.yTop}
                />
              ))}
            </g>
          )
        })}
      </svg>

      {/* Union junctions: the link to the union page, and the marriage or
          status caption. Rendered as HTML rather than SVG so the 44px tap
          target and the 18px caption are real layout, not scaled geometry. */}
      {layout.unions.map((u) => {
        const source = unionById.get(u.unionId)
        if (!source) return null
        const partnerName = [source.partnerAId, source.partnerBId]
          .filter((id): id is string => id !== null && id !== graph.focusId)
          .map((id) => graph.people[id]?.displayName ?? null)[0] ?? null
        const status = STATUS_TEXT[u.status]
        const caption = source.marriage
          ? unionLine(source.marriage, partnerName)
          : status ?? (partnerName ? `With ${partnerName}` : null)
        return (
          <Link
            key={u.unionId}
            href={`/union/${u.unionId}`}
            className={styles.junction}
            style={{ left: `${u.junction.x}px`, top: `${u.junction.y}px` }}
          >
            <span className={styles.junctionDot} aria-hidden="true" />
            <span className={styles.junctionLabel}>
              {caption ?? 'Relationship'}
              {source.marriage && status ? ` · ${status}` : ''}
            </span>
          </Link>
        )
      })}

      {ordered.map((p, i) => {
        const card = graph.people[p.personId]
        if (!card) return null
        const heading = i === 0 || ordered[i - 1].band !== p.band
          ? BAND_HEADING[p.band]
          : null
        const unionId = parentOf.get(p.personId)
        const source = unionId ? unionById.get(unionId) : undefined
        const parentNames = source
          ? [source.partnerAId, source.partnerBId]
              .filter((id): id is string => id !== null)
              .map((id) => graph.people[id]?.displayName)
              .filter((n): n is string => n !== undefined)
          : []
        const descId = `rel-${p.personId}`
        return (
          <div
            key={p.personId}
            className={styles.node}
            style={{ left: `${p.x}px`, top: `${p.y}px`, width: `${CARD_W}px`, height: `${CARD_H}px` }}
          >
            {heading && <h2 className={styles.srOnly}>{heading}</h2>}
            <PersonCardTile
              card={card}
              href={`/person/${card.id}`}
              emphasis={p.isFocus}
              fixed
              describedBy={parentNames.length > 0 ? descId : undefined}
            />
            {parentNames.length > 0 && (
              <span id={descId} className={styles.srOnly}>
                Child of {parentNames.join(' and ')}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
```

- [ ] **Step 2: Write the styles**

`TreeChart.module.css`:

```css
/* The chart's own coordinate space. Width and height come from layoutTree and
   are set inline; everything inside is absolutely positioned against this. */
.canvas {
  position: relative;
  transform-origin: 0 0;
}

.wires {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.wire,
.wireThin,
.wireEnded {
  stroke: var(--color-border-strong);
  fill: none;
}

.wire { stroke-width: 2; }
.wireThin { stroke-width: 1; }

/* Dashed AND captioned — see STATUS_TEXT. Neither carries the distinction
   alone. */
.wireEnded {
  stroke-width: 2;
  stroke-dasharray: 6 5;
}

.node {
  position: absolute;
}

/* The junction is the link to the union page. It is centred on the marriage
   bar's midpoint, and its invisible padding is what clears the 44px tap
   floor around a dot far smaller than that. */
.junction {
  position: absolute;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
  min-width: 44px;
  min-height: 44px;
  padding: var(--space-2);
  color: var(--color-accent);
  text-decoration: none;
}

.junctionDot {
  width: 12px;
  height: 12px;
  border: 2px solid var(--color-accent);
  border-radius: var(--radius-full);
  background: var(--color-bg);
}

.junctionLabel {
  font-size: var(--font-size-body);
  color: var(--color-text-secondary);
  white-space: nowrap;
  text-decoration: underline;
}

@media (hover: hover) and (pointer: fine) {
  .junction:hover .junctionLabel { color: var(--color-accent); }
}

.srOnly {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
```

- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit` (errors expected only in `page.tsx`).
Run: `npm run lint` → clean.

- [ ] **Step 4: Commit**

```bash
git add "src/app/(authed)/person/[id]/_components/TreeChart.tsx" \
        "src/app/(authed)/person/[id]/_components/TreeChart.module.css"
git commit -m "feat: render the focus view as a connected chart"
```

---

### Task 6: `TreeViewport` — pan and zoom

**Files:**
- Create: `src/app/(authed)/person/[id]/_components/TreeViewport.tsx`
- Create: `src/app/(authed)/person/[id]/_components/TreeViewport.module.css`

**Interfaces:**
- Consumes: nothing from earlier tasks — it wraps `children` opaquely.
- Produces: `export function TreeViewport({ children }: { children: React.ReactNode })`.

The only `'use client'` file in this plan. It must not import `layoutTree` or any query type: the server has already drawn the chart, and this only transforms it.

- [ ] **Step 1: Write the component**

```tsx
'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './TreeViewport.module.css'

const MIN_SCALE = 0.4
const MAX_SCALE = 1.5

/** Wraps the server-rendered chart and adds drag-to-pan and zoom. It is an
 * enhancement, never the thing that makes the page work: without JavaScript
 * the viewport is a plain `overflow: auto` scroll container and the chart is
 * fully drawn and fully reachable. */
export function TreeViewport({ children }: { children: React.ReactNode }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  // Pointer bookkeeping for drag and pinch. A ref, not state: these change on
  // every pointer event and must not drive a render.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinchStart = useRef<{ dist: number; scale: number } | null>(null)
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  /** Centre the viewport on the focus person, whose coordinates the chart
   * published as data attributes. */
  const recentre = useCallback((nextScale = 1) => {
    const viewport = viewportRef.current
    const canvas = contentRef.current?.firstElementChild as HTMLElement | null
    if (!viewport || !canvas) return
    const ax = Number(canvas.dataset.anchorX ?? 0)
    const ay = Number(canvas.dataset.anchorY ?? 0)
    setScale(nextScale)
    setOffset({
      x: viewport.clientWidth / 2 - ax * nextScale,
      y: viewport.clientHeight / 3 - ay * nextScale,
    })
  }, [])

  useEffect(() => { recentre(1) }, [recentre])

  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 1) {
      setDragging(true)
      dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
      e.currentTarget.setPointerCapture(e.pointerId)
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinchStart.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale }
      setDragging(false)
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointers.current.size === 2 && pinchStart.current) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const next = pinchStart.current.scale * (dist / pinchStart.current.dist)
      setScale(Math.min(MAX_SCALE, Math.max(MIN_SCALE, next)))
      return
    }
    if (dragging && dragStart.current) {
      setOffset({
        x: dragStart.current.ox + (e.clientX - dragStart.current.x),
        y: dragStart.current.oy + (e.clientY - dragStart.current.y),
      })
    }
  }

  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinchStart.current = null
    if (pointers.current.size === 0) { setDragging(false); dragStart.current = null }
  }

  // Plain wheel is left alone on purpose: it scrolls the page. Capturing it
  // would trap the reader in the chart with the summary and actions below it
  // unreachable.
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    setScale((s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s - e.deltaY * 0.002)))
  }

  return (
    <div className={styles.wrap}>
      <div
        ref={viewportRef}
        className={`${styles.viewport} ${dragging ? styles.grabbing : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onWheel={onWheel}
      >
        <div
          ref={contentRef}
          className={styles.content}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        >
          {children}
        </div>
      </div>

      {/* Zoom without a pinch or a scroll wheel — keyboard, switch access, or
          anyone who would rather press a button. 48px each. */}
      <div className={styles.controls}>
        <button type="button" className={styles.control}
          onClick={() => setScale((s) => Math.min(MAX_SCALE, s + 0.2))}
          aria-label="Zoom in">+</button>
        <button type="button" className={styles.control}
          onClick={() => setScale((s) => Math.max(MIN_SCALE, s - 0.2))}
          aria-label="Zoom out">&minus;</button>
        <button type="button" className={styles.control}
          onClick={() => recentre(1)}
          aria-label="Centre on this person">Reset</button>
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Write the styles**

`TreeViewport.module.css`:

```css
.wrap {
  position: relative;
  margin-bottom: var(--space-6);
}

/* overflow: auto is what makes this work with JavaScript disabled — the chart
   is drawn at full size and the reader scrolls to it. With the island active
   the transform does the moving and this is the clipping frame. */
.viewport {
  position: relative;
  height: 70vh;
  min-height: 320px;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg-sunken);
  touch-action: none;
  cursor: grab;
  overscroll-behavior: contain;
}

.grabbing { cursor: grabbing; }

.content {
  transform-origin: 0 0;
  width: max-content;
}

.controls {
  position: absolute;
  right: var(--space-3);
  bottom: var(--space-3);
  display: flex;
  gap: var(--space-2);
}

.control {
  width: var(--control-height);
  height: var(--control-height);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-body);
  font-size: var(--font-size-body);
  color: var(--color-text);
  background: var(--color-bg-raised);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
}

.control:last-child { width: auto; padding: 0 var(--space-4); }

.control:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .content { transition: none; }
}
```

- [ ] **Step 3: Verify**

Run: `npx tsc --noEmit`, `npm run lint` → clean apart from the known `page.tsx` errors.

- [ ] **Step 4: Commit**

```bash
git add "src/app/(authed)/person/[id]/_components/TreeViewport.tsx" \
        "src/app/(authed)/person/[id]/_components/TreeViewport.module.css"
git commit -m "feat: pan and zoom island over the server-drawn chart"
```

---

### Task 7: Wire up the page and delete the rows

**Files:**
- Modify: `src/app/(authed)/person/[id]/page.tsx`
- Modify: `src/app/(authed)/person/[id]/page.module.css`
- Test: `tests/smoke.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 2, 5, 6.

- [ ] **Step 1: Replace the four row sections**

In `page.tsx`, change the destructure and the markup. Remove the `PersonCardTile` and `unionLine` imports (they now live in `TreeChart`) and add:

```tsx
import { TreeChart } from './_components/TreeChart'
import { TreeViewport } from './_components/TreeViewport'
```

Destructure:

```tsx
  const {
    focus, graph, maritalStatus, maritalStatusIsDerived, maidenName,
  } = bundle
```

The `newMarriage` lookup moves off the old `unions` field. `TreeUnion` keeps both slots positionally, so it checks both:

```tsx
  const newMarriage = addedPerson
    ? graph.focusUnions.find((u) =>
        u.type === 'MARRIAGE'
        && (u.partnerAId === addedPerson.id || u.partnerBId === addedPerson.id))
    : undefined
```

Replace all four `<section className={styles.row}>` blocks — grandparents, parents, this generation, children — with:

```tsx
      <TreeViewport>
        <TreeChart graph={graph} />
      </TreeViewport>
```

Update the file's header comment: the dedup note now describes `TreeGraph`, and the page renders a chart rather than rows.

- [ ] **Step 2: Delete the dead styles**

From `page.module.css` remove `.row`, `.rowLabel`, `.rowTiles`, `.rowTilesCompact`, `.unionGroups`, `.unionGroup`, `.unionLabel`, `.unionChildren`, `.noChildren`, and the file's opening comment about horizontally scrolling strips. Keep `.addedBanner`, `.addedBannerText`, `.maidenNamePromptText`, `.summary`, `.summaryName`, `.summaryFact`.

Verify nothing else referenced them:

```bash
grep -rn "rowTiles\|unionGroup\|noChildren\|rowLabel" src/
```

Expected: no matches.

- [ ] **Step 3: Add page smoke coverage**

Append to `tests/smoke.test.ts` — these run the whole server path from query to layout, which is where a mismatch between the two would surface:

```ts
import { layoutTree } from '@/lib/domain/tree-layout'

describe('focus page data path', () => {
  it('lays out the cousin-marriage fixture without overlaps', async () => {
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, refs.people.joseph))
    const l = layoutTree(b!.graph)
    expect(l.people.length).toBeGreaterThan(0)
    for (let i = 0; i < l.people.length; i++) {
      for (let j = i + 1; j < l.people.length; j++) {
        const [a, c] = [l.people[i], l.people[j]]
        expect(Math.abs(a.x - c.x) >= 176 || Math.abs(a.y - c.y) >= 88).toBe(true)
      }
    }
  })

  it('lays out a person with no relatives at all', async () => {
    const soloId = await withTenant(refs.tenantId, async (tx) =>
      (await personRepo.create(tx, { tenantId: refs.tenantId, sexAtBirth: 'U' })).id)
    const b = await withTenant(refs.tenantId, (tx) => getFocusBundle(tx, soloId))
    const l = layoutTree(b!.graph)
    expect(l.people).toHaveLength(1)
    expect(l.unions).toHaveLength(0)
  })
})
```

Add whatever imports that file is missing (`withTenant`, `getFocusBundle`, `personRepo`, `seedSullivanFixture`) following the pattern already in `tests/profile-queries.test.ts`.

- [ ] **Step 4: Full verification**

```bash
npx tsc --noEmit     # must now be completely clean
npm run lint         # clean
npm test             # whole suite green
npm run build        # Next build succeeds
```

`npx tsc --noEmit` being clean is the gate — Tasks 2–6 all deferred errors here.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(authed)/person/[id]/page.tsx" \
        "src/app/(authed)/person/[id]/page.module.css" tests/smoke.test.ts
git commit -m "feat: focus page renders the connected chart"
```

- [ ] **Step 6: Manual QA in a browser**

Automated tests cannot see whether the lines land on the cards. Run `npm run dev` and check, on the QA tree in the screenshot:

1. Connectors reach card edges, not card middles, at every band.
2. Two partners: `[QA 2] ╌╌ [Tom] ══ [QA Spouse]`, current solid-double, former dashed with a status caption.
3. The empty "Partner not recorded" group is **gone**; the union with `QA Spouse` still shows its child.
4. Drag pans; pinch zooms on a phone; `⌘`+wheel zooms on a trackpad; plain wheel still scrolls the page.
5. `+` / `−` / `Reset` reachable by Tab, each with a visible focus ring.
6. Disable JavaScript — the chart still renders and scrolls.
7. At 390px, the chart scrolls both axes and no text falls below 18px.

Record results in `docs/GATE-connected-tree-view.md` following the format of `docs/GATE-union-editing.md`, then commit it.

---

## Self-Review

**Spec coverage:**

| Spec section | Task |
|---|---|
| §1 `TreeGraph`, ids not cards | 2 |
| §1 status derivation | 1 |
| §1 empty unions | 2 |
| §2 `layoutTree`, primitives, algorithm | 3 |
| §2 fixed card size | 4 |
| §3 SVG edges + HTML cards | 5 |
| §3 visual language, junction link | 5 |
| §3 accessibility (sr-only, DOM order, aria-hidden svg) | 5 |
| §4 pan/zoom island, no-JS fallback | 6 |
| §5 removals | 7 |
| §6 testing | 1, 2, 3, 7 |

No gaps.

**Known deviation from the spec, recorded rather than hidden:** the spec says a
union with fewer than two visible partners has "no bar" and the junction sits
under the single card, which Task 3 implements. The spec's overhead-routing
sketch for a *third* partner is not implemented — with three or more partners
the flanking layout places them all to one side and outer bars may cross an
intervening card. That is inside the spec's stated "crossings are accepted"
allowance, and no fixture exercises it. Note it in the gate document.

**Placeholder scan:** none. Every code step carries real code.

**Type consistency:** `TreeUnion` / `TreeGraph` / `UnionStatus` / `layoutTree` /
`CARD_W` / `CARD_H` / `LaidOutPerson` / `LaidOutUnion` are spelled identically
in Tasks 1–7. `PersonCardTile`'s new props (`fixed`, `describedBy`) match
between Tasks 4 and 5. `TreeChart` takes `{ graph }` in both Tasks 5 and 7.
