import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { wrapAction, type MemberCtx } from '@/lib/actions/context'
import { withTenant } from '@/lib/db/tenant'
import { _removeMember, _changeMemberRole } from '@/lib/actions/members'
import { listRecentRevisions } from '@/lib/actions/undo'
import { createSession } from '@/lib/auth/sessions'
import { adminQuery, resetDomainTables } from './helpers/db'

// Removing a membership ends access. It is not a soft delete and not undoable,
// so what it refuses matters as much as what it does.

let fixture: SullivanRefs
let curator: MemberCtx
let plainMember: MemberCtx
let otherCuratorId: string
let memberId: string

const ctxFor = async (userId: string, role: 'CURATOR' | 'MEMBER'): Promise<MemberCtx> => {
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  return { user, tenantId: fixture.tenantId, role, linkedPersonId: null }
}

const addMember = async (email: string, role: 'CURATOR' | 'MEMBER') => {
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`, [email, email])
  const id = u.rows[0].id
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`,
    [fixture.tenantId, id, role])
  return id
}

/** Through a real tenant transaction, the way the action runs in production. */
const removeAs = (ctx: MemberCtx, input: { userId: string }) =>
  withTenant(ctx.tenantId, (tx) => _removeMember(ctx, tx, input))

const memberCount = async () => {
  const r = await adminQuery(
    `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1`, [fixture.tenantId])
  return r.rows[0].n
}

beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
  const curatorId = await addMember('curator@example.com', 'CURATOR')
  otherCuratorId = await addMember('curator2@example.com', 'CURATOR')
  memberId = await addMember('member@example.com', 'MEMBER')
  curator = await ctxFor(curatorId, 'CURATOR')
  plainMember = await ctxFor(memberId, 'MEMBER')
})

describe('_removeMember', () => {
  it('a curator can remove a plain member', async () => {
    const before = await memberCount()
    await removeAs(curator, { userId: memberId })
    expect(await memberCount()).toBe(before - 1)
  })

  // The person stays in the tree: a relative does not stop being one because
  // they no longer have a login.
  it('leaves the account and the tree untouched', async () => {
    await removeAs(curator, { userId: memberId })
    const user = await adminQuery(`SELECT count(*)::int AS n FROM app_user WHERE id = $1`, [memberId])
    expect(user.rows[0].n).toBe(1)
    const people = await adminQuery(
      `SELECT count(*)::int AS n FROM person WHERE tenant_id = $1`, [fixture.tenantId])
    expect(people.rows[0].n).toBeGreaterThan(0)
  })

  it('refuses a plain member trying to remove anyone', async () => {
    const before = await memberCount()
    const result = await wrapAction(() => removeAs(plainMember, { userId: otherCuratorId }))
    expect(result.ok).toBe(false)
    expect(await memberCount()).toBe(before)
  })

  it('refuses removing yourself, however senior', async () => {
    const result = await wrapAction(() => removeAs(curator, { userId: curator.user.id }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/your own access/i)
  })

  it('a curator can remove another curator while one remains', async () => {
    await removeAs(curator, { userId: otherCuratorId })
    const left = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND role = 'CURATOR'`,
      [fixture.tenantId])
    expect(left.rows[0].n).toBe(1)
  })

  // The invariant that actually matters: a tree with no curator has no route to
  // invites, activity, or appointing one.
  it('never leaves the tree without a curator', async () => {
    await adminQuery(
      `DELETE FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [fixture.tenantId, curator.user.id])
    const soleCurator = await ctxFor(otherCuratorId, 'CURATOR')
    // Reaching the last-curator branch needs someone else to be that curator,
    // which self-removal being refused already prevents. Asserted through the
    // action anyway, because the guard is the invariant and not the path to it.
    const result = await wrapAction(() =>
      removeAs(soleCurator, { userId: soleCurator.user.id }))
    expect(result.ok).toBe(false)
    const left = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND role = 'CURATOR'`,
      [fixture.tenantId])
    expect(left.rows[0].n).toBe(1)
  })

  it('refuses someone who is not a member of this tree', async () => {
    const stranger = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('nobody@example.com', 'Nobody') RETURNING id`)
    const result = await wrapAction(() =>
      removeAs(curator, { userId: stranger.rows[0].id }))
    expect(result.ok).toBe(false)
  })
})


