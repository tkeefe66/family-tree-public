import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getFocusBundle, getPersonCard, type PersonCard } from '@/lib/db/queries/profile'
import { isUuid } from '@/lib/domain/ids'
import { PageHeader } from '@/app/ui/PageHeader'
import {
  GENDER_SUMMARY_LABEL, displayNameWithMaiden, maritalStatusText,
} from '../labels'
import { layoutTree } from '@/lib/domain/tree-layout'
import {
  addRelativePath, marriedNamePath, personDetailsPath, personInvitePath, treePath,
} from '@/lib/paths'
import { DangerZone } from '../../_components/DangerZone'
import { TreeChart, FOCUS_BAND_LABEL } from '../../_components/TreeChart'
import { TreeViewport } from '../../_components/TreeViewport'
import authedStyles from '../../../../authed.module.css'
import styles from './page.module.css'

// The focus-person tree view — the screen the whole app orbits around.
//
// The whole picture is TreeChart's: this page fetches the graph, renders the
// banner, summary and actions around it, and does no layout work of its own.
// TreeGraph arrives tenant- and soft-delete-filtered, with people keyed by id
// and unions by union id, so the deduping the old flat rows needed (see
// tests/profile-queries.test.ts's cousin-marriage case — 4 grandparents, not
// 8) is structural rather than something this page has to remember.
export default async function FocusPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>
  // Next 16: both are Promises and must be awaited (see
  // node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/
  // page.md) — the synchronous props of Next 14 are gone.
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const user = await requireUser()
  const { slug, id } = await params
  const { added } = await searchParams
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  // A repeated ?added=&added= yields an array; only a single well-formed id
  // is meaningful here.
  const addedId = typeof added === 'string' && isUuid(added) && added !== id ? added : null

  const { bundle, addedPerson } = await withTenant(membership.tenantId, async (tx) => {
    const b = await getFocusBundle(tx, id)
    if (!b) return { bundle: null, addedPerson: null as PersonCard | null }
    // An id from a URL is never trusted: `tx` is RLS-scoped to this
    // membership's tenant, so this read is what proves the id belongs to a
    // person this user may see at all. It returns null — no banner — for
    // another tenant's person, a since-removed one, or a stale id.
    // Sequential, not Promise.all: both reads share one tx.
    const a = addedId ? await getPersonCard(tx, addedId) : null
    return { bundle: b, addedPerson: a }
  })
  if (!bundle) notFound()

  const {
    focus, graph, maritalStatus, maritalStatusIsDerived, maidenName,
  } = bundle
  const fullName = displayNameWithMaiden(focus.displayName, maidenName)

  // The maiden-name prompt only makes sense when the just-added person is
  // THIS union: added as a spouse (with the union type actually MARRIAGE,
  // not merely offered marriage fields — see FocusBundle.unions' comment)
  // rather than a parent/child/sibling, where `unions` (focus's own
  // partnerships) has no entry matching them at all.
  // Both slots are checked: TreeUnion keeps them positionally, so which one
  // holds the newly added person depends on how the row was written.
  const newMarriage = addedPerson
    ? graph.focusUnions.find((u) => u.type === 'MARRIAGE'
        && (u.partnerAId === addedPerson.id || u.partnerBId === addedPerson.id))
    : undefined

  return (
    <div>
      <PageHeader title={fullName} back={treePath(slug)} />

      {addedPerson && (
        <div className={styles.addedBanner} role="status">
          <p className={styles.addedBannerText}>
            {addedPerson.displayName} was added. Keep going from them:
          </p>
          <div className={authedStyles.actionRow}>
            <Link
              href={addRelativePath(slug, addedPerson.id, 'spouse')}
              className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
            >
              Add their spouse
            </Link>
            <Link
              href={addRelativePath(slug, addedPerson.id, 'partner')}
              className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
            >
              Add their partner
            </Link>
            <Link
              href={addRelativePath(slug, addedPerson.id, 'child')}
              className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
            >
              Add their children
            </Link>
            <Link
              href={addRelativePath(slug, addedPerson.id, 'parent')}
              className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
            >
              Add their parents
            </Link>
            <Link
              href={addRelativePath(slug, addedPerson.id, 'sibling')}
              className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
            >
              Add their siblings
            </Link>
          </div>

          {/* Offered for EITHER partner, never assumed to be one of them by
              default (e.g. "the wife") — the schema has no opinion about who
              in a marriage changes their name, and this app shouldn't invent
              one. Both links stay reachable even if one gets skipped; the
              same result is always reachable later from the Names section. */}
          {newMarriage && (
            <>
              <p className={styles.maidenNamePromptText}>Did either of their names change?</p>
              <div className={authedStyles.actionRow}>
                <Link
                  href={marriedNamePath(slug, focus.id, addedPerson.id)}
                  className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
                >
                  Did {focus.displayName}&rsquo;s last name change?
                </Link>
                <Link
                  href={marriedNamePath(slug, addedPerson.id, focus.id)}
                  className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
                >
                  Did {addedPerson.displayName}&rsquo;s last name change?
                </Link>
              </div>
            </>
          )}
        </div>
      )}

      <TreeViewport>
        <TreeChart
          slug={slug}
          layout={layoutTree(graph)}
          people={graph.people}
          unions={[...graph.grandparentUnions, ...graph.parentUnions, ...graph.focusUnions]}
          focusId={graph.focusId}
          bandLabel={FOCUS_BAND_LABEL}
        />
      </TreeViewport>

      <section className={styles.summary}>
        <h2 className={styles.summaryName}>{fullName}</h2>
        <p className={styles.summaryFact}>{focus.lifespan || 'No dates recorded yet'}</p>
        <p className={styles.summaryFact}>{GENDER_SUMMARY_LABEL[focus.sexAtBirth]}</p>
        {/* Rendered from the status alone — never from a partner card. A
            WIDOWED person whose deceased spouse was soft-deleted has no
            partner to name here, and the status still holds. */}
        <p className={styles.summaryFact}>{maritalStatusText(maritalStatus, maritalStatusIsDerived)}</p>
      </section>

      <div className={authedStyles.actionRow}>
        <Link
          href={addRelativePath(slug, focus.id, 'parent')}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Add parent
        </Link>
        <Link
          href={addRelativePath(slug, focus.id, 'spouse')}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Add spouse
        </Link>
        <Link
          href={addRelativePath(slug, focus.id, 'partner')}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Add partner
        </Link>
        <Link
          href={addRelativePath(slug, focus.id, 'child')}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Add child
        </Link>
        <Link
          href={addRelativePath(slug, focus.id, 'sibling')}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Add sibling
        </Link>
        <Link
          href={personInvitePath(slug, focus.id)}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonQuiet} ${styles.actionLink}`}
        >
          Invite to the tree
        </Link>
        <Link
          href={personDetailsPath(slug, focus.id)}
          className={`${authedStyles.linkButton} ${authedStyles.linkButtonPrimary} ${styles.actionLink}`}
        >
          Details & history
        </Link>
      </div>

      {/* Its own row, deliberately, rather than a seventh button beside "Add
          sibling". Everything above adds; this one takes away, and on a phone a
          destructive control one thumb-width from four constructive ones is a
          mis-tap waiting to happen.

          Soft delete, the same action the details page's danger zone runs — one
          delete path, not two. Nothing is destroyed, the confirm is a speed
          bump against a stray tap, and Activity can undo it. */}
      <div className={styles.removeRow}>
        <DangerZone
          slug={slug}
          personId={focus.id}
          displayName={fullName}
          role={membership.role}
          label="Remove from the tree"
        />
      </div>
    </div>
  )
}
