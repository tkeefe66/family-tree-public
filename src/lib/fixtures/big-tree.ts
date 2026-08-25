import type { FamilyGraph, TreeUnion } from '@/lib/db/queries/profile'

/** A synthetic family of roughly `target` people: a branching tree where every
 * adult pairs off and each couple has three children, plus one late union
 * across two branches so the graph is a genuine DAG rather than a tree — the
 * shape that makes layout hard.
 *
 * In memory only. The database is not involved, which is the point: this exists
 * to measure the layout, and seeding a thousand people through the repos would
 * measure Postgres instead. */
export function buildBigFamilyGraph(target: number): FamilyGraph {
  const people: FamilyGraph['people'] = {}
  const unions: TreeUnion[] = []
  let n = 0
  const add = () => {
    const id = `p${String(n).padStart(5, '0')}`
    people[id] = { id, displayName: `Person ${n}`, lifespan: '', sexAtBirth: 'U' }
    n++
    return id
  }

  let frontier = [add()]
  while (n < target && frontier.length > 0) {
    const nextFrontier: string[] = []
    for (const parent of frontier) {
      if (n >= target) break
      const partner = add()
      const kids = [add(), add(), add()]
      unions.push({
        unionId: `u${unions.length}`, partnerAId: parent, partnerBId: partner,
        marriage: null, type: 'MARRIAGE', status: 'CURRENT', childIds: kids,
      })
      nextFrontier.push(...kids)
    }
    frontier = nextFrontier
  }

  // A cousin marriage, so the graph is a DAG and not merely a tree.
  if (frontier.length >= 2) {
    unions.push({
      unionId: `u${unions.length}`, partnerAId: frontier[0], partnerBId: frontier[1],
      marriage: null, type: 'MARRIAGE', status: 'CURRENT', childIds: [],
    })
  }
  return { people, unions }
}
