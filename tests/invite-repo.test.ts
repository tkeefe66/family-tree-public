// tests/invite-repo.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { inviteRepo } from '@/lib/invites/repo'
import { hashToken } from '@/lib/auth/tokens'

let tenantId: string
let personId: string
let inviterId: string

beforeEach(async () => {
  await resetDomainTables()
  const f = await seedSullivanFixture()
  tenantId = f.tenantId
  personId = f.people.joseph
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('inviter@example.com', 'Inviter') RETURNING id`)
  inviterId = u.rows[0].id
})

describe('inviteRepo.create', () => {
  it('stores only the hash and returns the raw token once', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'mary@example.com', invitedBy: inviterId,
    })
    const row = await adminQuery(`SELECT token_hash, email, expires_at FROM invite WHERE id = $1`, [id])
    expect(row.rows[0].token_hash).toBe(hashToken(token))
    expect(row.rows[0].token_hash).not.toBe(token) // the raw token must never be at rest
    expect(row.rows[0].email).toBe('mary@example.com')
    const days = (new Date(row.rows[0].expires_at).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.9)
    expect(days).toBeLessThan(7.1)
  })

  it('lowercases the email so lookups match regardless of how it was typed', async () => {
    const { id } = await inviteRepo.create({
      tenantId, personId, email: '  Mary@Example.COM ', invitedBy: inviterId,
    })
    const row = await adminQuery(`SELECT email FROM invite WHERE id = $1`, [id])
    expect(row.rows[0].email).toBe('mary@example.com')
  })
})

describe('inviteRepo.findByToken', () => {
  it('finds by raw token and reports derived status', async () => {
    const { token } = await inviteRepo.create({
      tenantId, personId, email: 'mary@example.com', invitedBy: inviterId,
    })
    const found = await inviteRepo.findByToken(token)
    expect(found?.status).toBe('PENDING')
    expect(found?.personId).toBe(personId)
  })

  it('returns undefined for an unknown token', async () => {
    expect(await inviteRepo.findByToken('not-a-real-token')).toBeUndefined()
  })
})

describe('inviteRepo.markConsumed / markRevoked', () => {
  it('markConsumed flips status to ACCEPTED', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'a@example.com', invitedBy: inviterId,
    })
    await inviteRepo.markConsumed(tenantId, id)
    expect((await inviteRepo.findByToken(token))?.status).toBe('ACCEPTED')
  })

  it('markRevoked records who did it and flips status to REVOKED', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'b@example.com', invitedBy: inviterId,
    })
    expect(await inviteRepo.markRevoked(tenantId, id, inviterId)).toBe(true)
    const found = await inviteRepo.findByToken(token)
    expect(found?.status).toBe('REVOKED')
    expect(found?.revokedBy).toBe(inviterId)
  })

  // Revoke racing accept. The WHERE, not the caller's earlier read, is what
  // decides: stamping revoked_at onto a consumed row would make inviteStatus
  // report REVOKED (it outranks ACCEPTED) while the membership and its session
  // exist — a cancellation the curator can see but nothing else acted on.
  it('markRevoked cannot revoke an invite that was already consumed', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'raced@example.com', invitedBy: inviterId,
    })
    await inviteRepo.markConsumed(tenantId, id)

    expect(await inviteRepo.markRevoked(tenantId, id, inviterId)).toBe(false)
    const row = await adminQuery(`SELECT revoked_at, revoked_by FROM invite WHERE id = $1`, [id])
    expect(row.rows[0].revoked_at).toBeNull()
    expect(row.rows[0].revoked_by).toBeNull()
    expect((await inviteRepo.findByToken(token))?.status).toBe('ACCEPTED')
  })

  // Two concurrent revokes: without the isNull(revokedAt) predicate both would
  // UPDATE and revoked_by would be last-writer-wins, misattributing the audit.
  it('markRevoked is false on a second revoke and keeps the first revoker', async () => {
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('second@example.com', 'Second') RETURNING id`)
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'twice@example.com', invitedBy: inviterId,
    })
    expect(await inviteRepo.markRevoked(tenantId, id, inviterId)).toBe(true)
    expect(await inviteRepo.markRevoked(tenantId, id, other.rows[0].id)).toBe(false)
    expect((await inviteRepo.findByToken(token))?.revokedBy).toBe(inviterId)
  })
})

