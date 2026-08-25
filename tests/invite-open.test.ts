// tests/invite-open.test.ts
//
// OPEN invites: a link carrying no email address, joined by whoever opens it
// and then signs in. The address-bound path is covered by invite-send.test.ts;
// what matters here is that the two populations stay separate — every guard
// keyed on invite.email must MISS for an open invite rather than match
// something, and the two accept functions must each refuse the other's kind.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq, and } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser, membership, tenant } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, acceptInvite, acceptOpenInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { treePath } from '@/lib/paths'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

async function makeUser(email: string): Promise<string> {
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
    [email, email.split('@')[0]],
  )
  return r.rows[0].id
}

beforeEach(async () => {
  await resetDomainTables()
  sent = []
  setTransportForTests(async (m) => { sent.push(m) })
  const actorId = await makeUser('actor@example.com')
  fixture = await seedSullivanFixture({ legacyOpenInvites: true })
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, actorId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, actorId))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

afterEach(() => setTransportForTests(null))

const openInvite = (personId: string = fixture.people.joseph) =>
  withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, { personId, deliver: 'link' }))

describe('_sendInvite — open invites', () => {
  it('mints a link with no address bound to it, and sends no email', async () => {
    const out = await openInvite()
    expect(out.link).toContain('/invite/accept?token=')
    expect(sent).toHaveLength(0)

    const row = await inviteRepo.get(fixture.tenantId, out.inviteId)
    expect(row?.status).toBe('PENDING')
    expect(row?.email).toBeNull()
    expect(row?.personId).toBe(fixture.people.joseph)
  })

  it('still refuses a person who is already claimed', async () => {
    const userId = await makeUser('claimant@example.com')
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id)
       VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, userId, fixture.people.joseph],
    )
    await expect(openInvite()).rejects.toBeInstanceOf(ActionError)
  })

  it('still refuses a person who has been removed from the tree', async () => {
    await adminQuery(`UPDATE person SET deleted_at = now() WHERE id = $1`, [fixture.people.joseph])
    await expect(openInvite()).rejects.toBeInstanceOf(ActionError)
  })

  // The email uniqueness index cannot do this job: a unique index treats every
  // NULL as distinct, so without invite_live_open_person_unique any number of
  // live open links for one person would be permitted.
  it('permits only one live open invite per person', async () => {
    await openInvite()
    await expect(openInvite()).rejects.toBeInstanceOf(ActionError)
  })

  it('permits open invites for DIFFERENT people at the same time', async () => {
    await openInvite(fixture.people.joseph)
    const second = await openInvite(fixture.people.bridget)
    expect(second.link).toContain('/invite/accept?token=')
  })

  // The two populations must not collide: an address-bound invite occupies the
  // (tenant, email) slot, an open one occupies the (tenant, person) slot.
  it('does not collide with an addressed invite for the same person', async () => {
    await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.bridget, email: 'someone@example.com',
    }))
    const out = await openInvite(fixture.people.bridget)
    const row = await inviteRepo.get(fixture.tenantId, out.inviteId)
    expect(row?.email).toBeNull()
  })

  it('refuses the email path when no address is given', async () => {
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, deliver: 'email',
      })),
    ).rejects.toBeInstanceOf(ActionError)
    expect(sent).toHaveLength(0)
  })
})

describe('_sendInvite — open invites on a non-legacy tenant', () => {
  it('refuses an addressless invite', async () => {
    const newTenant = await seedSullivanFixture({ legacyOpenInvites: false })
    const actorId = await makeUser('newtenant-actor@example.com')
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [newTenant.tenantId, actorId],
    )
    const [user] = await db.select().from(appUser).where(eq(appUser.id, actorId))
    const newCtx: MemberCtx = {
      user, tenantId: newTenant.tenantId, role: 'MEMBER', linkedPersonId: null,
    }

    await expect(
      withTenant(newTenant.tenantId, (tx) => _sendInvite(
        newCtx, tx, { personId: newTenant.people.joseph, deliver: 'link' },
      )),
    ).rejects.toThrow(/requires an email address/i)

    const outstanding = await inviteRepo.findPendingOpenForPerson(
      newTenant.tenantId, newTenant.people.joseph,
    )
    expect(outstanding).toBeUndefined()
  })

  it('still allows an address-bound link invite (D22 unchanged)', async () => {
    const newTenant = await seedSullivanFixture({ legacyOpenInvites: false })
    const actorId = await makeUser('newtenant-actor2@example.com')
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [newTenant.tenantId, actorId],
    )
    const [user] = await db.select().from(appUser).where(eq(appUser.id, actorId))
    const newCtx: MemberCtx = {
      user, tenantId: newTenant.tenantId, role: 'MEMBER', linkedPersonId: null,
    }

    const out = await withTenant(newTenant.tenantId, (tx) => _sendInvite(
      newCtx, tx, { personId: newTenant.people.joseph, email: 'texted@example.com', deliver: 'link' },
    ))
    expect(out.link).toContain('/invite/accept?token=')
  })
})

