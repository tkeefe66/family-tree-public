import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getFamilyGraph } from '@/lib/db/queries/profile'
import { layoutWholeTree } from '@/lib/domain/whole-tree-layout'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { TreeChart } from '../_components/TreeChart'
import { TreeExplorer, type PanelPerson } from '../_components/TreeExplorer'
import styles from './page.module.css'

// The whole family in one chart — every generation the record holds, aunts,
// uncles and cousins included. The per-person page keeps its focused four-band
// window; that view answers "who is this person", and this one answers "where
// does everyone sit".

/** Generation labels for the whole tree, relative to the viewer.
 *
 * "Generation 6" tells a screen-reader user nothing about their own family, so
 * bands are named by their distance from the viewer's own person. With no
 * linked person there is no relationship to describe, and the labels say so
 * plainly rather than inventing one. */
export function bandLabelFor(viewerBand: number | null) {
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

export default async function WholeTreePage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const user = await requireUser()
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  const graph = await withTenant(membership.tenantId, (tx) => getFamilyGraph(tx))

  if (Object.keys(graph.people).length === 0) {
    return (
      <div>
        <PageHeader title={membership.tenantName} />
        <EmptyState
          title="Start your family tree"
          body="Add the first person to begin. Add yourself, or start with someone else — you can connect everyone else in as you go."
        />
      </div>
    )
  }

  // The viewer's own card is emphasised and the view opens on them, so their
  // focused page stays one tap away. A membership whose linked person has since
  // been removed resolves to null rather than anchoring on a missing card.
  const viewerId = membership.linkedPersonId && graph.people[membership.linkedPersonId]
    ? membership.linkedPersonId
    : null

  const layout = layoutWholeTree(graph, viewerId)

  // Only what the panel displays. PersonCard also carries sexAtBirth, which the
  // panel never shows, and this crosses the client boundary — so it is narrowed
  // here rather than shipping the field to a component with no use for it.
  const panelPeople: Record<string, PanelPerson> = Object.fromEntries(
    Object.values(graph.people).map((p) => [
      p.id, { id: p.id, displayName: p.displayName, lifespan: p.lifespan },
    ]),
  )
  const viewerBand = viewerId
    ? layout.people.find((p) => p.personId === viewerId)?.band ?? null
    : null

  return (
    <div className={styles.wide}>
      <PageHeader title={membership.tenantName} />
      <TreeExplorer slug={slug} people={panelPeople} minScale={0.05}>
        <TreeChart
          slug={slug}
          layout={layout}
          people={graph.people}
          unions={graph.unions}
          focusId={viewerId}
          bandLabel={bandLabelFor(viewerBand)}
        />
      </TreeExplorer>
    </div>
  )
}
