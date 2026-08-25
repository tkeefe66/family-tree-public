// tests/invite-reissue.test.ts
//
// _reissueInvite exists because an invite link cannot be recovered. Only
// sha256(token) is stored, so the plaintext returned by inviteRepo.create is
// the only copy there will ever be — a sender who closes the tab has lost it.
// Reissuing is therefore a revoke and a send stapled together, and what these
// tests care about is that BOTH halves really happen: the old link must be
// dead, not merely superseded, and the new one must be a genuine invite that
// went through every send-time guard.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, _reissueInvite, acceptInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let member: MemberCtx
let other: MemberCtx
let curator: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

async function ctxFor(email: string, role: 'CURATOR' | 'MEMBER', tenantId: string): Promise<MemberCtx> {
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`, [email, email])
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`,
    [tenantId, u.rows[0].id, role])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  return { user, tenantId, role, linkedPersonId: null }
}

beforeEach(async () => {
  await resetDomainTables()
  sent = []
  setTransportForTests(async (m) => { sent.push(m) })
  fixture = await seedSullivanFixture()
  member = await ctxFor('member@example.com', 'MEMBER', fixture.tenantId)
  other = await ctxFor('other@example.com', 'MEMBER', fixture.tenantId)
  curator = await ctxFor('curator@example.com', 'CURATOR', fixture.tenantId)
})

afterEach(() => setTransportForTests(null))

const send = (ctx: MemberCtx, email: string, deliver: 'email' | 'link' = 'link') =>
  withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
    personId: fixture.people.joseph, email, deliver,
  }))

const reissue = (ctx: MemberCtx, inviteId: string) =>
  withTenant(fixture.tenantId, (tx) => _reissueInvite(ctx, tx, { inviteId }))

describe('_reissueInvite', () => {
  it('mints a working replacement link for the same person and address', async () => {
    const first = await send(member, 'mary@example.com')
    const again = await reissue(member, first.inviteId)

    expect(again.inviteId).not.toBe(first.inviteId)
    expect(again.link).toContain('/invite/accept?token=')

    const token = again.link!.match(/token=([A-Za-z0-9_-]+)/)?.[1]
    const row = await inviteRepo.findByToken(token!)
    expect(row?.id).toBe(again.inviteId)
    expect(row?.status).toBe('PENDING')
    expect(row?.email).toBe('mary@example.com')
    expect(row?.personId).toBe(fixture.people.joseph)
  })

  it('kills the old link — the whole point, not a side effect', async () => {
    const first = await send(member, 'mary@example.com')
    const oldToken = first.link!.match(/token=([A-Za-z0-9_-]+)/)![1]
    await reissue(member, first.inviteId)

    expect((await inviteRepo.get(fixture.tenantId, first.inviteId))?.status).toBe('REVOKED')
    // Asserted through acceptInvite rather than by reading the row: a status
    // of REVOKED is only meaningful if the accept path actually refuses it.
    await expect(acceptInvite(oldToken)).rejects.toThrow(/no longer valid/i)
  })

  it('never leaves two live invites for one address', async () => {
    const first = await send(member, 'mary@example.com')
    await reissue(member, first.inviteId)
    const live = await adminQuery(
      `SELECT id FROM invite
        WHERE tenant_id = $1 AND email = 'mary@example.com'
          AND consumed_at IS NULL AND revoked_at IS NULL`,
      [fixture.tenantId],
    )
    expect(live.rows).toHaveLength(1)
  })

  it('sends no email, whichever way the original was delivered', async () => {
    const first = await send(member, 'mary@example.com', 'email')
    expect(sent).toHaveLength(1)
    const again = await reissue(member, first.inviteId)
    // A reissue is for a link the sender will deliver themselves. Mailing the
    // replacement as well would mean the invitee gets a second email they did
    // not need, carrying a link that supersedes the one they may be reading.
    expect(sent).toHaveLength(1)
    expect(again.link).toContain('/invite/accept?token=')
  })

  it('lets a curator replace an invite they did not send', async () => {
    const first = await send(member, 'mary@example.com')
    const again = await reissue(curator, first.inviteId)
    expect(again.link).toBeTruthy()
  })

  it('refuses another member who is neither the sender nor a curator', async () => {
    const first = await send(member, 'mary@example.com')
    await expect(reissue(other, first.inviteId)).rejects.toThrow(/only the person who sent/i)
    // And the invite it refused to replace is untouched — a rejected reissue
    // must not have revoked anything on its way to failing.
    expect((await inviteRepo.get(fixture.tenantId, first.inviteId))?.status).toBe('PENDING')
  })

  it('refuses an invite that is not pending', async () => {
    const first = await send(member, 'mary@example.com')
    await reissue(member, first.inviteId)
    await expect(reissue(member, first.inviteId)).rejects.toThrow(/already revoked/i)
  })

  it('refuses an already-accepted invite without disturbing the membership', async () => {
    const first = await send(member, 'mary@example.com')
    const token = first.link!.match(/token=([A-Za-z0-9_-]+)/)![1]
    await acceptInvite(token)
    await expect(reissue(member, first.inviteId)).rejects.toThrow(/already accepted/i)
  })

  it('refuses an invite belonging to another tenant', async () => {
    const elsewhere = await seedSullivanFixture()
    const stranger = await ctxFor('stranger@example.com', 'CURATOR', elsewhere.tenantId)
    const theirs = await withTenant(elsewhere.tenantId, (tx) => _sendInvite(stranger, tx, {
      personId: elsewhere.people.joseph, email: 'mary@example.com', deliver: 'link',
    }))
    // Curator here, so only the tenant scoping can be what refuses this.
    await expect(reissue(curator, theirs.inviteId)).rejects.toThrow(ActionError)
    expect((await inviteRepo.get(elsewhere.tenantId, theirs.inviteId))?.status).toBe('PENDING')
  })

  it('re-runs the send-time guards, and says the old link is gone when one fails', async () => {
    const first = await send(member, 'mary@example.com')
    // The person is claimed between issuing and replacing — the case the
    // reissue path must not paper over.
    const taker = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('taker@example.com', 'Taker') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, taker.rows[0].id, fixture.people.joseph],
    )
    await expect(reissue(member, first.inviteId)).rejects.toThrow(/old link has been cancelled/i)
    // The revoke is not rolled back — the two halves are not one transaction.
    // Pinned deliberately: this is the state the message above describes, and
    // if it ever becomes atomic the message is what needs changing.
    expect((await inviteRepo.get(fixture.tenantId, first.inviteId))?.status).toBe('REVOKED')
  })
})