describe('acceptOpenInvite', () => {
  it('binds the signed-in account to the invited person and consumes the invite', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    const joinerId = await makeUser('joiner@example.com')

    await acceptOpenInvite(token, joinerId)

    const [m] = await db.select().from(membership).where(and(
      eq(membership.tenantId, fixture.tenantId), eq(membership.userId, joinerId)))
    expect(m?.linkedPersonId).toBe(fixture.people.joseph)
    expect(m?.role).toBe('MEMBER')

    const row = await inviteRepo.get(fixture.tenantId, out.inviteId)
    expect(row?.status).toBe('ACCEPTED')
  })

  // The slug is what the /t/<slug> route move added to this return, and it is
  // the only thing deciding WHERE a fresh joiner lands: completeOpenAccept
  // redirects straight to treePath(slug) without re-deriving it. A slug from
  // any tenant but the one just joined sends them to a tree they are not in,
  // which the route gate answers with a 404 — a dead end at the end of an
  // invite. Asserting it against the membership row rather than against the
  // fixture's own slug means a wrong-tenant lookup cannot agree with itself.
  it('returns the slug of the tenant the membership was actually created in', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    const joinerId = await makeUser('lands@example.com')
    // A second tenant exists, so "some tenant's slug" and "THIS tenant's slug"
    // are different answers and a wrong-tenant derivation cannot pass by luck.
    await seedSullivanFixture()

    const accepted = await acceptOpenInvite(token, joinerId)

    const [m] = await db.select().from(membership).where(eq(membership.userId, joinerId))
    const [t] = await db.select().from(tenant).where(eq(tenant.id, m.tenantId))
    expect(accepted.slug).toBe(t.slug)
    expect(treePath(accepted.slug)).toBe(`/t/${t.slug}/tree`)
  })

  // The whole security argument for adopting the session here is that the
  // caller already proved that identity upstream. Nothing about WHICH account
  // is checked against the invite, because an open invite names none.
  it('binds whichever account is signed in — the link is the only authority', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    const strangerId = await makeUser('stranger@example.com')

    await acceptOpenInvite(token, strangerId)

    const [m] = await db.select().from(membership).where(and(
      eq(membership.tenantId, fixture.tenantId), eq(membership.userId, strangerId)))
    expect(m?.linkedPersonId).toBe(fixture.people.joseph)
  })

  it('refuses a token that has already been consumed', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    await acceptOpenInvite(token, await makeUser('first@example.com'))
    await expect(
      acceptOpenInvite(token, await makeUser('second@example.com')),
    ).rejects.toBeInstanceOf(ActionError)
  })

  it('refuses once someone else holds that person', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    const claimantId = await makeUser('claimant@example.com')
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id)
       VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, claimantId, fixture.people.joseph],
    )
    await expect(
      acceptOpenInvite(token, await makeUser('late@example.com')),
    ).rejects.toBeInstanceOf(ActionError)
  })

  it('refuses an account already in this tree as someone else', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    const existingId = await makeUser('already@example.com')
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id)
       VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, existingId, fixture.people.bridget],
    )
    await expect(acceptOpenInvite(token, existingId)).rejects.toBeInstanceOf(ActionError)
  })
})

// Each accept function refuses the other's kind of invite. These are the two
// halves of one invariant: acceptInvite binds to the invited address and
// ignores the session, acceptOpenInvite adopts the session because there is no
// address. Letting either handle the other's rows would silently discard the
// property the split exists to protect.
describe('the two accept paths do not cross', () => {
  it('acceptInvite refuses an open invite rather than adopting the session', async () => {
    const out = await openInvite()
    const token = out.link!.split('token=')[1]
    await expect(acceptInvite(token)).rejects.toThrow(/acceptOpenInvite/)
  })

  it('acceptOpenInvite refuses an addressed invite rather than rebinding it', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'mary@example.com', deliver: 'link',
    }))
    const token = out.link!.split('token=')[1]
    await expect(
      acceptOpenInvite(token, await makeUser('someone@example.com')),
    ).rejects.toThrow(/acceptInvite/)
  })
})