// The gaps this closes, each of which was real: no audit trail, no way to change
// a role in the app, and a removed member left signed in.
describe('_removeMember: the record and the session', () => {
  it('writes a revision, so Activity can show who lost access', async () => {
    await removeAs(curator, { userId: memberId })
    const rows = await adminQuery(
      `SELECT field, old_value, new_value, changed_by FROM revision
        WHERE table_name = 'membership' AND record_id = $1`, [memberId])
    expect(rows.rows.length).toBeGreaterThan(0)
    expect(rows.rows[0].changed_by).toBe(curator.user.id)
  })

  // The filter added for the tenant reset hides revisions whose record is gone,
  // and a membership row IS gone once removed — so an uncheckable table has to
  // read as present or this audit entry hides itself.
  it('and Activity actually lists it', async () => {
    await removeAs(curator, { userId: memberId })
    const feed = await withTenant(fixture.tenantId, (tx) => listRecentRevisions(tx))
    const entry = feed.find((r) => r.tableName === 'membership' && r.recordId === memberId)
    expect(entry).toBeDefined()
    expect(entry!.recordExists).toBe(true)
  })

  it('ends their sessions, so removing access signs them out', async () => {
    await createSession(memberId)
    const before = await adminQuery(
      `SELECT count(*)::int AS n FROM session WHERE user_id = $1 AND revoked_at IS NULL`, [memberId])
    expect(before.rows[0].n).toBeGreaterThan(0)

    await removeAs(curator, { userId: memberId })
    const after = await adminQuery(
      `SELECT count(*)::int AS n FROM session WHERE user_id = $1 AND revoked_at IS NULL`, [memberId])
    expect(after.rows[0].n).toBe(0)
  })
})

describe('_changeMemberRole', () => {
  const roleAs = (ctx: MemberCtx, input: { userId: string; role: 'CURATOR' | 'MEMBER' }) =>
    withTenant(ctx.tenantId, (tx) => _changeMemberRole(ctx, tx, input))

  const roleOf = async (userId: string) => {
    const r = await adminQuery(
      `SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2`,
      [fixture.tenantId, userId])
    return r.rows[0]?.role
  }

  it('promotes a member to curator', async () => {
    await roleAs(curator, { userId: memberId, role: 'CURATOR' })
    expect(await roleOf(memberId)).toBe('CURATOR')
  })

  it('demotes a curator while another remains', async () => {
    await roleAs(curator, { userId: otherCuratorId, role: 'MEMBER' })
    expect(await roleOf(otherCuratorId)).toBe('MEMBER')
  })

  it('refuses a plain member changing anyone', async () => {
    const result = await wrapAction(() => roleAs(plainMember, { userId: otherCuratorId, role: 'MEMBER' }))
    expect(result.ok).toBe(false)
    expect(await roleOf(otherCuratorId)).toBe('CURATOR')
  })

  it('refuses changing your own role', async () => {
    const result = await wrapAction(() => roleAs(curator, { userId: curator.user.id, role: 'MEMBER' }))
    expect(result.ok).toBe(false)
    expect(await roleOf(curator.user.id)).toBe('CURATOR')
  })

  it('never demotes the last curator', async () => {
    await roleAs(curator, { userId: otherCuratorId, role: 'MEMBER' })
    // curator is now the only one, and cannot change their own role anyway.
    const result = await wrapAction(() => roleAs(curator, { userId: curator.user.id, role: 'MEMBER' }))
    expect(result.ok).toBe(false)
    const left = await adminQuery(
      `SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND role = 'CURATOR'`,
      [fixture.tenantId])
    expect(left.rows[0].n).toBe(1)
  })

  it('records the change', async () => {
    await roleAs(curator, { userId: memberId, role: 'CURATOR' })
    const rows = await adminQuery(
      `SELECT old_value, new_value FROM revision
        WHERE table_name = 'membership' AND record_id = $1 AND field = 'role'`, [memberId])
    expect(rows.rows.length).toBeGreaterThan(0)
  })
})
