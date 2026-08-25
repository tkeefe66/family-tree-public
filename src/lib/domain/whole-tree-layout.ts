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
 * built around four fixed bands with known meanings and one person at the
 * centre; this one has as many generations as the data holds, no privileged
 * person, and disconnected families to place side by side. Merging them would
 * put two sets of assumptions in one function, and the focus view is the app's
 * most-used screen — it should not carry that risk.
 *
 * What IS shared is everything visible: the card size, the gaps, and the
 * LaidOutPerson / LaidOutUnion types, so both layouts draw through one renderer
 * and cannot drift apart.
 */

/** Horizontal gap between two unrelated families. Wider than H_GAP so the break
 *  reads as "different family", not "distant cousin". */
const COMPONENT_GAP = CARD_W * 2

export function layoutWholeTree(
  graph: FamilyGraph, focusId: string | null,
): TreeLayout {
  const personIds = Object.keys(graph.people).sort()
  const gens = assignGenerations(personIds, graph.unions)
  const generationOf = (id: string) => gens.byPerson.get(id) ?? 0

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

  const byComponent = new Map<string, string[]>()
  for (const id of personIds) {
    const c = gens.componentOf.get(id) as string
    const list = byComponent.get(c) ?? []
    list.push(id)
    byComponent.set(c, list)
  }

  // ---- Placement: recursive, each family reserving its own span.
  //
  // Two earlier attempts assigned x by walking order and then fixed up the
  // result — centre each couple over their children, push neighbours aside to
  // make room. Those two passes feed each other: centring moves a couple right,
  // the collision pass moves their neighbours right to match, which moves the
  // next couple's children, and so on. On a 29-person tree it produced a chart
  // 13,788 units wide — roughly 475 per person, for a card 176 wide.
  //
  // A family's span has to be reserved before its parents are positioned, not
  // negotiated afterwards. So: place a couple's children first, learn the span
  // they occupy, then centre the couple over exactly that. Nothing outside the
  // span ever has to move, and the width comes out proportional to the number
  // of leaves rather than to the number of fix-up rounds.
  type Span = { ids: string[]; left: number; right: number }

  const shift = (span: Span, dx: number) => {
    for (const id of span.ids) x.set(id, (x.get(id) as number) + dx)
    span.left += dx
    span.right += dx
  }

  const placed = new Set<string>()

  // A person's own parent union, if recorded — the reverse of
  // unionsByParent, and the thing that makes climbing from the reader's own
  // card possible. Built once, up front, rather than searched for on demand.
  const parentUnionOf = new Map<string, TreeUnion>()
  for (const u of graph.unions) {
    for (const c of u.childIds) {
      if (!parentUnionOf.has(c)) parentUnionOf.set(c, u)
    }
  }

  const placeFamily = (rootId: string, startX: number): Span => {
    // The people sharing this row: the root, plus any partner not already
    // drawn elsewhere. A partner already placed belongs to another family's
    // span and must not be dragged into this one.
    const ownUnions = unionsByParent.get(rootId) ?? []
    const members = [rootId]
    placed.add(rootId)
    for (const u of ownUnions) {
      for (const p of [u.partnerAId, u.partnerBId]) {
        if (p !== null && p !== rootId && !placed.has(p)) {
          placed.add(p)
          members.push(p)
        }
      }
    }

    // Children first, left to right, each reserving its own span.
    let cx = startX
    const childSpans: Span[] = []
    for (const u of ownUnions) {
      for (const c of u.childIds) {
        if (placed.has(c) || !gens.byPerson.has(c)) continue
        const span = placeFamily(c, cx)
        childSpans.push(span)
        cx = span.right + H_GAP
      }
    }

    const membersWidth = members.length * CARD_W + (members.length - 1) * BAR_GAP
    let membersLeft = startX

    if (childSpans.length > 0) {
      const childLeft = Math.min(...childSpans.map((s) => s.left))
      const childRight = Math.max(...childSpans.map((s) => s.right))
      membersLeft = (childLeft + childRight) / 2 - membersWidth / 2
      // A couple wider than the family below them would otherwise start left of
      // their own allotted space and collide with the family before them. Move
      // the children right instead — they have already been placed, and their
      // spans know which cards to take with them.
      if (membersLeft < startX) {
        const dx = startX - membersLeft
        for (const span of childSpans) shift(span, dx)
        membersLeft = startX
      }
    }

    members.forEach((m, i) => x.set(m, membersLeft + i * (CARD_W + BAR_GAP)))

    return {
      ids: [...members, ...childSpans.flatMap((s) => s.ids)],
      left: Math.min(membersLeft, ...childSpans.map((s) => s.left)),
      right: Math.max(membersLeft + membersWidth, ...childSpans.map((s) => s.right)),
    }
  }

  // ---- Climbing from the reader's own card ------------------------------
  //
  // Without a focus, there is no "whose tree is this" — the loop below picks
  // whichever ancestor has no recorded parents as an arbitrary root and lays
  // the whole component out left to right in ID order. That is how a bridge
  // person (someone who married into the family this walk reaches from a
  // different root) gets "claimed" by whichever side the walk visits first:
  // the OTHER side's ancestors then centre over only their own remaining
  // children, disconnected from where the bridge person actually landed —
  // which is how Diana Keefe's own parents ended up nowhere near her.
  //
  // With a focus, this climbs from their card instead: place the reader,
  // fan their siblings sideways, then climb to their parents and repeat —
  // each parent's OWN siblings fan further in whichever direction that
  // parent already sits from the reader, so father's whole line stays left
  // and mother's stays right no matter how many generations it climbs.
  // There is exactly one path up from a fixed point, so there is never a
  // "first" side to race.

  // `id`'s own subtree (spouse, children, grandchildren — the ordinary
  // downward recursion above) placed with its right edge at `rightEdge`.
  // The subtree's width isn't known until placeFamily has already recursed
  // through it, so there is no startX that lands its far edge on a chosen
  // point without measuring first and shifting the result into place.
  const placeFamilyEndingAt = (id: string, rightEdge: number): Span => {
    const span = placeFamily(id, 0)
    shift(span, rightEdge - span.right)
    return span
  }

  // Fans `personId`'s siblings outward from their own (already-placed)
  // position in the given direction, then places personId's own parents
  // centred over the combined span and climbs again from each of them.
  // `direction` only ever describes which way a SIBLING fan grows — a
  // person's own parents always straddle their combined children
  // symmetrically, the same rule placeFamily already uses for descendants.
  // One parent then continues climbing in this same direction, the other
  // splits off to climb the opposite way, so the fan widens generation by
  // generation instead of the two sides ever re-merging.
  const climbFrom = (personId: string, direction: -1 | 1): void => {
    const pu = parentUnionOf.get(personId)
    if (!pu) return

    let edge = direction === -1 ? (x.get(personId) as number) : (x.get(personId) as number) + CARD_W
    const siblingSpans: Span[] = []
    for (const sib of pu.childIds) {
      if (sib === personId || placed.has(sib) || !gens.byPerson.has(sib)) continue
      const span = direction === -1
        ? placeFamilyEndingAt(sib, edge - H_GAP)
        : placeFamily(sib, edge + H_GAP)
      edge = direction === -1 ? span.left : span.right
      siblingSpans.push(span)
    }

    const left = Math.min(x.get(personId) as number, ...siblingSpans.map((s) => s.left))
    const right = Math.max((x.get(personId) as number) + CARD_W, ...siblingSpans.map((s) => s.right))
    const center = (left + right) / 2

    const parents = [pu.partnerAId, pu.partnerBId]
      .filter((p): p is string => p !== null && !placed.has(p))
    if (parents.length === 1) {
      placed.add(parents[0])
      x.set(parents[0], center - CARD_W / 2)
      climbFrom(parents[0], direction)
    } else if (parents.length === 2) {
      const [a, b] = parents
      placed.add(a)
      placed.add(b)
      const width = 2 * CARD_W + BAR_GAP
      x.set(a, center - width / 2)
      x.set(b, center - width / 2 + CARD_W + BAR_GAP)
      climbFrom(a, -1)
      climbFrom(b, 1)
    }
  }

  let cursor = 0
  let leftCursor = 0
  let rightCursor = 0
  let leftUsed = 0
  let rightUsed = 0
  let balancing = false

  if (focusId !== null && gens.byPerson.has(focusId)) {
    const focusSpan = placeFamily(focusId, 0)
    // The reader's own siblings fan rightward like any other sibling group —
    // there is no "other side" to split away from at their own generation,
    // only above it, once their parents are known.
    let edge = focusSpan.right
    const focusGenSpans = [focusSpan]
    const focusUnion = parentUnionOf.get(focusId)
    if (focusUnion) {
      for (const sib of focusUnion.childIds) {
        if (sib === focusId || placed.has(sib) || !gens.byPerson.has(sib)) continue
        const span = placeFamily(sib, edge + H_GAP)
        edge = span.right
        focusGenSpans.push(span)
      }
      const left = Math.min(...focusGenSpans.map((s) => s.left))
      const right = Math.max(...focusGenSpans.map((s) => s.right))
      const center = (left + right) / 2
      const parents = [focusUnion.partnerAId, focusUnion.partnerBId]
        .filter((p): p is string => p !== null && !placed.has(p))
      if (parents.length === 1) {
        placed.add(parents[0])
        x.set(parents[0], center - CARD_W / 2)
        climbFrom(parents[0], 1)
      } else if (parents.length === 2) {
        const [a, b] = parents
        placed.add(a)
        placed.add(b)
        const width = 2 * CARD_W + BAR_GAP
        x.set(a, center - width / 2)
        x.set(b, center - width / 2 + CARD_W + BAR_GAP)
        climbFrom(a, -1)
        climbFrom(b, 1)
      }
    }
    const spineXs = [...placed].map((id) => x.get(id) as number)
    rightCursor = Math.max(...spineXs.map((px) => px + CARD_W)) + COMPONENT_GAP
    leftCursor = Math.min(...spineXs) - COMPONENT_GAP
    balancing = true
  }

  // Places a component's own roots (and anyone the walk missed — reachable
  // only through a union whose partners all sit outside this component, which
  // union-find should make impossible, but placing them anyway beats silently
  // dropping a card from a view whose entire promise is that it shows
  // everyone) at a throwaway baseline of 0, purely to measure the width it
  // needs before deciding which side of the focus it belongs on.
  const buildComponent = (members: string[]): Span => {
    const topGen = Math.min(...members.map(generationOf))
    let right = 0
    const spans: Span[] = []
    for (const root of members.filter((id) => generationOf(id) === topGen)) {
      if (placed.has(root)) continue
      const span = placeFamily(root, right)
      right = span.right + H_GAP
      spans.push(span)
    }
    for (const id of members) {
      if (placed.has(id)) continue
      const span = placeFamily(id, right)
      right = span.right + H_GAP
      spans.push(span)
    }
    return {
      ids: spans.flatMap((s) => s.ids),
      left: spans.length ? Math.min(...spans.map((s) => s.left)) : 0,
      right: spans.length ? Math.max(...spans.map((s) => s.right)) : 0,
    }
  }

  // Unrelated components (balancing path only) are measured here but not
  // positioned yet — see below for why the assignment needs a second pass.
  const unrelated: Span[] = []

  for (const comp of [...byComponent.keys()].sort()) {
    const members = (byComponent.get(comp) as string[]).slice().sort()
    if (members.every((id) => placed.has(id))) continue

    if (!balancing) {
      const topGen = Math.min(...members.map(generationOf))
      let right = cursor
      for (const root of members.filter((id) => generationOf(id) === topGen)) {
        if (placed.has(root)) continue
        const span = placeFamily(root, right)
        right = span.right + H_GAP
      }
      for (const id of members) {
        if (placed.has(id)) continue
        const span = placeFamily(id, right)
        right = span.right + H_GAP
      }
      cursor = Math.max(right, cursor + CARD_W) + COMPONENT_GAP
      continue
    }

    const built = buildComponent(members)
    if (built.ids.length > 0) unrelated.push(built)
  }

  // Focus's own line is already placed and balanced; everyone gathered above
  // is unrelated to it by blood — an in-law family, a cousin joined by
  // marriage. Assigning each to whichever side currently carries less width
  // keeps both sides close — but that guarantee (never more than one
  // branch's width apart) only holds if the biggest branches go first: two
  // large branches can both land on the same side before either running
  // total reflects the other, if a small one is assigned in between.
  unrelated.sort((a, b) => (b.right - b.left) - (a.right - a.left))
  for (const built of unrelated) {
    const width = built.right - built.left
    if (leftUsed <= rightUsed) {
      const dx = leftCursor - built.right
      for (const id of built.ids) x.set(id, (x.get(id) as number) + dx)
      leftCursor -= width + COMPONENT_GAP
      leftUsed += width + COMPONENT_GAP
    } else {
      const dx = rightCursor - built.left
      for (const id of built.ids) x.set(id, (x.get(id) as number) + dx)
      rightCursor += width + COMPONENT_GAP
      rightUsed += width + COMPONENT_GAP
    }
  }

  // Safety net, not a layout step: the recursion above reserves spans so rows
  // should already be clear. This catches the DAG cases it cannot — a person
  // pulled up a generation by marriage, landing in a row they were not
  // budgeted for.
  const rows = new Map<number, string[]>()
  for (const id of personIds) {
    const g = generationOf(id)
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
    band: generationOf(id),
    x: x.get(id) as number,
    y: generationOf(id) * (CARD_H + BAND_GAP),
    isFocus: id === focusId,
  }))

  const minX = people.length ? Math.min(...people.map((p) => p.x)) : 0
  for (const p of people) p.x -= minX
  for (const [id, px] of x) x.set(id, px - minX)

  const unions: LaidOutUnion[] = graph.unions.map((u) => {
    const partnerIds = [u.partnerAId, u.partnerBId]
      .filter((id): id is string => id !== null && x.has(id))
    const partnerXs = partnerIds.map((id) => x.get(id) as number)
    const band = partnerIds.length > 0 ? generationOf(partnerIds[0]) : 0
    const y = band * (CARD_H + BAND_GAP)

    const bar = partnerXs.length >= 2
      ? { x1: Math.min(...partnerXs) + CARD_W, x2: Math.max(...partnerXs), y: y + CARD_H / 2 }
      : null
    // No visible partner means no couple node. Defaulting the x to 0 here is
    // what stranded a dot in the chart's top-left corner, trailing a line down
    // to children several generations away.
    const junction = partnerXs.length === 0 ? null : {
      x: bar ? (bar.x1 + bar.x2) / 2 : partnerXs[0] + CARD_W / 2,
      y: y + CARD_H / 2,
    }

    const stubs = u.childIds
      .filter((id) => x.has(id))
      .map((id) => ({
        personId: id,
        x: (x.get(id) as number) + CARD_W / 2,
        yTop: generationOf(id) * (CARD_H + BAND_GAP),
      }))

    // The bar spans the children AND the junction, so the drop stays vertical
    // even when the couple could not be centred over them. Same rule, and same
    // reason, as the focus layout.
    const needsBar = stubs.length > 1
      || (stubs.length === 1 && junction !== null && stubs[0].x !== junction.x)
    const anchors = junction === null ? [] : [junction.x]
    const siblingBar = needsBar
      ? {
          x1: Math.min(...anchors, ...stubs.map((s) => s.x)),
          x2: Math.max(...anchors, ...stubs.map((s) => s.x)),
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
