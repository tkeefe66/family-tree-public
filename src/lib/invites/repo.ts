// src/lib/invites/repo.ts
import { and, desc, eq, isNull, type SQL } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { withTenant, type TenantTx } from '@/lib/db/tenant'
import { appUser, invite, membership, personName, type Invite } from '@/lib/db/schema'
import { generateToken, hashToken } from '@/lib/auth/tokens'
import { inviteStatus, isPending, type InviteStatus } from '@/lib/invites/status'
import { takedownRepo } from '@/lib/db/repos'
import { MASKED_DISPLAY_NAME } from '@/lib/domain/masked-name'

export const INVITE_TTL_DAYS = 7

export type InviteRow = Invite & { status: InviteStatus }
export type ListedInvite = InviteRow & { inviterName: string | null; personName: string | null }

// `invite` carries no RLS policy (see the plan header), so nothing stops a
// query from crossing tenants unless the code enforces it itself. Every
// method below therefore takes tenantId as a real parameter and ANDs it into
// its `where`, except the two token lookups (findByToken, and create, which
// only ever writes the tenant it was given) — an unguessable sha256 hash is
// the scoping there. The list queries additionally run inside withTenant()
// (see listWhere below), but only because they join person_name, which IS
// RLS-protected; that transaction's app.tenant_id is not what scopes
// `invite` itself — the explicit eq(invite.tenantId, ...) does.
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function withStatus<T extends Invite>(row: T): T & { status: InviteStatus } {
  return { ...row, status: inviteStatus(row) }
}

