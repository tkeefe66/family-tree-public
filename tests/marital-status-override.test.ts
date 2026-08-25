// tests/marital-status-override.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _updatePerson } from '@/lib/actions/person'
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

describe('marital status override', () => {
  it('defaults to null, meaning derive it', async () => {
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })

  it('stores an override and records a revision so it is undoable', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'SINGLE',
    }))
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBe('SINGLE')

    const rev = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1 AND field = 'marital_status_override'`,
      [fixture.people.joseph])
    expect(rev.rows).toHaveLength(1)
  })

  it('clears back to derived when set to null', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'SINGLE',
    }))
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: null,
    }))
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })

  it('leaves the override untouched when the field is absent from the patch', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'WIDOWED',
    }))
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'unrelated edit',
    }))
    const row = await adminQuery(
      `SELECT marital_status_override, notes FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBe('WIDOWED')
    expect(row.rows[0].notes).toBe('unrelated edit')
  })

  it('is tenant-scoped like the rest of person', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
        personId: other.people.joseph, maritalStatusOverride: 'SINGLE',
      })),
    ).rejects.toThrow()
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [other.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })
})