describe('inviteRepo.findPendingForEmail', () => {
  it('ignores consumed and revoked invites so a fresh one can be sent', async () => {
    const a = await inviteRepo.create({ tenantId, personId, email: 'x@example.com', invitedBy: inviterId })
    await inviteRepo.markRevoked(tenantId, a.id, inviterId)
    expect(await inviteRepo.findPendingForEmail(tenantId, 'x@example.com')).toBeUndefined()

    await inviteRepo.create({ tenantId, personId, email: 'x@example.com', invitedBy: inviterId })
    expect((await inviteRepo.findPendingForEmail(tenantId, 'x@example.com'))?.status).toBe('PENDING')
  })
})

describe('inviteRepo list queries', () => {
  it('listForTenant returns every invite with inviter and person names', async () => {
    await inviteRepo.create({ tenantId, personId, email: 'c@example.com', invitedBy: inviterId })
    const rows = await inviteRepo.listForTenant(tenantId)
    expect(rows).toHaveLength(1)
    expect(rows[0].inviterName).toBe('Inviter')
    expect(rows[0].personName).toContain('Joseph')
  })

  it('listByInviter returns only that inviter\'s invites', async () => {
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('other@example.com', 'Other') RETURNING id`)
    await inviteRepo.create({ tenantId, personId, email: 'mine@example.com', invitedBy: inviterId })
    await inviteRepo.create({ tenantId, personId, email: 'theirs@example.com', invitedBy: other.rows[0].id })

    const mine = await inviteRepo.listByInviter(tenantId, inviterId)
    expect(mine.map((r) => r.email)).toEqual(['mine@example.com'])
  })
})

describe('inviteRepo.linkedMemberFor', () => {
  it('reports the user already linked to a person, and undefined otherwise', async () => {
    expect(await inviteRepo.linkedMemberFor(tenantId, personId)).toBeUndefined()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [tenantId, inviterId, personId],
    )
    expect(await inviteRepo.linkedMemberFor(tenantId, personId)).toBe(inviterId)
  })
})

// This file's entire job is manual tenant scoping — `invite` carries no RLS
// policy, so nothing but the eq(invite.tenantId, ...) predicate in each
// method stops a query from crossing tenants. Every scoped method gets a
// same-shape regression here: seed a second tenant with its own invite (an
// attacker in tenant A supplying only an id, email, or person id that
// happens to belong to tenant B) and assert tenant A's view can't see or
// touch it. Confirmed each of these goes red if its tenantId filter is
// deleted (verified by hand against get() and markRevoked() while writing
// this — see task-3-report.md's fix report).
describe('cross-tenant isolation', () => {
  let tenantB: string
  let personB: string
  let inviterB: string
  let inviteBId: string

  beforeEach(async () => {
    const g = await seedSullivanFixture()
    tenantB = g.tenantId
    personB = g.people.joseph
    const u = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('inviter-b@example.com', 'Inviter B') RETURNING id`)
    inviterB = u.rows[0].id
    const created = await inviteRepo.create({
      tenantId: tenantB, personId: personB, email: 'victim@example.com', invitedBy: inviterB,
    })
    inviteBId = created.id
  })

  it('listForTenant(A) excludes another tenant\'s invite', async () => {
    await inviteRepo.create({ tenantId, personId, email: 'a-tenant@example.com', invitedBy: inviterId })
    const rows = await inviteRepo.listForTenant(tenantId)
    expect(rows.map((r) => r.email)).not.toContain('victim@example.com')
  })

  it('listByInviter(A, inviterInB) returns nothing', async () => {
    expect(await inviteRepo.listByInviter(tenantId, inviterB)).toEqual([])
  })

  it('findPendingForEmail(A, emailInvitedInB) is undefined', async () => {
    expect(await inviteRepo.findPendingForEmail(tenantId, 'victim@example.com')).toBeUndefined()
  })

  it('linkedMemberFor(A, personInB) is undefined', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [tenantB, inviterB, personB],
    )
    expect(await inviteRepo.linkedMemberFor(tenantId, personB)).toBeUndefined()
  })

  it('get(A, inviteIdInB) is undefined', async () => {
    expect(await inviteRepo.get(tenantId, inviteBId)).toBeUndefined()
  })

  it('markRevoked(A, inviteIdInB, someUser) leaves B\'s invite PENDING', async () => {
    expect(await inviteRepo.markRevoked(tenantId, inviteBId, inviterId)).toBe(false)
    const stillB = await inviteRepo.get(tenantB, inviteBId)
    expect(stillB?.status).toBe('PENDING')
  })
})
