import type { TreeGraph, TreeUnion } from '@/lib/db/queries/profile'
import type { UnionStatus } from './marital-status'

/*
 * Turns a TreeGraph into coordinates for the focus page's chart.
 *
 * Pure on purpose: no DOM, no measurement, no React. The layout this replaced
 * lived entirely in CSS and could not be tested at all; this one is a function
 * over data, and tests/tree-layout.test.ts asserts the properties that
 * actually matter — no card overlaps another, every stub lands on its sibling
 * bar, one person is drawn once.
 *
 * Positions are assigned BOTTOM-UP. Band 2 (the focus person, their siblings
 * and their partners) is placed first because it is the widest constraint;
 * band 3 children hang under their unions' junctions; then ancestors are
 * centred over the children they produced, band 1 and then band 0. That is
 * also how a printed ancestor chart is drawn, and it means each person has
 * exactly one authority deciding their x.
 *
 * The graph is a DAG, not a tree — a cousin marriage makes two parents share a
 * grandparent union — so lines cross where the family genuinely crosses. No
 * edge routing is attempted: a crossing line IS the cousin marriage.
 */

// Abstract units, 1:1 with CSS px at scale 1. The card box is fixed because
// coordinate maths has to know it before anything renders. CARD_W/CARD_H grew
// from 176x88 to fit the 60px photo/initials slot beside the name.
// PersonCardTile.module.css's .fixed rule repeats these two numbers and must
// stay in step with them.
export const CARD_W = 208
export const CARD_H = 92
export const H_GAP = 24     // between adjacent cards in a band
export const BAND_GAP = 112 // vertical, leaving room for the drop and sibling bar

// The marriage bar's span. Wide enough to be read as a bar with a node on it
// and to hold the wedding caption between the two cards — at the 48px this
// started as, the caption spilled over both partners and the bar itself was
// barely visible. It is the one gap that is deliberately generous: a couple is
// the one relationship this chart states with a symbol rather than a line.
export const BAR_GAP = 168
/** Caption width inside BAR_GAP. Longer text truncates with a title. */
export const BAR_LABEL_W = 152

/** A generation row. The focus view only ever emits 0–3; the whole-tree view
 * emits as many as the family has, which is why this is not a union of four
 * literals. */
export type Band = number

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
  /** null when NO partner is visible. Both parents soft-deleted leaves a union
   *  with children and nobody to draw, and inventing a node for it put a dot in
   *  the corner of the chart with a line running to children several
   *  generations below. The children are still siblings and are still joined;
   *  there is simply no couple above them. */
  junction: { x: number; y: number } | null
  /** null with 0 or 1 children: the drop reaches the child directly, and a bar
   *  would be a zero-width artefact sitting on top of it. */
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
  /** Non-zero only when the data holds a cycle — see assignGenerations. The
   *  focus view never sets it. */
  cyclicComponents?: number
}

const bandY = (band: Band) => band * (CARD_H + BAND_GAP)

/** Which of a union's two positional slots actually hold someone. */
function partnerIds(u: TreeUnion): string[] {
  return [u.partnerAId, u.partnerBId].filter((id): id is string => id !== null)
}

