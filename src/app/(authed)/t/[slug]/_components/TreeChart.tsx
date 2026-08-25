import Link from 'next/link'
import type { PersonCard, TreeUnion } from '@/lib/db/queries/profile'
import { CARD_W, CARD_H, type TreeLayout } from '@/lib/domain/tree-layout'
import type { UnionStatus } from '@/lib/domain/marital-status'
import { PersonCardTile } from '@/app/ui/PersonCardTile'
import { personPath, unionPath } from '@/lib/paths'
import { unionLine } from '../person/labels'
import styles from './TreeChart.module.css'

// A genealogy chart: couples joined by a marriage bar, a drop from each
// marriage to a sibling bar, a stub up to each child.
//
// It draws a layout it is HANDED, and computes none of it. That is what lets
// the focused per-person view and the whole-family view share one renderer —
// they differ entirely in which layout function they call, and not at all in
// how the result is drawn, so the two pictures cannot drift apart.
//
// A server component. Nothing here needs JavaScript; TreeViewport's pan and
// zoom sit on top as an enhancement, never as the thing that makes it work.
//
// Connectors are one <svg>; cards are real <a> elements positioned over it.
// Not <foreignObject>: the cards stay genuine links with genuine text at the
// 18px floor, selectable and reachable by the keyboard.

/** The focus view's four bands have fixed meanings, so they get fixed names.
 *  Exported so the page using that layout supplies the matching labels. */
export const FOCUS_BAND_LABEL = (band: number): string | null =>
  ['Grandparents', 'Parents', 'This generation', 'Children'][band] ?? null

/** The words under a union's bar. Carried alongside the dashed stroke, never
 * instead of it: a line style alone is invisible to a screen reader and to
 * anyone printing in greyscale, and text alone leaves the chart reading as
 * equal partners — which is the complaint this whole screen was rebuilt to
 * answer. */
const STATUS_TEXT: Record<UnionStatus, string | null> = {
  CURRENT: null,
  DIVORCED: 'Divorced',
  WIDOWED: 'Widowed',
  ENDED: 'Former partner',
}

/** Which statuses dash the bar. Deliberately NOT every non-current one.
 *
 * Death ends a life, not a marriage: a widow was married until the end, and
 * genealogy has always drawn that couple joined. Dashing them also destroys the
 * signal in practice — every couple more than a generation back is WIDOWED, so
 * dashing on death makes the whole chart dashed and the distinction worthless
 * exactly where it is meant to be read.
 *
 * Widowhood is still stated, in words, by STATUS_TEXT. What the dash carries is
 * narrower and sharper: this relationship ended while both people were in it. */
const DASHED: Record<UnionStatus, boolean> = {
  CURRENT: false,
  WIDOWED: false,
  DIVORCED: true,
  ENDED: true,
}

export type TreeChartProps = {
  layout: TreeLayout
  people: Record<string, PersonCard>
  unions: TreeUnion[]
  focusId: string | null
  /** Screen-reader label opening each generation row, or null for none. */
  bandLabel: (band: number) => string | null
  /** A server component cannot read route params on its own, so the page
   *  rendering this chart hands its slug down for the person and union links. */
  slug: string
}