export const inviteRepo = {
  /** `email: null` mints an OPEN invite — a link bound to no address, joined by
   * whoever opens it and then signs in. Anything that reads invite.email must
   * handle null from here on. */
  async create(input: {
    tenantId: string; personId: string; email: string | null; invitedBy: string
  }): Promise<{ id: string; token: string }> {
    const { token, hash } = generateToken()
    const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000)
    const [row] = await db.insert(invite).values({
      tenantId: input.tenantId,
      personId: input.personId,
      email: input.email === null ? null : normalizeEmail(input.email),
      tokenHash: hash,
      invitedBy: input.invitedBy,
      expiresAt,
    }).returning({ id: invite.id })
    return { id: row.id, token }
  },

  async findByToken(token: string): Promise<InviteRow | undefined> {
    const [row] = await db.select().from(invite).where(eq(invite.tokenHash, hashToken(token)))
    return row ? withStatus(row) : undefined
  },

  async get(tenantId: string, id: string): Promise<InviteRow | undefined> {
    const [row] = await db.select().from(invite)
      .where(and(eq(invite.id, id), eq(invite.tenantId, tenantId)))
    return row ? withStatus(row) : undefined
  },

  async findPendingForEmail(tenantId: string, email: string): Promise<InviteRow | undefined> {
    const rows = await db.select().from(invite).where(and(
      eq(invite.tenantId, tenantId),
      eq(invite.email, normalizeEmail(email)),
      isNull(invite.consumedAt),
      isNull(invite.revokedAt),
    ))
    // Expiry is derived, not indexable here without duplicating the rule —
    // filter it through the same predicate the UI uses so the two never diverge.
    return rows.map(withStatus).find((r) => isPending(r))
  },

  /** The open-invite twin of findPendingForEmail, keyed on person because an
   * open invite names no address. `isNull(invite.email)` is what separates the
   * two populations — an equality test on email can never match these rows. */
  async findPendingOpenForPerson(tenantId: string, personId: string): Promise<InviteRow | undefined> {
    const rows = await db.select().from(invite).where(and(
      eq(invite.tenantId, tenantId),
      eq(invite.personId, personId),
      isNull(invite.email),
      isNull(invite.consumedAt),
      isNull(invite.revokedAt),
    ))
    return rows.map(withStatus).find((r) => isPending(r))
  },

  /** The open-invite twin of retireStaleForEmail, and needed for the same
   * reason: expiry cannot live in invite_live_open_person_unique's predicate,
   * so a lapsed open invite keeps occupying that person's slot until cleared. */
  async retireStaleOpenForPerson(tenantId: string, personId: string, revokedBy: string): Promise<number> {
    const rows = await db.update(invite).set({ revokedAt: new Date(), revokedBy })
      .where(and(
        eq(invite.tenantId, tenantId),
        eq(invite.personId, personId),
        isNull(invite.email),
        isNull(invite.consumedAt),
        isNull(invite.revokedAt),
      ))
      .returning({ id: invite.id })
    return rows.length
  },

  async listForTenant(tenantId: string): Promise<ListedInvite[]> {
    return listWhere(tenantId, eq(invite.tenantId, tenantId))
  },

  async listByInviter(tenantId: string, invitedBy: string): Promise<ListedInvite[]> {
    return listWhere(tenantId, and(eq(invite.tenantId, tenantId), eq(invite.invitedBy, invitedBy)) as SQL)
  },

  /** Retires every unconsumed, unrevoked invite for an address — in practice
   * only ever an EXPIRED one, because _sendInvite refuses outright while a
   * genuinely pending invite exists. Needed because expiry cannot live in the
   * invite_live_email_unique predicate (index predicates must be IMMUTABLE),
   * so a lapsed invite keeps occupying the slot until something clears it.
   * Returns how many rows it retired. */
  async retireStaleForEmail(tenantId: string, email: string, revokedBy: string): Promise<number> {
    const rows = await db.update(invite).set({ revokedAt: new Date(), revokedBy })
      .where(and(
        eq(invite.tenantId, tenantId),
        eq(invite.email, normalizeEmail(email)),
        isNull(invite.consumedAt),
        isNull(invite.revokedAt),
      ))
      .returning({ id: invite.id })
    return rows.length
  },

  async markConsumed(tenantId: string, id: string): Promise<void> {
    await db.update(invite).set({ consumedAt: new Date() })
      .where(and(eq(invite.id, id), eq(invite.tenantId, tenantId)))
  },

  /** Returns false when nothing was updated. The consumed/revoked predicates
   * make the DATABASE the authority on revocability rather than a caller's
   * earlier read: without them a revoke racing an accept would stamp
   * revoked_at onto a consumed row, and inviteStatus ranks REVOKED above
   * ACCEPTED, so a curator would be told the invite was cancelled while the
   * membership and its session actually exist. They also make a second
   * concurrent revoke a no-op instead of last-writer-wins on revoked_by. */
  async markRevoked(tenantId: string, id: string, revokedBy: string): Promise<boolean> {
    const rows = await db.update(invite).set({ revokedAt: new Date(), revokedBy })
      .where(and(
        eq(invite.id, id),
        eq(invite.tenantId, tenantId),
        isNull(invite.consumedAt),
        isNull(invite.revokedAt),
      ))
      .returning({ id: invite.id })
    return rows.length > 0
  },

  /** Revokes every unconsumed, unrevoked invite for this person, through the
   *  CALLER's own transaction rather than the bare `db` handle every other
   *  write in this file uses. That is deliberate and singular: this is the
   *  one write the takedown cascade (`_takedownPerson`, spec §3.3) must make
   *  atomically with the person suppression — on `db` it would commit even if
   *  the cascade later rolled back, leaving a "failed" takedown that had
   *  still cancelled every live invite for that person. `invite` carries no
   *  RLS policy (see the file header), so writing through an arbitrary
   *  tenant-scoped tx is safe; the explicit tenantId in the WHERE is what
   *  scopes it, exactly as every other method here. Returns how many rows it
   *  revoked. */
  async revokeLiveForPersonInTx(
    tx: TenantTx, tenantId: string, personId: string, revokedBy: string,
  ): Promise<number> {
    const rows = await tx.update(invite).set({ revokedAt: new Date(), revokedBy })
      .where(and(
        eq(invite.tenantId, tenantId),
        eq(invite.personId, personId),
        isNull(invite.consumedAt),
        isNull(invite.revokedAt),
      ))
      .returning({ id: invite.id })
    return rows.length
  },

  async linkedMemberFor(tenantId: string, personId: string): Promise<string | undefined> {
    const [row] = await db.select({ userId: membership.userId }).from(membership).where(and(
      eq(membership.tenantId, tenantId),
      eq(membership.linkedPersonId, personId),
    ))
    return row?.userId
  },
}

