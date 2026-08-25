import { and, eq, inArray, isNull } from 'drizzle-orm'
import { takedown, takedownContact } from '@/lib/db/schema'
import type { TenantTx } from '@/lib/db/tenant'
import { type Actor, actorId } from './actor'

export type Takedown = typeof takedown.$inferSelect

export type RecordTakedownInput = {
  tenantId: string
  personId: string
  requestedAt: Date
  verificationMethod: Takedown['verificationMethod']
  verificationRef: string | null
  /** The app_user id of the account linked to this person when the cascade
   *  ran, or null when they hold none. REQUIRED rather than optional even
   *  though the column is nullable: this is the fact the cascade destroys a
   *  moment later by deleting the membership row, and a field a caller can
   *  forget is how it came to be lost in the first place. Same reasoning as
   *  repos/actor.ts's required `actor`. */
  subjectUserId: string | null
  groupId: string
  recordedBy: Actor
}

/** The takedown record. Every guard in the feature reads through here.
 *
 *  No revision is written for any method on this repo, matching
 *  personRepo.create and its siblings: recordRevisions diffs a before/after
 *  pair and an insert has no before. Retraction is the one mutation, and it is
 *  recorded on the takedown row itself (retracted_at, retracted_by) rather
 *  than in `revision` — putting it in `revision` would give it an Undo button
 *  in the Activity feed, and "undo a retraction" is exactly the half-reversal
 *  §3.5 exists to make impossible. */
export const takedownRepo = {
  async record(tx: TenantTx, input: RecordTakedownInput): Promise<Takedown> {
    const [row] = await tx.insert(takedown).values({
      tenantId: input.tenantId,
      personId: input.personId,
      requestedAt: input.requestedAt,
      verificationMethod: input.verificationMethod,
      verificationRef: input.verificationRef,
      subjectUserId: input.subjectUserId,
      groupId: input.groupId,
      recordedBy: actorId(input.recordedBy),
    }).returning()
    return row
  },

  /** The live takedown for this person, if any. RLS on `tx` is what scopes it
   *  to the tenant — there is no tenant term in the where clause and there
   *  must not be one, or a caller could pass a tenant it does not hold. */
  async liveFor(tx: TenantTx, personId: string): Promise<Takedown | undefined> {
    const [row] = await tx.select().from(takedown).where(and(
      eq(takedown.personId, personId),
      isNull(takedown.retractedAt),
    ))
    return row
  },

  /** The subset of `personIds` under live takedown.
   *
   *  A set rather than N calls to liveFor: the read paths in §3.6 filter
   *  lists, and a per-row lookup there is a query per person on a page that
   *  already renders a whole tree. Returns an empty set for an empty input
   *  without touching the database — inArray with an empty list is a SQL
   *  error in some drivers and an accidental full scan in others. */
  async liveForMany(tx: TenantTx, personIds: string[]): Promise<Set<string>> {
    if (personIds.length === 0) return new Set()
    const rows = await tx.select({ personId: takedown.personId }).from(takedown).where(and(
      inArray(takedown.personId, personIds),
      isNull(takedown.retractedAt),
    ))
    return new Set(rows.map((r) => r.personId))
  },

  /** The subset of `userIds` whose ACCOUNT is the subject of a live takedown.
   *
   *  The account-side twin of liveForMany, and the only thing the three
   *  display-name masking sites (auth/current.ts's tenantMembers,
   *  invites/repo.ts's "Invited by" column, queries/memories.ts's byline) are
   *  allowed to ask. They used to answer this question with a membership join
   *  on linked_person_id, which the cascade deletes — so the mask could not
   *  fire for the very case it was written for. subject_user_id is the
   *  cascade's own record of it and survives.
   *
   *  Tenant-scoped by RLS on `tx` and by nothing else, exactly as liveForMany:
   *  an account that is a member of two trees and taken down in one must keep
   *  its name in the other.
   *
   *  Same empty-input short circuit as liveForMany, for the same reason. */
  async liveForUsers(tx: TenantTx, userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set()
    const rows = await tx.select({ subjectUserId: takedown.subjectUserId }).from(takedown).where(and(
      inArray(takedown.subjectUserId, userIds),
      isNull(takedown.retractedAt),
    ))
    return new Set(rows.flatMap((r) => (r.subjectUserId ? [r.subjectUserId] : [])))
  },

  /** The live takedown whose group_id matches, if any. Same no-tenant-term
   *  reasoning as liveFor — RLS on `tx` scopes it, not a where clause. Task 6
   *  needs exactly this to refuse an undo of a retracted cascade's group, and
   *  it lives here rather than being reconstructed by a caller so the table
   *  keeps exactly one reader. */
  async liveForGroup(tx: TenantTx, groupId: string): Promise<Takedown | undefined> {
    const [row] = await tx.select().from(takedown).where(and(
      eq(takedown.groupId, groupId),
      isNull(takedown.retractedAt),
    ))
    return row
  },

  /** The contact ids this cascade suppressed. Written once, never updated. */
  async recordContacts(
    tx: TenantTx, takedownId: string, tenantId: string, contactIds: string[],
  ): Promise<void> {
    if (contactIds.length === 0) return
    await tx.insert(takedownContact).values(
      contactIds.map((contactId) => ({ takedownId, contactId, tenantId })),
    )
  },

  async contactsFor(tx: TenantTx, takedownId: string): Promise<string[]> {
    const rows = await tx.select({ contactId: takedownContact.contactId })
      .from(takedownContact).where(eq(takedownContact.takedownId, takedownId))
    return rows.map((r) => r.contactId)
  },

  /** Sets retracted_at/retracted_by. These are the ONLY two columns app_rw may
   *  update on this table (see the migration's column grant), so an attempt to
   *  rewrite requested_at or verification_method here fails at the database
   *  rather than being caught by review. */
  async retract(tx: TenantTx, id: string, actor: Actor): Promise<void> {
    await tx.update(takedown)
      .set({ retractedAt: new Date(), retractedBy: actorId(actor) })
      .where(eq(takedown.id, id))
  },
}
