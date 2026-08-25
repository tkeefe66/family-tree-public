import type { ContactRow } from '@/lib/db/queries/contacts'
import { RevealButton } from './RevealButton'
import { ContactForm } from './ContactForm'
import styles from './panels.module.css'

const VISIBILITY_LABEL: Record<Exclude<ContactRow['visibility'], 'MEMBERS'>, string> = {
  CURATORS: 'Curators only',
  SELF: 'Private',
}

// A server component over ContactRow[] — the rows are already masked and
// permission-filtered by getContactsForPerson, so this file's only job is
// markup. RevealButton and ContactForm (Task 8) are the interactive pieces;
// this file just decides when each mounts, per row and per panel.
export function ContactsPanel({ rows, slug, personId, isRemoved, canWrite }: {
  rows: ContactRow[]
  slug: string
  personId: string
  isRemoved: boolean
  /** Whether THIS viewer may write on this person's contacts — mayWriteContactsOn's
   *  result, computed once in the page rather than re-derived here. Distinct from
   *  each row's own canWrite (which is the same value, repeated per row by the
   *  query) because the empty state has no row to read it from. */
  canWrite: boolean
}) {
  return (
    <section aria-labelledby="contacts-heading">
      <h2 id="contacts-heading" className={styles.srOnly}>Contacts</h2>
      {rows.length === 0 ? (
        <EmptyContacts isRemoved={isRemoved} canWrite={canWrite} />
      ) : (
        // Same bordered card as the Info tab (turn 5c) — a masked contact
        // value is a labelled row like any Info fact, so it gets the same
        // frame.
        <div className={styles.infoCard}>
        <div className={styles.rows}>
          {rows.map((row) => (
            <div className={styles.row} key={row.id}>
              <span className={styles.rowLabel}>{row.label}</span>
              <div className={styles.rowValue}>
                <span className={styles.plainValue}>
                  <RevealButton slug={slug} contactId={row.id} label={row.label} masked={row.masked} />
                  {/* A marker on anything not MEMBERS, so a reader can see a
                      detail is restricted without opening (or being able to
                      open) anything — SELF and CURATORS rows differ in who
                      may read them, not in how they render here. */}
                  {row.visibility !== 'MEMBERS' && (
                    <span className={styles.pill}>{VISIBILITY_LABEL[row.visibility]}</span>
                  )}
                </span>
                {/* row.canWrite, not the panel-level canWrite prop — the two
                    are the same value (mayWriteContactsOn is per-person, not
                    per-row), but this is the per-row control and the row is
                    what's in scope, per the comment on the prop below. */}
                {row.canWrite && !isRemoved && (
                  <details className={styles.rowEdit}>
                    <summary className={styles.invite}>Edit</summary>
                    <div className={styles.rowEditBody}>
                      <ContactForm
                        mode="edit"
                        slug={slug}
                        personId={personId}
                        contactId={row.id}
                        label={row.label}
                        visibility={row.visibility}
                      />
                    </div>
                  </details>
                )}
              </div>
            </div>
          ))}
        </div>
        </div>
      )}
      {canWrite && !isRemoved && (
        <details className={styles.addContactSlot}>
          <summary className={styles.invite}>+ Add a contact detail</summary>
          <div className={styles.addBody}>
            <ContactForm slug={slug} personId={personId} />
          </div>
        </details>
      )}
    </section>
  )
}

function EmptyContacts({ isRemoved, canWrite }: { isRemoved: boolean; canWrite: boolean }) {
  // Removed: states the gap, same tone InfoPanel uses for a removed person —
  // there is nothing to add to and no form to invite toward.
  if (isRemoved) {
    return <p className={styles.empty}>Not recorded yet</p>
  }
  // Live person, this viewer may write: invites, even though the add form
  // itself doesn't land until Task 8 — the copy says what will be there.
  if (canWrite) {
    return <p className={styles.empty}>No contact details yet. The first one added will show up here.</p>
  }
  // Live person, this viewer may NOT write: states the gap without inviting
  // an action this viewer isn't permitted to take.
  return <p className={styles.empty}>No contact details recorded.</p>
}
