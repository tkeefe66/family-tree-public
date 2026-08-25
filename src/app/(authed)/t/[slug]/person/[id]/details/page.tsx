import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getPersonBundleForDetails, displayNameFor } from '@/lib/db/queries/profile'
import { listPersonHistory, type RevisionSummary } from '@/lib/actions/undo'
import { buildInfoRows } from '@/lib/domain/info-rows'
import {
  getMemoriesForPerson, PERSONALITY_PROMPTS, STORY_PROMPTS, type PromptGroup,
} from '@/lib/db/queries/memories'
import type { StoryViewer } from '@/lib/db/queries/story-permissions'
import { getContactsForPerson, type ContactRow } from '@/lib/db/queries/contacts'
import { mayWriteContactsOn, type ContactViewer } from '@/lib/db/queries/contact-permissions'
import { PageHeader } from '@/app/ui/PageHeader'
import { personPath, personDetailsPath, treePath } from '@/lib/paths'
import { UndoButton } from '../../../_components/UndoButton'
import { DangerZone } from '../../../_components/DangerZone'
import { RetractControl } from '../../../_components/TakedownDialog'
import { TabBar, TABS, type TabKey } from './_components/TabBar'
import { RecordEntry } from './_components/RecordEntry'
import { InfoPanel } from './_components/InfoPanel'
import { MemoriesPanel } from './_components/MemoriesPanel'
import { ContactsPanel } from './_components/ContactsPanel'
import { maritalStatusText, GENDER_SUMMARY_LABEL } from '../../labels'
import styles from './page.module.css'

// The most recent revision that set this person's deleted_at to a non-null
// value — i.e. the removal to offer "Undo" on. history is already ordered
// newest-first (listPersonHistory), so the first match is the one that
// produced the person's *current* removed state, even across a
// remove/restore/remove-again history.
function findRemovalRevision(history: RevisionSummary[], personId: string): RevisionSummary | undefined {
  return history.find(
    (r) => r.tableName === 'person' && r.recordId === personId
      && r.field === 'deleted_at' && r.newValue !== null,
  )
}