export function TreeChart({
  layout, people, unions, focusId, bandLabel, slug,
}: TreeChartProps) {
  const unionById = new Map(unions.map((u) => [u.unionId, u]))

  // Which union produced each person, for the relationship sentence.
  const parentUnionOf = new Map<string, string>()
  for (const u of unions) {
    for (const id of u.childIds) parentUnionOf.set(id, u.unionId)
  }

  // Reading order, not visual order. The cards are absolutely positioned, so
  // DOM order is free — and it is spent on marching band by band, left to
  // right, which is what a screen reader and the Tab key follow.
  const ordered = [...layout.people].sort((a, b) => a.band - b.band || a.x - b.x)

  const nameOf = (id: string | null) => (id ? people[id]?.displayName ?? null : null)

  return (
    <div
      className={styles.canvas}
      style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
      data-anchor-x={layout.anchor.x}
      data-anchor-y={layout.anchor.y}
    >
      {/* Decoration. Every relationship these lines draw is also stated in
          text on the cards below, so there is nothing here to announce. */}
      <svg
        className={styles.wires}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        aria-hidden="true"
        focusable="false"
      >
        {layout.unions.map((u) => {
          const ended = DASHED[u.status]
          const dropTo = u.siblingBar ? u.siblingBar.y : u.childStubs[0]?.yTop
          return (
            <g key={u.unionId}>
              {/* A standing union gets the double bar of a printed chart; one
                  that ended a single dashed stroke. */}
              {u.bar && !ended && (
                <>
                  <line className={styles.wireThin} x1={u.bar.x1} y1={u.bar.y - 2} x2={u.bar.x2} y2={u.bar.y - 2} />
                  <line className={styles.wireThin} x1={u.bar.x1} y1={u.bar.y + 2} x2={u.bar.x2} y2={u.bar.y + 2} />
                </>
              )}
              {u.bar && ended && (
                <line className={styles.wireEnded} x1={u.bar.x1} y1={u.bar.y} x2={u.bar.x2} y2={u.bar.y} />
              )}

              {/* Descent is never "former" — drops, sibling bars and stubs are
                  always solid, whatever became of the couple. */}
              {/* No drop without a couple to drop from — see LaidOutUnion.junction.
                  The sibling bar below still joins the children to each other. */}
              {dropTo !== undefined && u.junction !== null && (
                <line className={styles.wire} x1={u.junction.x} y1={u.junction.y} x2={u.junction.x} y2={dropTo} />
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

      {/* Union junctions. The link to the union page lives here, replacing the
          "With QA Spouse" text link the old rows carried. Rendered as HTML
          rather than inside the SVG so the 44px tap target and the 18px
          caption are real layout instead of scaled geometry. */}
      {layout.unions.map((u) => {
        const source = unionById.get(u.unionId)
        // No couple node, so nothing to anchor a link to. The union is still
        // reachable from any of its children's pages.
        if (!source || u.junction === null) return null

        // A recorded wedding outranks everything else: the partner already has
        // their own card inches away, whereas the wedding appears nowhere else
        // on this page.
        const marriageText = source.marriage
          ? unionLine(source.marriage, null)
          : null

        // "With X" only makes sense on the focus person's own unions, where it
        // reads as THEIR relationship with X. On an ancestor couple's bar it
        // would name one of the two people already sitting either side of it.
        // "With X" reads as the focus person's relationship with X, so it only
        // applies to a union they are actually in. On any other couple's bar it
        // would name one of the two people sitting either side of it. Tested on
        // the data rather than on the band, which only means "this generation"
        // in the focused view.
        const isFocusUnion = focusId !== null
          && (source.partnerAId === focusId || source.partnerBId === focusId)
        const partnerName = isFocusUnion
          ? nameOf([source.partnerAId, source.partnerBId]
              .find((id) => id !== null && id !== focusId) ?? null)
          : null

        const status = isFocusUnion || marriageText === null ? STATUS_TEXT[u.status] : null
        const detail = marriageText ?? (partnerName ? `With ${partnerName}` : null)

        // The status gets its own line rather than being appended to the
        // detail. Joined onto the end it was the first thing the truncation ate
        // — "With Daniel Walsh · Widowed" became "With Daniel Wal…" — which
        // silently deleted the whole signal for a widowed union, whose bar is
        // not dashed and so has nothing else to say it.
        return (
          <Link
            key={u.unionId}
            href={unionPath(slug, u.unionId)}
            className={styles.junction}
            style={{ left: `${u.junction.x}px`, top: `${u.junction.y}px` }}
            // The dot alone carries no name, so the link needs one — an
            // ancestor couple with no recorded wedding renders no caption.
            aria-label={[detail, status].filter(Boolean).join(' · ') || 'Relationship details'}
          >
            <span className={styles.junctionDot} aria-hidden="true" />
            {detail && (
              <span className={styles.junctionLabel} title={detail}>{detail}</span>
            )}
            {status && <span className={styles.junctionStatus}>{status}</span>}
          </Link>
        )
      })}

      {ordered.map((p, i) => {
        const card = people[p.personId]
        if (!card) return null

        const heading = i === 0 || ordered[i - 1].band !== p.band ? bandLabel(p.band) : null
        const source = unionById.get(parentUnionOf.get(p.personId) ?? '')
        const parentNames = source
          ? [source.partnerAId, source.partnerBId].map(nameOf).filter((n): n is string => n !== null)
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
              href={personPath(slug, card.id)}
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
