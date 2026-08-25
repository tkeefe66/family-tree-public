import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addName } from '@/lib/actions/person'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

describe('maiden name workflow', () => {
  it('keeps the birth name and demotes its preference', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const names = await adminQuery(
      `SELECT type, surname, is_preferred FROM person_name WHERE person_id = $1 ORDER BY created_at`,
      [fixture.people.emma])
    expect(names.rows).toHaveLength(2)
    // The maiden name survives — 'Chen' is emma's fixture birth surname.
    expect(names.rows[0]).toMatchObject({ type: 'BIRTH', surname: 'Chen', is_preferred: false })
    expect(names.rows[1]).toMatchObject({ type: 'MARRIED', surname: 'Keefe', is_preferred: true })
  })

  // Scoped to the one row this action must demote — not a bare COUNT(*) over
  // the whole table, which `seedSullivanFixture` already makes non-zero on
  // its own (joseph's ANGLICIZED-over-BIRTH demotion in beforeEach writes a
  // person_name revision before this test's action ever runs; see
  // sullivan.ts:190-193). An unscoped count would pass even if THIS
  // person's demotion silently stopped being recorded.
  it('records revisions so the change is undoable', async () => {
    const [birthName] = (await adminQuery(
      `SELECT id FROM person_name WHERE person_id = $1 AND type = 'BIRTH'`,
      [fixture.people.emma])).rows
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const revs = await adminQuery(
      `SELECT old_value, new_value FROM revision
       WHERE table_name = 'person_name' AND record_id = $1 AND field = 'is_preferred'`,
      [birthName.id])
    expect(revs.rows).toHaveLength(1)
    expect(revs.rows[0]).toMatchObject({ old_value: true, new_value: false })
  })
})
