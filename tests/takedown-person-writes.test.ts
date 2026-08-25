import { describe, it, expect, beforeEach } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos'
import { personName } from '@/lib/db/schema'
import { ActionError } from '@/lib/actions/context'
import { _updatePerson, _setPreferredName, _updateEvent, _addEvent } from '@/lib/actions/person'
import { _takedownPerson } from '@/lib/actions/takedown'
import { UNION_PARTNER_TAKEN_DOWN_MESSAGE } from '@/lib/actions/union-takedown'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedTenantWithCurator, seedUnion, type SeededCuratorTenant } from './helpers/fixtures'

// FINAL REVIEW, item 3. Three write paths in actions/person.ts had no liveness
// check anywhere in their call chain while their read paths were closed by Task
// 8b, and their own siblings (_addName, _updateName, _addEvent) already had one.
// A MEMBER holding a personId, nameId or eventId — a stale page, a bookmark, an
// RSC payload rendered before the takedown — could POST to them and rewrite the
// record of someone who asked to be removed, each write landing in the
// append-only revision table with old and new values in the clear.
//
// The refusal is requireLivePerson's, so it covers an ORDINARY soft delete too.
// That is not a side effect to apologise for: it is exactly what the siblings
// already do, and the counterparts below pin it so nobody "fixes" it later.

const REMOVED = 'That person has been removed from the tree.'

let t: SeededCuratorTenant
let nameId: string
let eventId: string

beforeEach(async () => {
  await resetDomainTables()
  t = await seedTenantWithCurator()
  // Both ids are minted while the person is still live — that is the point:
  // this is what a page rendered a moment before the takedown hands back.
  await adminQuery(
    `INSERT INTO person_name (tenant_id, person_id, type, given, surname, is_preferred, created_by)
     VALUES ($1, $2, 'BIRTH', 'Kevin', 'Keefe', false, $3) RETURNING id`,
    [t.tenantId, t.personId, t.curatorId])
  const [row] = await withTenant(t.tenantId, (tx) => tx.select().from(personName)
    .where(and(eq(personName.personId, t.personId), eq(personName.isPreferred, false))))
  nameId = row.id
  const ev = await withTenant(t.tenantId, (tx) => _addEvent(t.ctx, tx, {
    subjectType: 'PERSON', subjectId: t.personId, type: 'BIRTH', date: { text: '1950' }, makePreferred: true,
  }))
  eventId = ev.eventId
})

const takeDown = (personId: string) => withTenant(t.tenantId, (tx) => _takedownPerson(t.ctx, tx, {
  personId, requestedAt: new Date(), verificationMethod: 'KNOWN_TO_CURATOR',
}))

const removeOrdinarily = () => withTenant(t.tenantId, (tx) => personRepo.softDelete(
  tx, t.personId, t.curatorId,
))

const updatePerson = () => withTenant(t.tenantId, (tx) => _updatePerson(t.ctx, tx, {
  personId: t.personId, sex: 'F', notes: 'rewritten by a stale form',
}))
const promoteName = () => withTenant(t.tenantId, (tx) => _setPreferredName(t.ctx, tx, { nameId }))
const editEvent = () => withTenant(t.tenantId, (tx) => _updateEvent(t.ctx, tx, {
  eventId, date: { text: '1951' },
}))

describe('person write paths under a live takedown', () => {
  it('refuses _updatePerson, and writes no revision on the way out', async () => {
    await takeDown(t.personId)

    await expect(updatePerson()).rejects.toThrow(ActionError)
    await expect(updatePerson()).rejects.toThrow(REMOVED)

    const notes = await adminQuery(
      `SELECT notes, sex_at_birth FROM person WHERE id = $1`, [t.personId])
    expect(notes.rows[0].notes).toBeNull()
    const revs = await adminQuery(
      `SELECT field FROM revision WHERE table_name = 'person' AND record_id = $1
         AND field IN ('notes', 'sex_at_birth')`, [t.personId])
    expect(revs.rows).toHaveLength(0)
  })

  it('refuses _setPreferredName', async () => {
    await takeDown(t.personId)

    await expect(promoteName()).rejects.toThrow(REMOVED)

    const still = await adminQuery(
      `SELECT is_preferred FROM person_name WHERE id = $1`, [nameId])
    expect(still.rows[0].is_preferred).toBe(false)
  })

  it('refuses _updateEvent', async () => {
    await takeDown(t.personId)

    await expect(editEvent()).rejects.toThrow(REMOVED)

    const still = await adminQuery(`SELECT date_text FROM event WHERE id = $1`, [eventId])
    expect(still.rows[0].date_text).toBe('1950')
  })
})

describe('the same three with an ORDINARILY removed person', () => {
  // Consistent with the siblings that already call requireLivePerson, and with
  // its own documented behaviour — not a takedown-only rule.
  it('refuses all three', async () => {
    await removeOrdinarily()

    await expect(updatePerson()).rejects.toThrow(REMOVED)
    await expect(promoteName()).rejects.toThrow(REMOVED)
    await expect(editEvent()).rejects.toThrow(REMOVED)
  })
})

describe('the same three while the person is live', () => {
  it('all still work', async () => {
    await expect(updatePerson()).resolves.toEqual({ personId: t.personId })
    await expect(promoteName()).resolves.toEqual({ nameId })
    await expect(editEvent()).resolves.toEqual({ eventId })
  })
})

describe('a fact on a UNION whose partner is taken down', () => {
  it('refuses the correction and refuses a new one', async () => {
    const { unionId, partnerId } = await seedUnion(t.tenantId, t.curatorId)
    const ev = await withTenant(t.tenantId, (tx) => _addEvent(t.ctx, tx, {
      subjectType: 'UNION', subjectId: unionId, type: 'MARRIAGE', date: { text: '1962' }, makePreferred: true,
    }))
    await takeDown(partnerId)

    await expect(withTenant(t.tenantId, (tx) => _updateEvent(t.ctx, tx, {
      eventId: ev.eventId, date: { text: '1963' },
    }))).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    await expect(withTenant(t.tenantId, (tx) => _addEvent(t.ctx, tx, {
      subjectType: 'UNION', subjectId: unionId, type: 'DIVORCE', date: { text: '1979' }, makePreferred: true,
    }))).rejects.toThrow(UNION_PARTNER_TAKEN_DOWN_MESSAGE)

    const still = await adminQuery(`SELECT date_text FROM event WHERE id = $1`, [ev.eventId])
    expect(still.rows[0].date_text).toBe('1962')
  })
})
