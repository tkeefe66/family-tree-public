import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { listRecentRevisions, collapseRevisionGroups, isUndoOffered } from '@/lib/actions/undo'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { activityPath, treePath } from '@/lib/paths'
import { UndoButton } from '../_components/UndoButton'
import styles from './page.module.css'

// Tenant-wide recent-changes feed (task brief): every member's edits across
// every person/name/event/union/story in the tenant. It is now the ONLY undo
// surface — the person-details History section that used to duplicate it per
// person was deleted in 03dc3ad — and it is curator-only (see the role check
// below), which is why anything a member can remove needs its own confirm
// before it goes (MemoryForm's does; DangerZone's does).
/** Rows shown, and how many are read to fill them. */
const PAGE_SIZE = 50
const FETCH_SIZE = 250

export default async function ActivityPage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const user = await requireUser()
  const membership = await activeMembership(user.id, slug)

  // notFound(), not an empty state: with the tree named in the URL, "you are
  // not in this one" is indistinguishable to the reader from "this one does
  // not exist", and that is the honest answer to give. The zero-membership
  // case has its own screen at the chooser (/app), which is where a member
  // with no tree is sent — this route was asked about ONE tree by name.
  if (!membership) notFound()

  // Collapsed: a grouped write (a date re-parse, a removal's deleted_at/
  // deleted_by pair) is one logical edit and undoes atomically, so it gets
  // one row and one Undo button here. See collapseRevisionGroups.
  //
  // Then filtered to entries whose record still exists. A hard delete — an
  // admin reset, an importer clearing up — leaves history describing rows that
  // are gone, and a feed of changes to people who are not in the tree is noise
  // rather than a record anyone reads.
  //
  // Hiding, not deleting: the revision table is append-only by design
  // (drizzle/0001_rls.sql), and erasing an audit trail to tidy a screen would
  // trade the one guarantee it makes for a cosmetic win. The rows stay on disk
  // and this stays a view decision, undone by reverting a commit.
  //
  // A soft delete keeps its row, so ordinary removals are unaffected and stay
  // undoable — this only ever hides the hard-deleted.
  //
  // Fetching wider than PAGE_SIZE so filtering cannot starve the feed: with a
  // run of hidden entries in the middle, a bare 50 could come back nearly
  // empty while real activity sat just below the cut.
  // The real guard. The nav omits this link for a member, but a link is not a
  // permission — the URL is typeable and was reachable before this.
  if (membership.role !== 'CURATOR') notFound()

  // Built here, not as a module-level constant: a module-level RETURN_PATH
  // cannot see `slug`, and revalidatePath needs the /t/<slug> prefix (see
  // undo-actions.ts's header for what silently breaks without it).
  const returnPath = activityPath(slug)

  const revisions = collapseRevisionGroups(
    await withTenant(membership.tenantId, (tx) => listRecentRevisions(tx, FETCH_SIZE)),
  ).filter((r) => r.recordExists).slice(0, PAGE_SIZE)

  return (
    <div>
      <PageHeader title="Activity" back={treePath(slug)} />

      {revisions.length === 0 ? (
        <EmptyState
          title="No activity yet"
          body="Changes made by anyone in this family tree will show up here."
        />
      ) : (
        <div className={styles.list}>
          {revisions.map((r) => (
            <div className={styles.row} key={r.id}>
              <div className={styles.main}>
                {/* WHO the change was about, above what changed. Without it every
                    row named only the actor — "Removed by Tom Keefe" over
                    "— Tom Keefe" — so the feed said who twice and never to whom,
                    while offering an Undo for a change the reader could not
                    identify. Null for tables with no name to show (an event, a
                    place), where the summary already carries the detail. */}
                {r.subject && <p className={styles.subject}>{r.subject}</p>}
                <p className={styles.summary}>{r.summary}</p>
                <p className={styles.meta}>
                  {r.changedAt.toLocaleString()} — {r.changedByName ?? 'Unknown'}
                </p>
              </div>
              {/* Two kinds of entry cannot be undone, and both are disabled
                  rather than offered. A hard delete (an admin reset, an importer
                  clearing up) leaves the history entry with no record to act on.
                  And a contact_method revision is redacted by design, so there
                  is no value in history to restore — _undoRevision refuses every
                  one of them. That second case used to slip through: contact
                  removal is SOFT, so recordExists stayed true and the button was
                  offered on rows where it could only ever fail. The predicate is
                  isUndoOffered, next to the action it mirrors, so the two cannot
                  drift. Ordinary soft deletes keep their row and stay undoable. */}
              <UndoButton
                slug={slug}
                revisionId={r.id}
                returnPath={returnPath}
                unavailable={!isUndoOffered(r)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