export default async function PersonDetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>
  // `note` is set by TakedownDialog after a successful takedown (Task 10,
  // Step 3) — a short, non-identifying status message from the cascade's
  // result (e.g. "You still have curator access."), passed via the URL
  // rather than component state because nothing guarantees the dialog is
  // still mounted by the time it would render it; see TakedownDialog.tsx.
  searchParams: Promise<{ tab?: string; note?: string; fact?: string }>
}) {
  const user = await requireUser()
  const { slug, id } = await params
  const { tab, note, fact } = await searchParams
  // An unknown or mistyped tab lands on Info rather than 404ing.
  const active: TabKey = TABS.some((t) => t.key === tab) ? (tab as TabKey) : 'info'
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()
  const contactViewer: ContactViewer = {
    userId: user.id, role: membership.role, personId: membership.linkedPersonId,
  }

  // Soft delete doesn't destroy anything (global constraint) — the details
  // page must still render a removed person's facts and names, plus a banner
  // offering to undo the removal, so this uses the details-specific bundle
  // lookup (not the soft-delete-filtered getPersonBundle every other page
  // uses). Sequential, not Promise.all: both reads share one tx.
  const { bundle, takenDown, history, memories, contacts } = await withTenant(membership.tenantId, async (tx) => {
    const { bundle: b, takenDown: td } = await getPersonBundleForDetails(tx, id)
    if (!b) {
      return {
        bundle: null, takenDown: td, history: [] as RevisionSummary[], memories: [] as PromptGroup[],
        contacts: [] as ContactRow[],
      }
    }
    // A live takedown (Task 10, Step 4) renders NOTHING this transaction
    // would otherwise fetch — no facts, no tabs, no history row for the
    // removal banner, since the takedown banner replaces that banner
    // entirely. Skipping the fetches here is the same "don't pay for what
    // the page won't render" rule the per-tab memories/contacts fetches
    // below already follow.
    if (td) {
      return {
        bundle: b, takenDown: td, history: [] as RevisionSummary[], memories: [] as PromptGroup[],
        contacts: [] as ContactRow[],
      }
    }

    // History feeds exactly one thing now that the History section is gone
    // (03dc3ad): findRemovalRevision, which only ever matches a `person` row
    // and only matters for a person who IS removed. So it is skipped
    // entirely for a live person — the overwhelming majority of loads — and
    // scoped to the person's own id rather than every name and event id
    // as well. Those extra ids only ever widened an unbounded revision scan,
    // plus loadMissingRecordIds and an app_user join, for rows this page
    // then filtered back out.
    const h = b.person.deletedAt ? await listPersonHistory(tx, [b.person.id]) : []
    const viewer: StoryViewer = { userId: user.id, role: membership.role }
    // Only the active tab's data is fetched — a reader who never opens
    // Stories never pays for the query.
    const m = active === 'info' || active === 'contacts' ? [] : await getMemoriesForPerson(
      tx, id, active === 'personality' ? PERSONALITY_PROMPTS : STORY_PROMPTS, viewer,
    )
    // Per-tab fetch, as with memories: a reader who never opens Contacts
    // never decrypts anything.
    const c = active === 'contacts' ? await getContactsForPerson(tx, id, contactViewer) : []
    return { bundle: b, takenDown: td, history: h, memories: m, contacts: c }
  })

  if (!bundle) notFound()

  // This is the widest of the four leaks the branch's own audit found: with
  // no gate here, this page rendered a taken-down person's full name, facts,
  // stories and memories to ANY MEMBER who reached the id. A live takedown
  // now gets an entirely different, minimal render — no name, no facts, no
  // tabs, just the banner and a retract control — and only a CURATOR gets
  // even that; a MEMBER gets exactly the 404 they'd get for an id that
  // doesn't exist, which is deliberate: there is nothing about a live
  // takedown a MEMBER is entitled to learn from this URL, not even that the
  // id refers to someone.
  if (takenDown) {
    if (membership.role !== 'CURATOR') notFound()
    return (
      <div>
        <PageHeader title="Removed at their request" back={treePath(slug)} />
        <div className={styles.banner} role="alert">
          {/* FINAL REVIEW. This sentence used to end "Their name, facts,
              stories and contact details are hidden from every member,
              including you" — a promise the code did not keep. Two surfaces
              still rendered their ACCOUNT display name (the invite list's
              "Invited by" column, a memory's byline); those are masked now.
              The remaining half was never true and cannot be made true by
              masking: storyRepo.listForPerson gates on a story's SUBJECT, so a
              memory the person WROTE about someone else stays on that person's
              page. It is that relative's memory of them, not a record of the
              person who asked to be removed — so it stays, without their name
              on it, and the banner now says so instead of implying otherwise.

              OWNER FIX, 2026-08-18: "with no name attached" was a promise the
              code kept only for a curator taking down their OWN record. The
              mask keyed on membership.linked_person_id, which the cascade
              deletes for anyone else, so a taken-down MEMBER's byline still
              carried their account name. It keys on takedown.subject_user_id
              now and holds in both cases — and the second sentence says what
              the masking does rather than leaving "their name" to be read as
              the tree record alone. Still no "erased" or "deleted forever"
              anywhere: this is suppression, and it is reversible. */}
          <p className={styles.bannerText}>
            This person&rsquo;s record was suppressed at their request. Their name, facts,
            contact details, and the stories about them are hidden from every member,
            including you, while this stands. If they hold an account here, its name reads
            &ldquo;Unnamed member&rdquo; too — beside any invite they sent, on any memory
            they left, and on the member list if that account still has access. Anything
            they wrote about someone else stays on that relative&rsquo;s page, with no name
            attached.
          </p>
          {note && <p className={styles.bannerNote}>{note}</p>}
          <RetractControl slug={slug} personId={id} />
        </div>
      </div>
    )
  }

  const displayName = displayNameFor(bundle.names)
  const isRemoved = bundle.person.deletedAt !== null
  const removalRevision = isRemoved ? findRemovalRevision(history, bundle.person.id) : undefined
  const memoriesCount = memories.reduce((n, g) => n + g.entries.length, 0)
  // mayWriteContactsOn is pure (no tx needed) — computed here, outside the
  // transaction, and passed down rather than re-derived per row: the empty
  // state has no row to read canWrite from.
  const canWriteContacts = mayWriteContactsOn(id, contactViewer)
  // A count appears only on the active tab — getting one for the tab the
  // reader is NOT on would need its rows too, which defeats the per-tab
  // fetch above. TabBar omits the number wherever this is null.
  const counts: Record<TabKey, number | null> = {
    info: null,
    personality: active === 'personality' ? memoriesCount : null,
    stories: active === 'stories' ? memoriesCount : null,
    // The count is what THIS viewer may see, so the same person shows a
    // different number to different readers. That is correct, not a bug.
    contacts: active === 'contacts' ? contacts.length : null,
  }

  return (
    <div>
      <PageHeader title={displayName} back={personPath(slug, id)} />

      {isRemoved && (
        <div className={styles.banner} role="alert">
          <p className={styles.bannerText}>This person was removed.</p>
          {removalRevision && (
            <UndoButton
              slug={slug}
              revisionId={removalRevision.id}
              returnPath={personDetailsPath(slug, id)}
              label="Undo removal"
            />
          )}
        </div>
      )}

      <TabBar slug={slug} personId={id} active={active} counts={counts} />

      <RecordEntry slug={slug} personId={id} isRemoved={isRemoved} />

      {active === 'info' && (
        <InfoPanel
          slug={slug}
          addFactType={fact}
          groups={buildInfoRows(
            bundle,
            maritalStatusText(bundle.maritalStatus, bundle.maritalStatusIsDerived),
            GENDER_SUMMARY_LABEL[bundle.person.sexAtBirth],
          )}
          gender={bundle.person.sexAtBirth}
          notes={bundle.person.notes ?? ''}
          personId={id}
          isRemoved={isRemoved}
          maritalStatusOverride={bundle.person.maritalStatusOverride}
        />
      )}

      {(active === 'personality' || active === 'stories') && (
        <MemoriesPanel groups={memories} slug={slug} personId={id} isRemoved={isRemoved} />
      )}

      {active === 'contacts' && (
        <ContactsPanel
          slug={slug}
          rows={contacts}
          personId={id}
          isRemoved={isRemoved}
          canWrite={canWriteContacts}
        />
      )}

      {!isRemoved && (
        <div className={styles.dangerZone}>
          <h2 className={styles.dangerZoneTitle}>Danger zone</h2>
          <p className={styles.dangerZoneBody}>
            Removing hides {displayName} from the tree. Nothing is deleted — this can be undone
            from Activity afterward.
          </p>
          <DangerZone slug={slug} personId={id} displayName={displayName} role={membership.role} />
        </div>
      )}
    </div>
  )
}
