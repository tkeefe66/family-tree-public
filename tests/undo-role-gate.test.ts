import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { personRepo } from '@/lib/db/repos'
import { type MemberCtx } from '@/lib/actions/context'
import { _updatePerson } from '@/lib/actions/person'
import { _undoRevision } from '@/lib/actions/undo'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

/** Undo is curator-only, enforced in the ACTION rather than on the page.
 *
 *  Why this file exists. `docs/DEFERRALS-single-user.md` D2 recorded, from
 *  2026-08-14, that `_undoRevision` never read `ctx.role` and that the only
 *  guard was the `notFound()` on the Activity page. Two things then made that
 *  live rather than theoretical:
 *
 *    1. P2's Task 10 shipped MEMBERSHIP_ROLE_BLURB, which tells every reader of
 *       /members that a Curator specifically can "undo changes". That turned an
 *       unstated rule into a user-facing promise.
 *    2. Production gained two MEMBER accounts on 2026-08-17, so a person who is
 *       not a curator actually exists to break the promise.
 *
 *  `submitUndo` (t/[slug]/_components/undo-actions.ts) is a 'use server' export
 *  and therefore an independently reachable POST — a member handed a revisionId
 *  by the removal banner on person/[id]/details could call it directly. A page
 *  gate cannot stop that; only the action can, which is why the check lives
 *  beside the other role checks in src/lib/actions and not in the route.
 *
 *  The role fixtures in tests/undo.test.ts and tests/undo-checked-write.test.ts
 *  were flipped from MEMBER to CURATOR in the same commit. They were never
 *  asserting that a member may undo — those 45 tests exercise undo MECHANICS
 *  and picked a role arbitrarily. This file is where the role itself is the
 *  subject, so that the mechanics tests staying green can never be mistaken for
 *  evidence about permissions. */

let tenantId: string
let curatorCtx: MemberCtx
let memberCtx: MemberCtx

async function makeUser(email: string): Promise<string> {
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
    [email, email.split('@')[0]],
  )
  return u.rows[0].id
}

beforeEach(async () => {
  await resetDomainTables()
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Gate Family', 'gate-family') RETURNING id`)
  tenantId = t.rows[0].id

  const curatorId = await makeUser('curator@example.com')
  const memberId = await makeUser('member@example.com')
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
    [tenantId, curatorId])
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [tenantId, memberId])

  const [curator] = await db.select().from(appUser).where(eq(appUser.id, curatorId))
  const [member] = await db.select().from(appUser).where(eq(appUser.id, memberId))
  curatorCtx = { user: curator, tenantId, role: 'CURATOR', linkedPersonId: null }
  memberCtx = { user: member, tenantId, role: 'MEMBER', linkedPersonId: null }
})

/** Creates a person, changes their sex, and returns (personId, revisionId) for
 *  the change — the smallest thing that is undoable. Written by the CURATOR so
 *  that a member's refusal below is unambiguously about undoing rather than
 *  about who made the original edit. */
async function undoableChange(): Promise<{ personId: string; revisionId: string }> {
  const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: TEST_ACTOR, tenantId, sexAtBirth: 'U' }))
  await withTenant(tenantId, (tx) =>
    _updatePerson(curatorCtx, tx, { personId: p.id, sex: 'F' }))
  const row = await adminQuery(
    `SELECT id FROM revision WHERE record_id = $1 AND field = 'sex_at_birth'
     ORDER BY changed_at DESC LIMIT 1`, [p.id])
  expect(row.rowCount).toBe(1)
  return { personId: p.id, revisionId: row.rows[0].id }
}

async function sexOf(personId: string): Promise<string> {
  const r = await adminQuery(`SELECT sex_at_birth FROM person WHERE id = $1`, [personId])
  return r.rows[0].sex_at_birth
}

describe('undo is curator-only', () => {
  it('refuses a MEMBER', async () => {
    const { revisionId } = await undoableChange()
    await expect(withTenant(tenantId, (tx) =>
      _undoRevision(memberCtx, tx, { revisionId }),
    )).rejects.toThrow('Only a curator can undo changes in this tree.')
  })

  // The refusal has to happen before any write, not after one that then rolls
  // back — a member must not be able to move the row at all. Asserting the
  // stored value directly is what makes this bite: an implementation that
  // undid first and threw afterwards would pass the test above and fail this
  // one.
  it('leaves the record untouched when a MEMBER is refused', async () => {
    const { personId, revisionId } = await undoableChange()
    expect(await sexOf(personId)).toBe('F')
    await expect(withTenant(tenantId, (tx) =>
      _undoRevision(memberCtx, tx, { revisionId }),
    )).rejects.toThrow()
    expect(await sexOf(personId)).toBe('F')
  })

  // The other half of the gate: it must not refuse everyone. Without this, a
  // blanket `throw` would satisfy both tests above.
  it('allows a CURATOR, and the undo actually lands', async () => {
    const { personId, revisionId } = await undoableChange()
    const result = await withTenant(tenantId, (tx) =>
      _undoRevision(curatorCtx, tx, { revisionId }))
    expect(result).toEqual({ undone: true })
    expect(await sexOf(personId)).toBe('U')
  })

  // The promise this gate exists to keep is the one rendered on /members. If
  // that copy is ever reworded away from "undo changes", this test is the
  // thing that should be reconsidered alongside it — so it is pinned here
  // rather than left as a comment.
  it('matches the capability /members advertises for a Curator', async () => {
    const { MEMBERSHIP_ROLE_BLURB } = await import(
      '@/app/(authed)/t/[slug]/members/role-label')
    expect(MEMBERSHIP_ROLE_BLURB.CURATOR).toContain('undo changes')
    expect(MEMBERSHIP_ROLE_BLURB.MEMBER).not.toContain('undo')
  })
})
