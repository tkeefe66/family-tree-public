// tests/invite-revoke.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, _revokeInvite, listInvitesFor, acceptInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let member: MemberCtx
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
  curator = await ctxFor('curator@example.com', 'CURATOR', fixture.tenantId)
})

afterEach(() => {
  setTransportForTests(null)
  vi.restoreAllMocks()
})

const send = (ctx: MemberCtx, email: string, key: 'joseph' | 'bridget' = 'joseph') =>
  withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, { personId: fixture.people[key], email }))

describe('listInvitesFor', () => {
  // Every member sees the whole tenant's invites, not just their own. Inviting
  // was never curator-only — _sendInvite has no role check and never had one —
  // so a member could always create a pending invite they then could not see
  // listed beside anyone else's. Two members could invite the same relative in
  // turn, each seeing only their own attempt and neither understanding why the
  // second was refused as already-invited.
  //
  // The disclosure this accepts is real and deliberate: a pending invite row
  // carries the invited EMAIL ADDRESS, so every member now reads the address of
  // everyone who has been invited and not yet joined. That is a wider audience
  // for a contact detail than contact_method would give it — mayReadContact
  // gates those by visibility, and this list gates by nothing.
  it('shows a member every invite in the tenant, not only their own', async () => {
    await send(member, 'mine@example.com')
    await send(curator, 'theirs@example.com', 'bridget')
    const rows = await listInvitesFor(member)
    expect(rows.map((r) => r.email).sort()).toEqual(['mine@example.com', 'theirs@example.com'])
  })

  it('shows a curator every invite in the tenant', async () => {
    await send(member, 'mine@example.com')
    await send(curator, 'theirs@example.com', 'bridget')
    const rows = await listInvitesFor(curator)
    expect(rows.map((r) => r.email).sort()).toEqual(['mine@example.com', 'theirs@example.com'])
  })

  it('never shows another tenant\'s invites, even to a curator', async () => {
    const other = await seedSullivanFixture()
    const otherMember = await ctxFor('other@example.com', 'MEMBER', other.tenantId)
    await withTenant(other.tenantId, (tx) => _sendInvite(otherMember, tx, {
      personId: other.people.joseph, email: 'elsewhere@example.com',
    }))
    const rows = await listInvitesFor(curator)
    expect(rows.map((r) => r.email)).not.toContain('elsewhere@example.com')
  })

  // The tenant boundary is the one that still has to hold. Widening the ROLE
  // check is only safe while the TENANT check is untouched, and this list is
  // now the widest read of the invite table in the app — so pin it for a
  // member too, not just for the curator above.
  it('never shows another tenant\'s invites to a member either', async () => {
    const other = await seedSullivanFixture()
    const otherMember = await ctxFor('other@example.com', 'MEMBER', other.tenantId)
    await withTenant(other.tenantId, (tx) => _sendInvite(otherMember, tx, {
      personId: other.people.joseph, email: 'elsewhere@example.com',
    }))
    await send(member, 'mine@example.com')
    const rows = await listInvitesFor(member)
    expect(rows.map((r) => r.email)).toEqual(['mine@example.com'])
  })
})

describe('_revokeInvite', () => {
  it('lets the sender revoke their own pending invite', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(member, { inviteId })
    const row = await inviteRepo.get(fixture.tenantId, inviteId)
    expect(row?.status).toBe('REVOKED')
    expect(row?.revokedBy).toBe(member.user.id)
  })

  it('lets a curator revoke someone else\'s invite', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(curator, { inviteId })
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('REVOKED')
  })

  it('refuses a member revoking another member\'s invite', async () => {
    const { inviteId } = await send(curator, 'theirs@example.com')
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(ActionError)
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('PENDING')
  })

  it('refuses revoking across tenants', async () => {
    const other = await seedSullivanFixture()
    const otherMember = await ctxFor('other@example.com', 'CURATOR', other.tenantId)
    const { inviteId } = await withTenant(other.tenantId, (tx) => _sendInvite(otherMember, tx, {
      personId: other.people.joseph, email: 'elsewhere@example.com',
    }))
    await expect(_revokeInvite(curator, { inviteId })).rejects.toThrow(ActionError)
  })

  it('refuses revoking an already-accepted invite — that would imply removing a member', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    await acceptInvite(token)
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(/already/i)
  })

  // The pre-check reads, then the UPDATE writes; an accept landing in between
  // used to stamp revoked_at onto a consumed row, telling the curator the
  // invite was cancelled while the membership and its session existed. The
  // interleaving is forced rather than raced so the test is deterministic.
  it('refuses when the invite is consumed between the pre-check and the UPDATE', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    const stale = await inviteRepo.get(fixture.tenantId, inviteId)
    await acceptInvite(token)

    // Hand the pre-check the PENDING row it would have seen a moment before
    // the accept landed, so only the UPDATE's WHERE can catch this.
    vi.spyOn(inviteRepo, 'get').mockResolvedValueOnce(stale)
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(/already accepted/i)

    const raw = await adminQuery(`SELECT revoked_at FROM invite WHERE id = $1`, [inviteId])
    expect(raw.rows[0].revoked_at).toBeNull()
    expect((await inviteRepo.get(fixture.tenantId, inviteId))?.status).toBe('ACCEPTED')
  })

  it('refuses revoking twice', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(member, { inviteId })
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(ActionError)
  })

  it('a revoked invite can no longer be accepted', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    await _revokeInvite(member, { inviteId })
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })
})