export function layoutTree(graph: TreeGraph): TreeLayout {
  const x = new Map<string, number>()
  const band = new Map<string, Band>()
  const known = (id: string) => graph.people[id] !== undefined

  // ---- Bands 2 and 3: the focus person, their siblings, partners, children.
  //
  // A person with no recorded parents has no parent union, and so is not in
  // anyone's childIds — they still have to appear in their own tree.
  const siblingIds = graph.parentUnions.flatMap((u) => u.childIds).filter(known)
  const band2Order = siblingIds.length > 0
    ? [...new Set(siblingIds)]
    : [graph.focusId]

  let cursor = 0
  let childCursor = 0

  for (const personId of band2Order) {
    if (personId !== graph.focusId) {
      x.set(personId, cursor)
      band.set(personId, 2)
      cursor += CARD_W + H_GAP
      continue
    }

    // The focus person's own group: their card, then each partner out to the
    // right, with that union's children laid out underneath. Children drive the
    // width — a union with four children pushes its partner further out than
    // the bar alone would, so the bar ends up centred over them.
    //
    // Partners sit to one side rather than flanking, which keeps the two-union
    // case (the common one) crossing-free and keeps this a single left-to-right
    // sweep. A third partner and beyond may have its bar cross an intervening
    // card; that is inside the crossings this layout accepts.
    x.set(personId, cursor)
    band.set(personId, 2)
    let groupCursor = cursor + CARD_W + BAR_GAP
    childCursor = Math.max(childCursor, cursor)

    const focusX = cursor
    for (const u of graph.focusUnions) {
      const partnerId = partnerIds(u).find((id) => id !== graph.focusId && known(id)) ?? null
      const kids = u.childIds.filter(known)
      const kidsWidth = kids.length > 0
        ? kids.length * CARD_W + (kids.length - 1) * H_GAP
        : 0

      // The junction is the midpoint of the bar, so where the partner sits
      // decides where the children hang. Solve it in that direction rather
      // than placing children first and hoping the bar lands over them: the
      // drop has to leave the junction vertically, and a drop that slants is
      // the whole defect this chart exists to fix.
      // With no partner recorded there is no bar and the junction sits under
      // the focus card itself, so it cannot be moved to follow the children.
      // layOutUnion widens the sibling bar to reach the drop in that case.
      const junctionFor = (px: number) => (partnerId !== null
        ? (focusX + CARD_W + px) / 2
        : focusX + CARD_W / 2)

      let partnerX = groupCursor
      let kidsStart = junctionFor(partnerX) - kidsWidth / 2

      // Children that would land on the previous union's children push the
      // whole group right — partner included, so the bar follows them out.
      if (kids.length > 0 && kidsStart < childCursor) {
        const wantJunction = childCursor + kidsWidth / 2
        partnerX = Math.max(groupCursor, 2 * wantJunction - focusX - CARD_W)
        kidsStart = Math.max(childCursor, junctionFor(partnerX) - kidsWidth / 2)
      }

      kids.forEach((id, i) => {
        x.set(id, kidsStart + i * (CARD_W + H_GAP))
        band.set(id, 3)
      })
      if (kids.length > 0) childCursor = kidsStart + kidsWidth + H_GAP

      if (partnerId !== null) {
        x.set(partnerId, partnerX)
        band.set(partnerId, 2)
        groupCursor = partnerX + CARD_W + BAR_GAP
      }
    }
    cursor = Math.max(groupCursor - BAR_GAP, cursor + CARD_W) + H_GAP
  }

  // ---- Bands 1 and 0: ancestors, centred over the children they produced.
  placeAncestorBand(graph.parentUnions, 1, x, band, known)
  placeAncestorBand(graph.grandparentUnions, 0, x, band, known)

  // ---- Assemble, normalising the origin to (0, 0).
  //
  // Both axes. Y matters as much as X: someone with no recorded grandparents
  // has nothing in band 0, and without this the chart opens with two empty
  // generations of dead space above them.
  const people: LaidOutPerson[] = [...x.entries()]
    .filter(([id]) => known(id))
    .map(([personId, px]) => ({
      personId,
      band: band.get(personId) ?? 2,
      x: px,
      y: bandY(band.get(personId) ?? 2),
      isFocus: personId === graph.focusId,
    }))

  const minX = people.length ? Math.min(...people.map((p) => p.x)) : 0
  const minY = people.length ? Math.min(...people.map((p) => p.y)) : 0
  for (const p of people) { p.x -= minX; p.y -= minY }
  for (const [id, px] of x) x.set(id, px - minX)

  const unions = [
    ...graph.grandparentUnions.map((u) => layOutUnion(u, 0, x, known, minY)),
    ...graph.parentUnions.map((u) => layOutUnion(u, 1, x, known, minY)),
    ...graph.focusUnions.map((u) => layOutUnion(u, 2, x, known, minY)),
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

/** Ancestors are positioned by what they produced, never the other way round:
 * a couple's bar sits centred over their children, and the two partners
 * straddle that centre. A left-to-right pass then pushes any overlap right,
 * which happens when two unions' children sit close together. */
function placeAncestorBand(
  unions: TreeUnion[],
  b: Band,
  x: Map<string, number>,
  band: Map<string, Band>,
  known: (id: string) => boolean,
): void {
  const placed: { id: string; x: number }[] = []

  for (const u of unions) {
    const kidXs = u.childIds.map((id) => x.get(id)).filter((v): v is number => v !== undefined)
    const centre = kidXs.length > 0
      ? (Math.min(...kidXs) + Math.max(...kidXs) + CARD_W) / 2
      : 0
    const ids = partnerIds(u).filter(known)
    if (ids.length >= 2) {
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
    // authority per person, and the first union to claim them wins. This is
    // what stops a cousin marriage — where one couple produced both parents —
    // from drawing its grandparents twice in two different places.
    if (x.has(slot.id)) {
      limit = Math.max(limit, x.get(slot.id)! + CARD_W + H_GAP)
      continue
    }
    const px = Math.max(slot.x, limit)
    x.set(slot.id, px)
    band.set(slot.id, b)
    limit = px + CARD_W + H_GAP
  }
}

function layOutUnion(
  u: TreeUnion, b: Band, x: Map<string, number>, known: (id: string) => boolean, yOffset: number,
): LaidOutUnion {
  const xs = partnerIds(u).filter(known)
    .map((id) => x.get(id))
    .filter((v): v is number => v !== undefined)
  // Same normalisation the people got, so wires and cards stay in one space.
  const bandY = (n: Band) => n * (CARD_H + BAND_GAP) - yOffset
  const y = bandY(b)

  const bar = xs.length >= 2
    ? { x1: Math.min(...xs) + CARD_W, x2: Math.max(...xs), y: y + CARD_H / 2 }
    : null
  const junction = xs.length === 0 ? null : {
    x: bar ? (bar.x1 + bar.x2) / 2 : xs[0] + CARD_W / 2,
    y: y + CARD_H / 2,
  }

  const stubs = u.childIds
    .filter((id) => known(id) && x.has(id))
    .map((id) => ({ personId: id, x: (x.get(id) as number) + CARD_W / 2, yTop: bandY(b + 1) }))

  // The bar spans the children AND the junction. Including the junction is
  // what keeps the drop vertical when the couple could not be centred over
  // their children — a single recorded parent, whose junction is pinned under
  // their own card, or an ancestor couple shifted right by a collision. The
  // alternative is a slanting drop, which is exactly the ambiguity a drawn
  // chart is supposed to remove.
  const needsBar = stubs.length > 1
    || (stubs.length === 1 && junction !== null && stubs[0].x !== junction.x)
  const anchors = junction === null ? [] : [junction.x]
  const siblingBar = needsBar
    ? {
        x1: Math.min(...anchors, ...stubs.map((s) => s.x)),
        x2: Math.max(...anchors, ...stubs.map((s) => s.x)),
        y: bandY(b + 1) - BAND_GAP / 2,
      }
    : null

  return { unionId: u.unionId, status: u.status, band: b, bar, junction, siblingBar, childStubs: stubs }
}

// ---- viewport framing ----
//
// Kept here, as a pure function, rather than inside TreeViewport: it is the one
// piece of the island with a decision in it, and the branch that matters most —
// what happens when the tree is too big to fit — is the branch a real fixture
// never reaches, so it can only be covered by calling it directly.

export const MIN_SCALE = 0.4
export const MAX_SCALE = 1.5
/** Breathing room between the chart's edge and the viewport's, in screen px. */
const FRAME_PAD = 32

export type Frame = { scale: number; offset: { x: number; y: number } }

/** Where the viewport should sit when the chart first appears, and when the
 * reader asks for it back.
 *
 * Frames the whole family, which is what someone opening a family tree came to
 * see — scaled to fit both axes, and never magnified past 1:1, so a couple with
 * one child does not fill the screen with three enormous cards.
 *
 * When the tree cannot fit even at MIN_SCALE the fit is abandoned rather than
 * honoured: shrinking further would take the names below the point of being
 * readable, and a chart you cannot read is not a view of anything. The fallback
 * centres on the focus person instead — with a tree that large, being somewhere
 * identifiable beats seeing an illegible whole. */
export function computeFrame(
  chart: { width: number; height: number; anchor: { x: number; y: number } },
  viewport: { width: number; height: number },
  /** How far out this chart may zoom. The focused view holds 0.4 to keep names
   *  readable in a small bounded picture. The whole-tree view passes something
   *  lower on purpose: at family scale the fitted view is the shape of the
   *  family, and you zoom in to read it. */
  minScale: number = MIN_SCALE,
): Frame {
  const fit = Math.min(
    1,
    (viewport.width - FRAME_PAD * 2) / chart.width,
    (viewport.height - FRAME_PAD * 2) / chart.height,
  )

  if (fit >= minScale) {
    // Bias toward the focus person rather than the bounding box's geometric
    // centre. A lopsided tree (a long line of siblings on one side, say) still
    // gets a bounding box whose centre has nothing to do with where the
    // reader's own card sits — naive box-centring can leave it pinned against
    // an edge. `fit` guarantees at least FRAME_PAD*2 of slack on each axis (it
    // is bounded by both ratios that already subtract FRAME_PAD*2), so the
    // clamp below always has room: the focus person moves as close to centre
    // as it can get WITHOUT ever uncovering blank space past FRAME_PAD or
    // cropping any part of the tree out of view.
    const scaledW = chart.width * fit
    const scaledH = chart.height * fit
    const idealX = viewport.width / 2 - chart.anchor.x * fit
    const idealY = viewport.height / 2 - chart.anchor.y * fit
    return {
      scale: fit,
      offset: {
        x: Math.min(viewport.width - scaledW - FRAME_PAD, Math.max(FRAME_PAD, idealX)),
        y: Math.min(viewport.height - scaledH - FRAME_PAD, Math.max(FRAME_PAD, idealY)),
      },
    }
  }

  // Fallback, per axis. The two axes rarely fail together — a family gets wide
  // long before it gets tall — and centring on the focus person along an axis
  // where the whole chart already fits just pushes it into a corner and leaves
  // a screenful of empty paper. So: centre the chart on any axis it fits, and
  // centre the focus person only on the axis that overflows.
  const w = chart.width * minScale
  const h = chart.height * minScale
  return {
    scale: minScale,
    offset: {
      x: w <= viewport.width
        ? (viewport.width - w) / 2
        : viewport.width / 2 - chart.anchor.x * minScale,
      y: h <= viewport.height
        ? (viewport.height - h) / 2
        : viewport.height / 2 - chart.anchor.y * minScale,
    },
  }
}