// personName carries FORCE ROW LEVEL SECURITY (drizzle/0001_rls.sql): its
// policy checks transaction-local app.tenant_id, which the plain `db` handle
// never sets, so a leftJoin against it on `db` silently matches nothing —
// every personName column comes back null, not an error. withTenant() sets
// that config for this one transaction so the join can actually see rows;
// `invite` itself is unaffected (it carries no RLS policy) and is still
// filtered by the explicit `where` passed in, same as every other query here.
async function listWhere(tenantId: string, where: SQL): Promise<ListedInvite[]> {
  // The liveForMany lookup runs INSIDE this same withTenant callback, not in
  // a second call after it: listWhere already opens the one transaction this
  // whole read needs (see the file header), and a second withTenant here
  // would be a second round trip that could straddle a concurrent
  // retraction — reading rows in one transaction and takedown state in
  // another.
  const { rows, takenDown, takenDownInviters } = await withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({
        row: invite,
        inviterName: appUser.displayName,
        given: personName.given,
        surname: personName.surname,
      })
      .from(invite)
      .leftJoin(appUser, eq(invite.invitedBy, appUser.id))
      .leftJoin(personName, and(
        eq(personName.personId, invite.personId),
        eq(personName.isPreferred, true),
      ))
      .where(where)
      .orderBy(desc(invite.createdAt))
    // Two questions, two lookups, one transaction. The invited PERSON is asked
    // by person id (liveForMany); the INVITER is asked by ACCOUNT id
    // (liveForUsers, keyed on takedown.subject_user_id).
    //
    // FINAL REVIEW. The inviter is identifying information too, and Task 8
    // never looked at them: an invite sent by someone since taken down still
    // read "Invited by Jane Doe" to every member (D23). That fix keyed on
    // membership.linked_person_id and so could never fire for the case it
    // describes — the cascade DELETES a taken-down member's membership row
    // (actions/takedown.ts), which is the only account-to-person link the
    // schema has, so the join returned null for exactly them. Keyed on the
    // takedown row's own subject_user_id it survives the cascade. Both lookups
    // are RLS-scoped by this one transaction, which is also what replaces the
    // dropped membership join's explicit tenant term.
    const takenDown = await takedownRepo.liveForMany(
      tx, [...new Set(rows.map((r) => r.row.personId))].filter((id): id is string => id !== null),
    )
    const takenDownInviters = await takedownRepo.liveForUsers(
      tx, [...new Set(rows.map((r) => r.row.invitedBy))],
    )
    return { rows, takenDown, takenDownInviters }
  })

  return rows.map((r) => {
    const hidden = r.row.personId !== null && takenDown.has(r.row.personId)
    return {
      ...withStatus(r.row),
      inviterName: takenDownInviters.has(r.row.invitedBy)
        ? MASKED_DISPLAY_NAME : r.inviterName,
      // Null for a person under live takedown. This list is read by EVERY
      // member (D23), so it is the widest of the leaks found here.
      personName: hidden ? null : [r.given, r.surname].filter(Boolean).join(' ') || null,
      // Task 8b: Task 8 nulled personName only, leaving the invited EMAIL
      // ADDRESS itself readable by every member forever — the identical
      // value the takedown cascade suppresses out of contact_method. Blanked
      // here for the same reason and on the same predicate.
      email: hidden ? null : r.row.email,
    }
  })
}
