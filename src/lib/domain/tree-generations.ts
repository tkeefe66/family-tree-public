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
 * to argue that it converges.
 *
 * Longest path, not shortest: someone with a grandparent on one side and a
 * parent on the other must sit below both, and shortest path would draw them
 * beside their own parent.
 */

export type Generations = {
  /** personId -> generation, 0 = topmost. Every id passed in appears. */
  byPerson: Map<string, number>
  /** personId -> connected family. Two people share one when a chain of
   *  partner or parent-child links joins them, so a great-grandparent and a
   *  great-grandchild are in the SAME family — which is the whole point of
   *  drawing them on one chart.
   *
   *  Deliberately NOT the partner-only classes used to decide generations.
   *  Those group a couple and nothing else; using them here split one family
   *  into fourteen "unrelated" households, each laid out from its own origin
   *  with a gap between, and produced a chart four times wider than it needed
   *  to be. Two ideas, two union-finds. */
  componentOf: Map<string, string>
  /** Components whose layering could not be resolved because the data holds a
   *  cycle. Zero on healthy data; non-zero means someone is their own
   *  ancestor. */
  cyclicComponents: number
}

function partnersOf(u: TreeUnion): string[] {
  return [u.partnerAId, u.partnerBId].filter((id): id is string => id !== null)
}

export function assignGenerations(
  personIds: string[], unions: TreeUnion[],
): Generations {
  // A disjoint-set over `personIds`, used twice below for two different
  // groupings: couples, and whole connected families.
  const makeSets = () => {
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
    return { parent, find, merge }
  }

  // ---- 1. Couples, for layering. Partners only: a couple is one generation
  // by definition, and merging anything else here would flatten the tree.
  const { parent, find, merge } = makeSets()
  for (const u of unions) {
    const ps = partnersOf(u).filter((id) => parent.has(id))
    for (let i = 1; i < ps.length; i++) merge(ps[0], ps[i])
  }

  // ---- 1b. Connected families, for placement. Partner AND parent-child links,
  // so a whole lineage is one family rather than one household per couple.
  const family = makeSets()
  for (const u of unions) {
    const ps = partnersOf(u).filter((id) => family.parent.has(id))
    for (let i = 1; i < ps.length; i++) family.merge(ps[0], ps[i])
    for (const childId of u.childIds) {
      if (!family.parent.has(childId)) continue
      if (ps.length > 0) family.merge(ps[0], childId)
    }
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
  //
  // Sorted seeding and sorted edge iteration keep the output identical run to
  // run, which the chart depends on: an unstable order would redraw the family
  // differently on every visit.
  const layer = new Map<string, number>()
  const queue: string[] = [...comps].filter((c) => (indegree.get(c) ?? 0) === 0).sort()
  for (const c of queue) layer.set(c, 0)

  const remaining = new Map(indegree)
  const dequeued = new Set<string>()
  let head = 0
  while (head < queue.length) {
    const c = queue[head++]
    dequeued.add(c)
    for (const next of [...(edges.get(c) ?? [])].sort()) {
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(c) as number) + 1))
      const left = (remaining.get(next) as number) - 1
      remaining.set(next, left)
      if (left === 0) queue.push(next)
    }
  }

  // Anything never dequeued sits in a cycle. Park it below everything that did
  // resolve, so the page still draws instead of throwing. A membership Set,
  // not queue.includes — that would make this quadratic on a large tree.
  const unresolved = [...comps].filter((c) => !dequeued.has(c)).sort()
  const deepest = layer.size > 0 ? Math.max(...layer.values()) : 0
  for (const c of unresolved) layer.set(c, deepest + 1)

  const byPerson = new Map<string, number>()
  const componentOf = new Map<string, string>()
  for (const id of personIds) {
    byPerson.set(id, layer.get(find(id)) ?? 0)
    componentOf.set(id, family.find(id))
  }

  return { byPerson, componentOf, cyclicComponents: unresolved.length }
}
