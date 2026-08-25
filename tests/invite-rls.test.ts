// tests/invite-rls.test.ts
//
// Deferred from the phase-1b gate: until invites existed the app could only
// ever put one member in one tenant, so "tenant A cannot see tenant B" was
// theoretical. It is not any more.
//
// Distinct from tests/rls-isolation.test.ts, which builds two bare tenants by
// hand (one person each) and checks the policy's coarse edges: an unscoped
// read, an INSERT naming the wrong tenant, a DELETE. This file runs the real
// seedSullivanFixture twice — two fully populated tenants sharing every table
// — and goes after what that leaves open:
//   * the application query layer (listPeople), not a bare tx.select
//   * a targeted read of a row whose id the attacker already knows
//   * UPDATE, which rls-isolation never exercises: its USING half (cannot
//     touch another tenant's row) and its WITH CHECK half (cannot hand your
//     own row to another tenant)
//   * `invite`, which is deliberately outside RLS, so its isolation rests on
//     explicit tenantId filters that no policy would catch if they were lost
//
// Every assertion here is paired with a control that would fail if the thing
// being asserted were vacuous: the hidden row is proven to exist first (via
// the owner connection, which bypasses RLS), and every "returns nothing"
// check has a sibling "returns exactly this" check running the same code
// path. An isolation test that cannot go red manufactures confidence.
import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { listPeople } from '@/lib/db/queries/profile'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { inviteRepo } from '@/lib/invites/repo'
import { adminQuery, resetDomainTables } from './helpers/db'

let a: SullivanRefs
let b: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  a = await seedSullivanFixture()
  b = await seedSullivanFixture()
})

// drizzle wraps the pg driver error; the Postgres text ("new row violates
// row-level security policy") sits on `.cause`. Same reason as the helper in
// rls-isolation.test.ts — kept local so neither file's assertions depend on
// the other's helpers.
function messageChain(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  while (cur instanceof Error) {
    parts.push(cur.message)
    cur = cur.cause
  }
  return parts.join(' | ')
}

