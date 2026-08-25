import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _createPerson } from '@/lib/actions/person'
import { _addParent } from '@/lib/actions/family'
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

const birthOf = (personId: string) => adminQuery(
  `SELECT e.date_text, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_id = $1 AND e.type = 'BIRTH'`, [personId])

describe('birthplace on create', () => {
  it('attaches the place to the birth event', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birth: { text: '1901' }, birthPlaceText: 'Cork, Ireland',
    }))
    const row = await birthOf(personId)
    expect(row.rows[0].place).toBe('Cork, Ireland')
    expect(row.rows[0].date_text).toBe('1901')
  })

  // Capture-first: a birthplace alone is worth recording even with no date.
  it('creates a birth event for a place with no date', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birthPlaceText: 'Cork, Ireland',
    }))
    const row = await birthOf(personId)
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].place).toBe('Cork, Ireland')
    expect(row.rows[0].date_text).toBeNull()
  })

  it('creates no birth event when both date and place are empty', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birthPlaceText: '   ',
    }))
    expect((await birthOf(personId)).rows).toHaveLength(0)
  })

  it('reuses an existing place rather than duplicating it', async () => {
    await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'A', sex: 'U', birthPlaceText: 'Cork, Ireland',
    }))
    await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'B', sex: 'U', birthPlaceText: 'Cork, Ireland',
    }))
    const places = await adminQuery(
      `SELECT count(*)::int AS n FROM place WHERE raw_text = 'Cork, Ireland'`)
    expect(places.rows[0].n).toBe(1)
  })

  // NewOrExisting funnels through resolvePerson into _createPerson, so every
  // add-relative flow inherits this for free — assert it rather than assume it.
  it('flows through the add-relative path too', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      childId: fixture.people.joseph,
      parent: { given: 'Nora', sex: 'F', birthPlaceText: 'Galway' },
    }))
    const row = await birthOf(out.parentId)
    expect(row.rows[0].place).toBe('Galway')
  })
})
