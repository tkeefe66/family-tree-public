import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent, _updateUnion, _updateUnionDetails, _endUnion } from '@/lib/actions/family'
import { _softDeletePerson } from '@/lib/actions/person'
import { _takedownPerson } from '@/lib/actions/takedown'
import { UNION_PARTNER_TAKEN_DOWN_MESSAGE } from '@/lib/actions/union-takedown'
import { adminQuery, resetDomainTables } from './helpers/db'

// FINAL REVIEW, Critical. The union page still renders for a member after one
// partner is taken down: getUnionEditBundle nulls `marriage` and `divorce`
// (Task 8b) but the page does not 404, and shouldShowMarriage renders the
// fieldset for a union stored as MARRIAGE whatever those values are. So the
// member sees BLANK date and place inputs over live events, and submitUnionEdit
// keys on a field being present rather than non-empty — Save posts a full
// "clear this" patch, and _setUnionEvent's blank-both branch soft-deletes both
// events. The damage lands on the SURVIVING partner's record, and
// _retractTakedown cannot reverse it (it restores person.deleted_at/deleted_by
// and takedown_contact, nothing else).
//
// Every assertion here is on the raw event rows through the admin pool, never
// through the query layer: the query layer is what hides these rows, so asking
// it whether they survived would compare 0 to 0 (AGENTS.md's RLS-silence trap
// in its non-RLS form).

let memberCtx: MemberCtx
let curatorCtx: MemberCtx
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
  memberCtx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
  // The takedown itself is curator-only (Task 5). The member is who then walks
  // into the union page, which has no role gate at all.
  curatorCtx = { ...memberCtx, role: 'CURATOR' }
})

const liveEvents = (unionId: string, type: string) => adminQuery(
  `SELECT id FROM event
    WHERE subject_type = 'UNION' AND subject_id = $1 AND type = $2 AND deleted_at IS NULL`,
  [unionId, type],
)

/** Kevin and Mary: married, divorced, both facts recorded on the union. */
async function marriedAndDivorced(): Promise<{ unionId: string; spouseId: string }> {
  const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(memberCtx, tx, {
    personId: fixture.people.joseph,
    spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
    unionType: 'MARRIAGE',
    marriedOn: { text: '1962' }, marriedAtText: "St Mary's, Boston",
  }))
  await withTenant(fixture.tenantId, (tx) => _setUnionEvent(memberCtx, tx, {
    unionId: out.unionId, type: 'DIVORCE', date: { text: '1979' }, placeText: 'Boston',
  }))
  return out
}

const takeDown = (personId: string) => withTenant(fixture.tenantId, (tx) => _takedownPerson(
  curatorCtx, tx, {
    personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
  },
))

/** Exactly what submitUnionEdit posts when a member opens the page of a union
 *  with a taken-down partner and presses Save: both sections present (the union
 *  is stored as MARRIAGE, so both render), both blank (the bundle nulled them). */
const blankSave = (unionId: string) => withTenant(fixture.tenantId, (tx) => _updateUnionDetails(
  memberCtx, tx, {
    unionId, type: 'MARRIAGE', isCurrent: true,
    marriage: { date: { text: '' }, placeText: '' },
    divorce: { date: { text: '' }, placeText: '' },
  },
))

describe('a union write while a partner is under a live takedown', () => {
  it('refuses the blank save instead of destroying the surviving partner\'s wedding record', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await takeDown(spouseId)

    await expect(blankSave(unionId)).rejects.toThrow(ActionError)
    await expect(blankSave(unionId)).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    // The point of the whole fix: both events are still there.
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(1)
    expect((await liveEvents(unionId, 'DIVORCE')).rows).toHaveLength(1)
  })

  it('refuses when the taken-down partner is the one whose page the union hangs off', async () => {
    // Slot symmetry: liveForMany is asked about BOTH ids, so it must not
    // matter which of partnerA/partnerB was taken down.
    const { unionId } = await marriedAndDivorced()
    await takeDown(fixture.people.joseph)

    await expect(blankSave(unionId)).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(1)
  })

  it('refuses a non-blank correction too, not just the clearing one', async () => {
    // The blank save is the data-loss path, but editing a taken-down person's
    // wedding date is a write to their record either way.
    const { unionId, spouseId } = await marriedAndDivorced()
    await takeDown(spouseId)

    await expect(withTenant(fixture.tenantId, (tx) => _setUnionEvent(memberCtx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' }, placeText: 'Boston',
    }))).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    const rows = await adminQuery(
      `SELECT date_text FROM event WHERE subject_id = $1 AND type = 'MARRIAGE' AND deleted_at IS NULL`,
      [unionId])
    expect(rows.rows[0].date_text).toBe('1962')
  })

  it('refuses a type-or-status-only save, which sends no event patch at all', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await takeDown(spouseId)

    await expect(withTenant(fixture.tenantId, (tx) => _updateUnion(memberCtx, tx, {
      unionId, isCurrent: false,
    }))).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)
  })

  it('refuses ending the union, which would assert a DEATH on the taken-down partner', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await takeDown(spouseId)

    await expect(withTenant(fixture.tenantId, (tx) => _endUnion(memberCtx, tx, {
      unionId, survivorId: fixture.people.joseph, reason: 'widowed',
    }))).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    const deaths = await adminQuery(
      `SELECT id FROM event WHERE subject_type = 'PERSON' AND subject_id = $1
         AND type = 'DEATH' AND deleted_at IS NULL`, [spouseId])
    expect(deaths.rows).toHaveLength(0)
  })
})

describe('the same writes with an ORDINARILY removed partner', () => {
  // The counterpart that keeps the guard honest: it must key on the takedown
  // row, not on person.deleted_at. Clearing a wedding on a union whose partner
  // was soft-deleted (a duplicate, say) is a deliberate feature — and there the
  // form is seeded with the REAL values, so Save is not a blind write.
  it('still clears the wedding and the divorce', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await withTenant(fixture.tenantId, (tx) => _softDeletePerson(memberCtx, tx, { personId: spouseId }))

    await expect(blankSave(unionId)).resolves.toBeUndefined()

    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
    expect((await liveEvents(unionId, 'DIVORCE')).rows).toHaveLength(0)
  })

  it('still lets the union be ended', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await withTenant(fixture.tenantId, (tx) => _softDeletePerson(memberCtx, tx, { personId: spouseId }))

    await expect(withTenant(fixture.tenantId, (tx) => _endUnion(memberCtx, tx, {
      unionId, survivorId: fixture.people.joseph, reason: 'divorced',
    }))).resolves.toBeUndefined()
  })
})

describe('after the takedown is retracted', () => {
  it('the union is editable again', async () => {
    const { unionId, spouseId } = await marriedAndDivorced()
    await takeDown(spouseId)
    await expect(blankSave(unionId)).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    await adminQuery(
      `UPDATE takedown SET retracted_at = now() WHERE person_id = $1 AND retracted_at IS NULL`,
      [spouseId])

    await expect(blankSave(unionId)).resolves.toBeUndefined()
    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
  })
})