async function makeUser(email: string, name: string): Promise<string> {
  const res = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`, [email, name])
  return (res.rows[0] as { id: string }).id
}

async function adminPersonTenant(personId: string): Promise<string | undefined> {
  const res = await adminQuery(`SELECT tenant_id FROM person WHERE id = $1`, [personId])
  return (res.rows[0] as { tenant_id: string } | undefined)?.tenant_id
}

describe('cross-tenant isolation with two real tenants', () => {
  it('a tenant-scoped read never returns the other tenant\'s people', async () => {
    const peopleA = await withTenant(a.tenantId, (tx) => listPeople(tx))
    const peopleB = await withTenant(b.tenantId, (tx) => listPeople(tx))

    // Both tenants hold the same fixture, so neither list can be empty and the
    // owner connection must see the union. Without this, "A did not see B" is
    // satisfied by a query that sees nothing at all.
    expect(peopleA.length).toBeGreaterThan(0)
    expect(peopleB).toHaveLength(peopleA.length)
    const total = await adminQuery(`SELECT count(*)::int AS n FROM person`)
    expect((total.rows[0] as { n: number }).n).toBe(peopleA.length + peopleB.length)

    const idsA = new Set(peopleA.map((p) => p.id))
    const idsB = new Set(peopleB.map((p) => p.id))
    expect(idsA.has(a.people.joseph)).toBe(true)
    expect(idsA.has(b.people.joseph)).toBe(false)
    expect(idsB.has(b.people.joseph)).toBe(true)
    expect(idsB.has(a.people.joseph)).toBe(false)
  })

  it('RLS hides another tenant\'s person even when its id is known exactly', async () => {
    // The row must genuinely exist, or the zero below proves nothing.
    expect(await adminPersonTenant(b.people.joseph)).toBe(b.tenantId)

    const { theirs, ours } = await withTenant(a.tenantId, async (tx) => {
      const hit = await tx.execute(sql`SELECT id FROM person WHERE id = ${b.people.joseph}`)
      const own = await tx.execute(sql`SELECT id FROM person WHERE id = ${a.people.joseph}`)
      return { theirs: hit.rows.length, ours: own.rows.length }
    })

    expect(theirs).toBe(0)
    // Identical statement shape against A's own row: the zero above is the
    // policy filtering, not a malformed query or a bad id.
    expect(ours).toBe(1)
  })

  it('a write from inside tenant A cannot touch a tenant-B row', async () => {
    // USING half of the policy. A read-only test leaves this untested, and a
    // policy that filtered SELECT but not UPDATE would still let A vandalise B.
    const { crossed, own } = await withTenant(a.tenantId, async (tx) => {
      const bad = await tx.execute(
        sql`UPDATE person SET notes = 'crossed' WHERE id = ${b.people.joseph}`)
      const good = await tx.execute(
        sql`UPDATE person SET notes = 'own' WHERE id = ${a.people.joseph}`)
      return { crossed: bad.rowCount, own: good.rowCount }
    })

    expect(crossed).toBe(0)
    // Control: the same UPDATE inside the same transaction does reach A's row,
    // so zero above is the policy and not a no-op statement.
    expect(own).toBe(1)

    const after = await adminQuery(`SELECT notes FROM person WHERE id = $1`, [b.people.joseph])
    expect((after.rows[0] as { notes: string | null }).notes).toBeNull()
  })

  it('RLS refuses to let tenant A hand one of its own rows to tenant B', async () => {
    // WITH CHECK half: USING passes (the row is A's) but the post-image is B's.
    // This is how a leak would be laundered — reassign, then read as B.
    let threw = false
    try {
      await withTenant(a.tenantId, (tx) => tx.execute(
        sql`UPDATE person SET tenant_id = ${b.tenantId} WHERE id = ${a.people.liam}`))
    } catch (err) {
      threw = true
      expect(messageChain(err)).toMatch(/row-level security|policy/i)
    }
    expect(threw).toBe(true)
    expect(await adminPersonTenant(a.people.liam)).toBe(a.tenantId)
  })
})

describe('invite scoping across two real tenants', () => {
  let inviterA: string
  let inviterB: string

  beforeEach(async () => {
    inviterA = await makeUser('inviter-a@example.com', 'Inviter A')
    inviterB = await makeUser('inviter-b@example.com', 'Inviter B')
  })

  it('every list query returns each tenant only its own invites', async () => {
    await inviteRepo.create({
      tenantId: a.tenantId, personId: a.people.liam, email: 'liam@example.com', invitedBy: inviterA,
    })
    const madeInB = await inviteRepo.create({
      tenantId: b.tenantId, personId: b.people.emma, email: 'emma@example.com', invitedBy: inviterB,
    })

    const listA = await inviteRepo.listForTenant(a.tenantId)
    const listB = await inviteRepo.listForTenant(b.tenantId)
    // Symmetric, so a filter that returned everything fails just as loudly as
    // one that returned nothing.
    expect(listA.map((r) => r.email)).toEqual(['liam@example.com'])
    expect(listB.map((r) => r.email)).toEqual(['emma@example.com'])

    // listWhere joins person_name, which IS under RLS, inside withTenant(). A
    // null name here would mean that transaction was scoped to the wrong
    // tenant — the join would silently match nothing rather than error.
    expect(listA[0].personName).toBe('Liam Sullivan')
    expect(listB[0].personName).toBe('Emma Chen')
    expect(listA[0].inviterName).toBe('Inviter A')

    expect(await inviteRepo.listByInviter(a.tenantId, inviterB)).toEqual([])
    expect((await inviteRepo.listByInviter(b.tenantId, inviterB)).map((r) => r.id))
      .toEqual([madeInB.id])
    expect(await inviteRepo.get(a.tenantId, madeInB.id)).toBeUndefined()
    expect((await inviteRepo.get(b.tenantId, madeInB.id))?.id).toBe(madeInB.id)
  })

  it('the same address invited to both tenants resolves to the right invite in each', async () => {
    // The realistic collision once a person can belong to two family trees.
    // Without the tenantId filter findPendingForEmail returns whichever row
    // Postgres hands back first — right shape, wrong tenant, no error.
    const inA = await inviteRepo.create({
      tenantId: a.tenantId, personId: a.people.liam, email: 'shared@example.com', invitedBy: inviterA,
    })
    const inB = await inviteRepo.create({
      tenantId: b.tenantId, personId: b.people.liam, email: 'shared@example.com', invitedBy: inviterB,
    })

    const foundA = await inviteRepo.findPendingForEmail(a.tenantId, 'shared@example.com')
    const foundB = await inviteRepo.findPendingForEmail(b.tenantId, 'shared@example.com')
    expect(foundA?.id).toBe(inA.id)
    expect(foundB?.id).toBe(inB.id)
    expect(foundA?.personId).toBe(a.people.liam)
    expect(foundB?.personId).toBe(b.people.liam)
  })

  it('a membership in tenant B is invisible to tenant A', async () => {
    // linkedMemberFor gates re-inviting someone who already joined; a leak here
    // would let tenant A learn that a person id it guessed is a member of B.
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id)
       VALUES ($1, $2, 'MEMBER', $3)`,
      [b.tenantId, inviterB, b.people.emma],
    )
    expect(await inviteRepo.linkedMemberFor(a.tenantId, b.people.emma)).toBeUndefined()
    // Control: the row is there and the query does find it under its own tenant.
    expect(await inviteRepo.linkedMemberFor(b.tenantId, b.people.emma)).toBe(inviterB)
  })
})
