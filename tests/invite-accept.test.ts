// tests/invite-accept.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, acceptInvite, previewInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { createSession, getSessionUser } from '@/lib/auth/sessions'
import { hashToken } from '@/lib/auth/tokens'
import { randomBytes } from 'node:crypto'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'
import { RateLimitError } from '@/lib/rate-limit'

let ctx: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

async function invite(email = 'mary@example.com', personKey: 'joseph' | 'bridget' = 'joseph') {
  const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
    personId: fixture.people[personKey], email,
  }))
  const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
  return { ...out, token }
}

beforeEach(async () => {
  await resetDomainTables()
  sent = []
  setTransportForTests(async (m) => { sent.push(m) })
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

afterEach(() => {
  setTransportForTests(null)
  vi.restoreAllMocks()
})

// The storage-layer backstop for "one person, one account" (0005). acceptInvite
// checks this before inserting, but that check is a read — these assert the
// invariant holds even when the read is bypassed.
describe('membership_linked_person_unique', () => {
  it('rejects a second membership linked to the same person in one tenant', async () => {
    const a = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('a@example.com', 'A') RETURNING id`)
    const b = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('b@example.com', 'B') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, a.rows[0].id, fixture.people.joseph])
    await expect(adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, b.rows[0].id, fixture.people.joseph],
    )).rejects.toThrow(/membership_linked_person_unique/)
  })

  // The case an UNCONDITIONAL unique index would wrongly break: linked_person_id
  // is nullable and most members have none, so without the WHERE clause this
  // would cap a tenant at one unlinked member.
  it('allows many memberships with a NULL linked_person_id in one tenant', async () => {
    const a = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('a@example.com', 'A') RETURNING id`)
    const b = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('b@example.com', 'B') RETURNING id`)
    for (const u of [a, b]) {
      await adminQuery(
        `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
        [fixture.tenantId, u.rows[0].id])
    }
    // 'actor' from beforeEach also has a NULL-linked membership in this tenant.
    const n = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND linked_person_id IS NULL`,
      [fixture.tenantId])
    expect(n.rows[0].n).toBe(3)
  })

  // Same person in two DIFFERENT trees is legal — the index leads on tenant_id.
  it('allows the same person id to be linked in a different tenant', async () => {
    const other = await seedSullivanFixture()
    const a = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('a@example.com', 'A') RETURNING id`)
    const b = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('b@example.com', 'B') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, a.rows[0].id, fixture.people.joseph])
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [other.tenantId, b.rows[0].id, other.people.joseph])
    const n = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE linked_person_id IS NOT NULL`)
    expect(n.rows[0].n).toBe(2)
  })
})

describe('previewInvite', () => {
  it('names the tree, the inviter and the person', async () => {
    const { token } = await invite()
    const preview = await previewInvite(token)
    expect(preview.inviterName).toBe('Actor')
    expect(preview.personName).toContain('Joseph')
    expect(preview.email).toBe('mary@example.com')
  })

  it('refuses an unknown token with a generic message', async () => {
    await expect(previewInvite('nope')).rejects.toThrow(/no longer valid/i)
  })

  it('does not distinguish expired from consumed from unknown', async () => {
    const { inviteId, token } = await invite()
    await inviteRepo.markConsumed(fixture.tenantId, inviteId)
    const consumed = await previewInvite(token).catch((e: Error) => e.message)
    const unknown = await previewInvite('nope').catch((e: Error) => e.message)
    expect(consumed).toBe(unknown) // no enumeration signal
  })

  // previewInvite is reachable with no session at all and does six queries per
  // call — token lookup, a tenant-scoped person read, the linked-member check,
  // two user lookups and a name bundle. The threat is not guessing the token
  // (32 random bytes); it is that anyone can make the server do that work, for
  // free, as fast as they like.
  //
  // The limit is asserted against a token that does not exist on purpose: it
  // must apply BEFORE the invite is looked at, or refusing an attacker still
  // costs a database round trip per attempt.
  it('limits previews per IP, before it looks at the token', async () => {
    await adminQuery('TRUNCATE rate_limit_hit')
    for (let i = 0; i < 20; i++) {
      await previewInvite('nope', '198.51.100.7').catch(() => {})
    }
    await expect(previewInvite('nope', '198.51.100.7')).rejects.toThrow(RateLimitError)
  })

  it('limits per IP, so one attacker does not lock out a real invitee', async () => {
    await adminQuery('TRUNCATE rate_limit_hit')
    const { token } = await invite()
    for (let i = 0; i < 20; i++) {
      await previewInvite('nope', '198.51.100.7').catch(() => {})
    }
    await expect(previewInvite(token, '203.0.113.9')).resolves.toMatchObject({
      email: 'mary@example.com',
    })
  })
})

describe('acceptInvite', () => {
  it('creates the user, links them to the person, and issues a working session', async () => {
    const { token } = await invite()
    const { userId, sessionToken } = await acceptInvite(token)

    const m = await adminQuery(
      `SELECT tenant_id, role, linked_person_id, invited_by FROM membership WHERE user_id = $1`, [userId])
    expect(m.rows[0].tenant_id).toBe(fixture.tenantId)
    expect(m.rows[0].role).toBe('MEMBER')
    expect(m.rows[0].linked_person_id).toBe(fixture.people.joseph)
    expect(m.rows[0].invited_by).toBe(ctx.user.id)

    const session = await getSessionUser(sessionToken)
    expect(session?.user.id).toBe(userId)
    expect(session?.user.email).toBe('mary@example.com')
  })

  // The whole point of the design: a signed-in visitor who opens someone
  // else's invite link must NOT be able to consume it as themselves and take
  // that person's identity in the tree. acceptInvite takes a token and nothing
  // else, so an ambient session cannot influence who is bound.
  it('binds to the invited email, never to a session that already exists', async () => {
    const { token } = await invite()
    // Actor is signed in and holds a live session while they open the link.
    const actorSession = await createSession(ctx.user.id)
    expect((await getSessionUser(actorSession.token))?.user.id).toBe(ctx.user.id)

    const { userId, sessionToken } = await acceptInvite(token)
    expect(userId).not.toBe(ctx.user.id)
    expect((await getSessionUser(sessionToken))?.user.email).toBe('mary@example.com')

    const claimed = await adminQuery(
      `SELECT user_id FROM membership WHERE tenant_id = $1 AND linked_person_id = $2`,
      [fixture.tenantId, fixture.people.joseph])
    expect(claimed.rows).toHaveLength(1)
    expect(claimed.rows[0].user_id).toBe(userId)
  })

  it('consumes the invite so the link cannot be reused', async () => {
    const { inviteId, token } = await invite()
    await acceptInvite(token)
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('ACCEPTED')
    await expect(acceptInvite(token)).rejects.toThrow(ActionError)
  })

  it('refuses a revoked invite', async () => {
    const { inviteId, token } = await invite()
    await inviteRepo.markRevoked(fixture.tenantId, inviteId, ctx.user.id)
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  it('refuses an expired invite', async () => {
    const { inviteId, token } = await invite()
    await adminQuery(`UPDATE invite SET expires_at = now() - interval '1 day' WHERE id = $1`, [inviteId])
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  // The tree changes between send and accept. Re-check, don't trust send.
  it('refuses when the person was soft-deleted after the invite went out', async () => {
    const { token } = await invite()
    await adminQuery(`UPDATE person SET deleted_at = now() WHERE id = $1`, [fixture.people.joseph])
    // Task 8b (R13): this used to assert a DISTINCT message ("…removed from
    // the tree…") from every other dead-token refusal in this file — that
    // distinction was itself the unauthenticated existence oracle Q4
    // forbids, reachable by a stranger with no session on the public accept
    // route. Now byte-identical to "no longer valid", same as revoked/expired
    // above.
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  it('refuses when someone else claimed the person after the invite went out', async () => {
    const { token } = await invite()
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('fast@example.com', 'Fast') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, other.rows[0].id, fixture.people.joseph],
    )
    await expect(acceptInvite(token)).rejects.toThrow(/already/i)
  })

  // Two invites for one person, accepted at the same instant: both reads see
  // "unclaimed" and both proceed to insert. The 0005 index stops the second,
  // and the invitee must get the same explanation the read guard gives rather
  // than wrapAction's generic handler. The interleaving is forced rather than
  // raced so the test is deterministic — a real race would be flaky at best.
  it('surfaces the storage-layer collision readably when the read guard loses the race', async () => {
    const first = await invite('mary@example.com', 'joseph')
    const second = await invite('sean@example.com', 'joseph')
    await acceptInvite(first.token)

    vi.spyOn(inviteRepo, 'linkedMemberFor').mockResolvedValueOnce(undefined)
    const err = await acceptInvite(second.token).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ActionError)
    expect((err as Error).message).toBe('Someone has already joined as that person.')

    const m = await adminQuery(
      `SELECT user_id FROM membership WHERE tenant_id = $1 AND linked_person_id = $2`,
      [fixture.tenantId, fixture.people.joseph])
    expect(m.rows).toHaveLength(1)
  })

  it('reuses an existing account for the invited address', async () => {
    const existing = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('mary@example.com', 'Mary') RETURNING id`)
    const { token } = await invite()
    const { userId } = await acceptInvite(token)
    expect(userId).toBe(existing.rows[0].id)
  })

  // The membership is added AFTER the invite goes out, not before: _sendInvite
  // refuses to invite an address that is already a member, so the only way to
  // reach this branch in production is for the recipient to join by some other
  // route (a second invite, a curator adding them) between send and accept.
  // Only the SAME-person case is idempotent — see the two tests below it.
  it('is idempotent when the existing membership is linked to this invite\'s person', async () => {
    const existing = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('mary@example.com', 'Mary') RETURNING id`)
    const { inviteId, token } = await invite()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, existing.rows[0].id, fixture.people.joseph],
    )
    const { userId, sessionToken } = await acceptInvite(token)
    expect(userId).toBe(existing.rows[0].id)
    const m = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE user_id = $1`, [userId])
    expect(m.rows[0].n).toBe(1) // no duplicate membership
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('ACCEPTED')
    expect((await getSessionUser(sessionToken))?.user.id).toBe(userId)
  })

  // Accepting an invite for a DIFFERENT person than the one this account is
  // already linked to must refuse, not silently no-op: a no-op showed as
  // "Joined" in /invites while leaving that person unclaimed forever, and made
  // every later invite to the address read as "already a member".
  //
  // invite_live_email_unique now stops two LIVE invites for one address, so
  // this state can no longer be reached by racing two sends — the guard is
  // defense in depth behind the constraint. The one shape still reachable is
  // an invite issued while an older one is already consumed, so build that
  // (directly, since _sendInvite's own already-a-member check would refuse).
  it('refuses a second invite that would link the same account to a different person', async () => {
    const first = await invite('mary@example.com', 'joseph')
    const { userId } = await acceptInvite(first.token)

    const secondToken = randomBytes(32).toString('base64url')
    const second = await adminQuery(
      `INSERT INTO invite (tenant_id, person_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'mary@example.com', $3, $4, now() + interval '7 days') RETURNING id`,
      [fixture.tenantId, fixture.people.bridget, hashToken(secondToken), ctx.user.id],
    )
    const secondInviteId = second.rows[0].id as string

    const err = await acceptInvite(secondToken).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ActionError)
    expect((err as Error).message).toMatch(/already joined this family tree/i)
    // The refused accept must not burn the invite.
    const still = await adminQuery(`SELECT consumed_at FROM invite WHERE id = $1`, [secondInviteId])
    expect(still.rows[0].consumed_at).toBeNull()
    expect((await inviteRepo.get(fixture.tenantId, secondInviteId))?.status).toBe('PENDING')
    // No second membership, and the original link is untouched.
    const m = await adminQuery(
      `SELECT linked_person_id FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [fixture.tenantId, userId])
    expect(m.rows).toHaveLength(1)
    expect(m.rows[0].linked_person_id).toBe(fixture.people.joseph)
  })

  // A member with no linked person cannot be produced by this flow, so linking
  // them here would be inventing a rule rather than upholding one. Same refusal.
  it('refuses when the existing membership has no linked person at all', async () => {
    const existing = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('mary@example.com', 'Mary') RETURNING id`)
    const { inviteId, token } = await invite()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [fixture.tenantId, existing.rows[0].id],
    )
    await expect(acceptInvite(token)).rejects.toThrow(/already joined this family tree/i)
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('PENDING')
    const m = await adminQuery(
      `SELECT linked_person_id FROM membership WHERE user_id = $1`, [existing.rows[0].id])
    expect(m.rows).toHaveLength(1)
    expect(m.rows[0].linked_person_id).toBeNull()
  })
})
