import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { getFocusBundle, getPersonBundle } from '@/lib/db/queries/profile'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent } from '@/lib/actions/family'
import { _createPerson, _updatePerson, _addName, _addEvent } from '@/lib/actions/person'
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

const bundle = (id: string) => withTenant(fixture.tenantId, (tx) => getPersonBundle(tx, id))

// Do NOT reach for a fixture person here expecting them to be union-free:
// `liam` is already in a PARTNERSHIP with `emma` (sullivan.ts:215), so he
// derives PARTNERED, not UNKNOWN. Create a standalone person instead — the
// test then states its own preconditions rather than depending on fixture
// topology that may change.
const loner = async () => {
  const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
    given: 'Solo', sex: 'U',
  }))
  return personId
}

describe('profile marital status', () => {
  it('is UNKNOWN and derived for someone with no unions', async () => {
    const b = await bundle(await loner())
    expect(b?.maritalStatus).toBe('UNKNOWN')
    expect(b?.maritalStatusIsDerived).toBe(true)
  })

  it('becomes MARRIED once a marriage union exists', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    expect((await bundle(id))?.maritalStatus).toBe('MARRIED')
  })

  it('derives PARTNERED from the fixture partnership', async () => {
    expect((await bundle(fixture.people.liam))?.maritalStatus).toBe('PARTNERED')
  })

  it('reports an override as not derived', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: id, maritalStatusOverride: 'SINGLE',
    }))
    const b = await bundle(id)
    expect(b?.maritalStatus).toBe('SINGLE')
    expect(b?.maritalStatusIsDerived).toBe(false)
  })

  it('exposes the marriage date and place on the union', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: '1998' }, marriedAtText: 'Dublin',
    }))
    const b = await bundle(id)
    expect(b?.ownUnions[0].marriage).toMatchObject({ dateText: '1998', placeText: 'Dublin' })
  })

  // Task 9: person/[id]/page.tsx's maiden-name prompt gates on
  // FocusBundle.unions[].type === 'MARRIAGE', not on `marriage !== null` —
  // capture-first means a MARRIAGE union with neither date nor place writes
  // no event at all, so `marriage` reads null here too. Using `marriage` as
  // the gate would have silently dropped the prompt for every undated
  // marriage; this pins the field the prompt actually depends on.
  it('reports MARRIAGE as the union type on the focus bundle, even with no date or place', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    const b = await withTenant(fixture.tenantId, (tx) => getFocusBundle(tx, id))
    expect(b?.graph.focusUnions[0]).toMatchObject({ type: 'MARRIAGE', marriage: null })
  })

  it('derives the maiden name from a preferred MARRIED name over a BIRTH name', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const b = await bundle(fixture.people.emma)
    // emma's BIRTH surname in the fixture is 'Chen' (sullivan.ts:205).
    expect(b?.maidenName).toBe('Chen')
  })

  it('has no maiden name when the preferred name is the birth name', async () => {
    expect((await bundle(fixture.people.emma))?.maidenName).toBeNull()
  })

  // The remaining tests exist because a mutation check found the three
  // riskiest facts in this task unexercised: hardcoding partnerHasDeath or
  // hasDivorceEvent to false, or deleting the different-surname comparison,
  // left the seven tests above all green.

  // partnerHasDeath must read the OTHER slot of the union, and BOTH
  // directions matter: the subject is partner_a here and partner_b there. An
  // "anyone in this union has died" implementation passes the survivor's
  // assertion and fails the deceased's.
  it('makes the survivor WIDOWED and the deceased still MARRIED', async () => {
    const id = await loner()
    const { spouseId } = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: spouseId, type: 'DEATH',
      date: { text: '2020' }, makePreferred: true,
    }))
    expect((await bundle(id))?.maritalStatus).toBe('WIDOWED')
    // Reading from the dead partner's side, the OTHER partner is alive.
    expect((await bundle(spouseId))?.maritalStatus).toBe('MARRIED')
  })

  it('derives DIVORCED from a DIVORCE event recorded on the union', async () => {
    const id = await loner()
    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    // Through the real action, not a raw insert: this is what proves the
    // query reads events whose subjectType is 'UNION' keyed by union id.
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'DIVORCE', date: { text: '2010' }, placeText: '',
    }))
    expect((await bundle(id))?.maritalStatus).toBe('DIVORCED')
  })

  // The 'preferred name is the birth name' test above returns early on
  // type !== 'MARRIED' and never reaches the surname comparison. This one
  // does: a woman who married a man with her own surname has no maiden name
  // to show — null, never '' and never the surname itself.
  it('has no maiden name when the married surname equals the birth surname', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Chen',
      makePreferred: true,
    }))
    expect((await bundle(fixture.people.emma))?.maidenName).toBeNull()
  })

  it('derives the same status on the focus bundle', async () => {
    const b = await withTenant(fixture.tenantId, (tx) => getFocusBundle(tx, fixture.people.liam))
    expect(b?.maritalStatus).toBe('PARTNERED')
    expect(b?.maritalStatusIsDerived).toBe(true)
    expect(b?.maidenName).toBeNull()
  })
})
