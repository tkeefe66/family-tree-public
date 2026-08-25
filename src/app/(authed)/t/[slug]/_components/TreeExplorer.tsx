'use client'

import { useCallback, useRef, useState } from 'react'
import Link from 'next/link'
import { addRelativePath, personDetailsPath, personInvitePath, personPath } from '@/lib/paths'
import { TreeViewport } from './TreeViewport'
import styles from './TreeExplorer.module.css'

/*
 * Selection and actions for the whole-tree chart.
 *
 * Clicking a card used to navigate, which meant every glance at a relative cost
 * a page load — the delay that made the chart feel slow to move around in.
 * Here a click only SELECTS, instantly, and every destination becomes a
 * deliberate second choice from the panel. Nothing loads until you ask for it.
 *
 * The cards stay real <a> elements and this intercepts their clicks, rather
 * than the chart rendering buttons. That keeps the whole thing working with
 * JavaScript off — no island, no interception, and the links simply navigate as
 * they always did. It also means Tab and Enter still reach every person, and
 * Enter fires a click, so the keyboard selects exactly like the mouse.
 *
 * Union links are deliberately NOT intercepted: the panel has nothing to say
 * about a relationship, so those keep navigating to the union page.
 */

export type PanelPerson = { id: string; displayName: string; lifespan: string }

// Spouse and partner are separate actions on purpose: choosing one is how the
// relationship type gets recorded, so there is no dropdown to skip.
const RELATIONS = [
  { slug: 'parent', label: 'Add parent' },
  { slug: 'spouse', label: 'Add spouse' },
  { slug: 'partner', label: 'Add partner' },
  { slug: 'child', label: 'Add child' },
  { slug: 'sibling', label: 'Add sibling' },
] as const

export function TreeExplorer({
  people, children, minScale, slug,
}: {
  /** Only what the panel shows. The chart already has the full graph; sending
   *  it across the client boundary again would be a second copy to keep in
   *  step. */
  people: Record<string, PanelPerson>
  children: React.ReactNode
  minScale?: number
  /** A client component cannot read route params of its own, so the page
   *  rendering this hands the slug down — needed both for the panel's own
   *  links and for matching hrefs on the server-rendered chart passed in as
   *  `children` (see markSelected/onClick below). */
  slug: string
}) {
  const [selected, setSelected] = useState<PanelPerson | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // The chart's person cards are real <a href={personPath(slug, id)}> links
  // (TreeChart.tsx), not data-* hooks, so finding and matching them here is
  // CSS-selector text, not a navigable destination — personPath(slug, id)
  // itself is no help without an id to pass it. What this needs is the
  // constant PREFIX every such href shares, and personPath already knows it:
  // calling it with an empty id collapses seg('') to '' and returns exactly
  // `/t/<slug>/person/` (the trailing slash lands right where the id would
  // start). That keeps the prefix derived from the one function that owns the
  // shape of a person URL, instead of a second hand-written `/t/${slug}/person/`
  // that could drift from it.
  const personHrefPrefix = personPath(slug, '')

  /** Marks the chosen card in the chart itself. Done to the DOM rather than by
   * re-rendering: the chart is server-rendered markup passed through as
   * children, so there is no React tree here to hand a prop to. */
  const markSelected = useCallback((id: string | null) => {
    const root = rootRef.current
    if (!root) return
    root.querySelectorAll<HTMLAnchorElement>(`a[href^="${personHrefPrefix}"]`).forEach((a) => {
      const isIt = id !== null && a.getAttribute('href') === personPath(slug, id)
      a.classList.toggle(styles.selectedCard, isIt)
      if (isIt) a.setAttribute('aria-current', 'true')
      else a.removeAttribute('aria-current')
    })
  }, [personHrefPrefix, slug])

  const onClick = (e: React.MouseEvent) => {
    const link = (e.target as HTMLElement).closest?.(`a[href^="${personHrefPrefix}"]`)
    if (!link) return
    // Modifier clicks are the browser's to handle — someone asking for a new
    // tab means it, and swallowing that would be worse than the page load.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return

    const href = link.getAttribute('href') as string
    // Only a bare person link. /t/<slug>/person/x/details and
    // /t/<slug>/person/x/add/... are real destinations and must keep working.
    const id = href.slice(personHrefPrefix.length)
    if (id.includes('/')) return

    // Capture phase, and stopPropagation: the cards are next/link anchors,
    // which handle their own click and push the route. A handler on this
    // wrapper in the bubble phase runs AFTER that, so preventDefault would
    // arrive too late to stop a navigation already under way.
    e.preventDefault()
    e.stopPropagation()
    setSelected(people[id] ?? null)
    markSelected(people[id] ? id : null)
  }

  return (
    <div className={styles.layout}>
      <div ref={rootRef} className={styles.chart} onClickCapture={onClick}>
        <TreeViewport minScale={minScale}>{children}</TreeViewport>
      </div>

      <aside className={styles.panel} aria-label="Selected person">
        {/* Polite, not assertive: choosing a person is the reader's own action,
            so this confirms it rather than interrupting them. */}
        <div aria-live="polite">
          {selected ? (
            <>
              <h2 className={styles.name}>{selected.displayName}</h2>
              {selected.lifespan && <p className={styles.dates}>{selected.lifespan}</p>}
            </>
          ) : (
            <p className={styles.hint}>
              Choose anyone in the tree to see their record and add relatives.
            </p>
          )}
        </div>

        {selected && (
          <div className={styles.actions}>
            <Link className={styles.primary} href={personPath(slug, selected.id)}>
              Open their tree
            </Link>
            <Link className={styles.action} href={personDetailsPath(slug, selected.id)}>
              Full record &amp; history
            </Link>
            {/* Above "Add a relative", not inside it: inviting someone is not
                adding a person to the tree — the person already exists, and
                this hands them the account. It was previously reachable only
                from /person/[id], one click further in, which is why nobody
                found it. */}
            <Link className={styles.action} href={personInvitePath(slug, selected.id)}>
              Invite them to the tree
            </Link>
            <p className={styles.group}>Add a relative</p>
            <div className={styles.relatives}>
              {RELATIONS.map((r) => (
                <Link
                  key={r.slug}
                  className={styles.relativeAction}
                  href={addRelativePath(slug, selected.id, r.slug)}
                >
                  {r.label}
                </Link>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  )
}
