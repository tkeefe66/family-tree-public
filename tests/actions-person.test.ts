import { describe, it, expect, beforeEach } from 'vitest'
import { eq, and } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { membership as membershipTable, appUser } from '@/lib/db/schema'
import { personRepo, eventRepo } from '@/lib/db/repos'
import { listPeople, getFocusBundle } from '@/lib/db/queries/profile'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { createSession } from '@/lib/auth/sessions'
import { wrapAction, type MemberCtx } from '@/lib/actions/context'
import {
  _createPersonForToken,
  _createPerson, _updatePerson, _addName, _updateName, _setPreferredName, _addEvent, _updateEvent, _softDeletePerson,
} from '@/lib/actions/person'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let tenantId: string
let ctx: MemberCtx

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Actions Family', 'actions-family') RETURNING id`)
  tenantId = t.rows[0].id
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user, tenantId, role: 'MEMBER', linkedPersonId: null }
})

async function membershipRow(tid: string, uid: string) {
  const [row] = await db.select().from(membershipTable).where(
    and(eq(membershipTable.tenantId, tid), eq(membershipTable.userId, uid)),
  )
  return row
}

// The internals are exercised directly (hand-built ctx, inside withTenant)
// for every action below — this proves each action's own logic. One test
// (further down) additionally drives a real exported action end to end
// through _createPersonForToken (mirrors _runInTenantForToken from Task 3)
// to prove the session→membership→tenant plumbing is actually wired up.
// createPersonAction itself isn't called directly here: it reads the real
// session cookie via next/headers, which has no request scope in this
// unit-test process — exactly why Task 3 established the *ForToken pattern.

describe('_createPerson (internal)', () => {
  it('full path: person + preferred BIRTH name + BIRTH event with fuzzy date; no revisions written', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Patrick', surname: 'Sullivan', sex: 'M', birth: { text: 'abt 1850' },
    }))
    expect(out.personId).toBeTruthy()

    const nameRows = await adminQuery(
      `SELECT given, surname, type, is_preferred FROM person_name WHERE person_id = $1`, [out.personId])
    expect(nameRows.rows).toHaveLength(1)
    expect(nameRows.rows[0]).toMatchObject({
      given: 'Patrick', surname: 'Sullivan', type: 'BIRTH', is_preferred: true,
    })

    const eventRows = await adminQuery(
      `SELECT type, date_qualifier, date_precision, date_start, date_text, is_preferred
       FROM event WHERE subject_id = $1`, [out.personId])
    expect(eventRows.rows).toHaveLength(1)
    expect(eventRows.rows[0]).toMatchObject({
      type: 'BIRTH', date_qualifier: 'ABOUT', date_precision: 'YEAR',
      date_text: 'abt 1850', is_preferred: true,
    })
    expect((eventRows.rows[0].date_start as Date).toISOString()).toMatch(/^1850-01-01/)

    const revs = await adminQuery(`SELECT 1 FROM revision WHERE record_id IN ($1, $2)`,
      [out.personId, out.personId])
    expect(revs.rowCount).toBe(0)
  })

  it('createdBy is attributed to ctx.user.id on person, name, and event', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Nora', sex: 'F', birth: { text: '1852' },
    }))
    const p = await adminQuery(`SELECT created_by FROM person WHERE id = $1`, [out.personId])
    expect(p.rows[0].created_by).toBe(userId)
    const n = await adminQuery(`SELECT created_by FROM person_name WHERE person_id = $1`, [out.personId])
    expect(n.rows[0].created_by).toBe(userId)
    const e = await adminQuery(`SELECT created_by FROM event WHERE subject_id = $1`, [out.personId])
    expect(e.rows[0].created_by).toBe(userId)
  })

  it('no birth date given: person and name created, no event', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'James', sex: 'M',
    }))
    const eventRows = await adminQuery(`SELECT 1 FROM event WHERE subject_id = $1`, [out.personId])
    expect(eventRows.rowCount).toBe(0)
  })

  it('empty/whitespace birth text: no event created', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Robert', sex: 'M', birth: { text: '   ' },
    }))
    const eventRows = await adminQuery(`SELECT 1 FROM event WHERE subject_id = $1`, [out.personId])
    expect(eventRows.rowCount).toBe(0)
  })

  it('unparseable birth text is saved as UNKNOWN with the verbatim dateText — never an error', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Bridget', sex: 'F', birth: { text: 'sometime before her wedding' },
    }))
    const e = await adminQuery(
      `SELECT date_qualifier, date_start, date_text FROM event WHERE subject_id = $1`, [out.personId])
    expect(e.rows[0]).toMatchObject({
      date_qualifier: 'UNKNOWN', date_start: null, date_text: 'sometime before her wedding',
    })
  })

  it('isSelf sets membership.linked_person_id for ctx.user in ctx.tenantId', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Tom', sex: 'M', isSelf: true,
    }))
    const row = await membershipRow(tenantId, userId)
    expect(row.linkedPersonId).toBe(out.personId)
  })

  it('isSelf omitted or false leaves membership.linked_person_id untouched', async () => {
    await withTenant(tenantId, (tx) => _createPerson(ctx, tx, { given: 'Someone Else', sex: 'U' }))
    const row = await membershipRow(tenantId, userId)
    expect(row.linkedPersonId).toBeNull()
  })

  it('empty given name throws ActionError mentioning "name"', async () => {
    await expect(
      withTenant(tenantId, (tx) => _createPerson(ctx, tx, { given: '   ', sex: 'U' })),
    ).rejects.toThrow(/name/i)
  })

  it('does not re-point an existing self-link (audit-ui-guards #3)', async () => {
    const first = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Me', sex: 'U', isSelf: true,
    }))
    await expect(
      withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
        given: 'Impostor', sex: 'U', isSelf: true,
      })),
    ).rejects.toThrow(/already linked/i)
    const row = await membershipRow(tenantId, userId)
    expect(row.linkedPersonId).toBe(first.personId)
  })
})

describe('createPersonAction end-to-end via the real pipeline (_createPersonForToken)', () => {
  it('drives session -> membership -> tenant -> _createPerson through the actual exported action wiring', async () => {
    const { token } = await createSession(userId)

    const result = await _createPersonForToken(token, 'actions-family', { given: 'Pipeline', surname: 'Proof', sex: 'U' })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    const p = await adminQuery(`SELECT tenant_id, created_by FROM person WHERE id = $1`, [result.data.personId])
    expect(p.rows[0].tenant_id).toBe(tenantId)
    expect(p.rows[0].created_by).toBe(userId)
  })

  it('invalid token surfaces as a failed ActionResult, not a throw', async () => {
    const result = await _createPersonForToken('not-a-real-token', 'actions-family', { given: 'X', sex: 'U' })
    expect(result.ok).toBe(false)
  })
})

// "You should always have to create someone connected to the tree" (owner,
// 2026-08-13). The standalone /person/new page was the one way to make a
// person attached to nothing; six such people exist in the dev database
// already and this stops the seventh, it does not clean those up.
//
// The guard is on the STANDALONE entry points (createPersonAction and
// _createPersonForToken share one wrapper), never inside _createPerson —
// resolvePerson in actions/family.ts calls _createPerson for every
// add-relative flow, creating the person and attaching them in one
// transaction, and a guard in there would refuse every one of them the
// moment a tree had a second member. The last test in this block is the one
// that fails if it gets moved.
describe('standalone person creation must connect to the tree', () => {
  it('refuses once the tenant holds anyone, tells the user where to add them, and creates nothing', async () => {
    await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const { token } = await createSession(userId)

    const result = await _createPersonForToken(token, 'actions-family', { given: 'Floating', sex: 'U' })

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected a refusal')
    // Not just "some error": the message has to point at the flow that
    // works, or the user is stuck on a page with no way forward. Fails
    // against a bare 'Not allowed', and against the permission-shaped
    // wording this is explicitly not (nobody lacks a permission here).
    expect(result.error).toMatch(/relative|related/i)
    expect(result.error).not.toMatch(/permission|not allowed|denied/i)

    // The refusal has to happen BEFORE the insert — a guard that threw after
    // personRepo.create inside the same transaction would also produce
    // ok:false here, and only this assertion tells the two apart.
    const rows = await adminQuery(`SELECT id FROM person WHERE tenant_id = $1`, [tenantId])
    expect(rows.rowCount).toBe(1)
  })

  it('allows the very first person in a genuinely empty tenant', async () => {
    const { token } = await createSession(userId)

    const result = await _createPersonForToken(token, 'actions-family', { given: 'First', sex: 'U' })

    // The honest exception: there is nothing to attach to, and tenants are
    // created by seed with no in-app onboarding, so refusing here would make
    // an empty tree permanently empty. Fails against a guard written as an
    // unconditional refusal of standalone creation.
    expect(result.ok).toBe(true)
  })

  it('counts only LIVE people: a tenant whose only person was removed may create again', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => personRepo.softDelete(tx, p.id, userId))
    const { token } = await createSession(userId)

    // Fails against a guard that asks "any person row?" instead of "any live
    // person?" — that tree has nobody to attach to, and the removed row is
    // exactly what a user clears out before starting over.
    expect((await _createPersonForToken(token, 'actions-family', { given: 'Restart', sex: 'U' })).ok).toBe(true)
  })

  it('leaves _createPerson itself unguarded, so every add-relative flow still creates people', async () => {
    await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))

    // This is the call resolvePerson (actions/family.ts) makes for the "new
    // person" half of every add-spouse / add-child / add-parent / add-sibling
    // flow, in a populated tenant — the exact condition the standalone guard
    // refuses on. It must still succeed: the person it creates is attached to
    // a relative later in the SAME transaction. Fails the moment the guard is
    // moved into _createPerson, which would silently break adding relatives
    // in every tree that has more than nobody in it.
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Attached', sex: 'U',
    }))
    expect(out.personId).toBeTruthy()
  })
})

describe('_updatePerson (internal)', () => {
  it('writes a revision row for each changed field, attributed to ctx.user.id', async () => {
    const created = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId, notes: 'orig' }))
    await withTenant(tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: created.id, sex: 'F', notes: 'updated',
    }))
    const revs = await adminQuery(
      `SELECT field, changed_by FROM revision WHERE record_id = $1 ORDER BY field`, [created.id])
    expect(revs.rows.map((r) => r.field)).toEqual(['notes', 'sex_at_birth'])
    expect(revs.rows.every((r) => r.changed_by === userId)).toBe(true)
  })
})

describe('_addName (internal)', () => {
  it('makePreferred clears the prior preferred name', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const first = await withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: p.id, type: 'BIRTH', given: 'First', makePreferred: true,
    }))
    const second = await withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: p.id, type: 'MARRIED', given: 'Second', makePreferred: true,
    }))
    const rows = await adminQuery(
      `SELECT id, is_preferred FROM person_name WHERE person_id = $1 ORDER BY created_at`, [p.id])
    expect(rows.rows.find((r) => r.id === first.nameId).is_preferred).toBe(false)
    expect(rows.rows.find((r) => r.id === second.nameId).is_preferred).toBe(true)
  })

  it("rejects a personId belonging to another tenant — 'not found', and no row lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family', 'other-family') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: otherPerson.id, type: 'BIRTH', given: 'Intruder', makePreferred: false,
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const rows = await adminQuery(`SELECT 1 FROM person_name WHERE person_id = $1`, [otherPerson.id])
    expect(rows.rowCount).toBe(0)
  })
})

describe('_setPreferredName (internal)', () => {
  it('promotes an existing name and demotes the previous preferred, writing a revision', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const first = await withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: p.id, type: 'BIRTH', given: 'First', makePreferred: true,
    }))
    const second = await withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: p.id, type: 'NICKNAME', given: 'Second', makePreferred: false,
    }))
    await withTenant(tenantId, (tx) => _setPreferredName(ctx, tx, { nameId: second.nameId }))

    const rows = await adminQuery(
      `SELECT id, is_preferred FROM person_name WHERE person_id = $1`, [p.id])
    expect(rows.rows.find((r) => r.id === first.nameId).is_preferred).toBe(false)
    expect(rows.rows.find((r) => r.id === second.nameId).is_preferred).toBe(true)

    const revs = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1`, [second.nameId])
    expect(revs.rows.map((r) => r.field)).toContain('is_preferred')
  })
})

describe('_addEvent (internal)', () => {
  it('accepts a UNION subject on a fixture union', async () => {
    const fixture: SullivanRefs = await seedSullivanFixture()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [fixture.tenantId, userId],
    )
    const fixtureCtx: MemberCtx = { ...ctx, tenantId: fixture.tenantId }

    // ellenDaniel, not liamEmma: this test is about _addEvent accepting a UNION
    // subject at all, and it happened to demonstrate that with a MARRIAGE event
    // on liamEmma — which is a PARTNERSHIP. The final whole-branch review made
    // _addEvent the third caller of assertMarriageAllowedOn, so that
    // combination is now refused (see tests/union-edit.test.ts). ellenDaniel is
    // a MARRIAGE union with no wedding event of its own, so the subject-type
    // assertion below is unchanged and no longer rides on a contradiction.
    const out = await withTenant(fixture.tenantId, (tx) => _addEvent(fixtureCtx, tx, {
      subjectType: 'UNION', subjectId: fixture.unions.ellenDaniel, type: 'MARRIAGE',
      date: { text: '2014' }, makePreferred: true,
    }))

    const row = await adminQuery(
      `SELECT subject_type, subject_id, type, date_qualifier, date_start
       FROM event WHERE id = $1`, [out.eventId])
    expect(row.rows[0]).toMatchObject({
      subject_type: 'UNION', subject_id: fixture.unions.ellenDaniel, type: 'MARRIAGE', date_qualifier: 'EXACT',
    })
  })

  it('placeText finds-or-creates a place by exact rawText match within the tenant', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const first = await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE',
      placeText: 'Cork, Ireland', makePreferred: false,
    }))
    const second = await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE',
      placeText: 'Cork, Ireland', makePreferred: false,
    }))
    const rows = await adminQuery(`SELECT place_id FROM event WHERE id IN ($1, $2)`, [first.eventId, second.eventId])
    expect(rows.rows[0].place_id).toBe(rows.rows[1].place_id)
    const placeCount = await adminQuery(`SELECT COUNT(*) FROM place WHERE raw_text = 'Cork, Ireland'`)
    expect(Number(placeCount.rows[0].count)).toBe(1)
  })

  it('makePreferred clears a prior preferred event of the same subject+type', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const first = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', isPreferred: true,
    }))
    const second = await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', date: { text: '1900' }, makePreferred: true,
    }))
    const rows = await adminQuery(
      `SELECT id, is_preferred FROM event WHERE subject_id = $1`, [p.id])
    expect(rows.rows.find((r) => r.id === first.id).is_preferred).toBe(false)
    expect(rows.rows.find((r) => r.id === second.eventId).is_preferred).toBe(true)
  })

  it('preferred-clearing is scoped to (subjectId, type): a preferred DEATH event does not clear a preferred BIRTH', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const birth = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', isPreferred: true,
    }))
    await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'DEATH', date: { text: '1950' }, makePreferred: true,
    }))
    const row = await adminQuery(`SELECT is_preferred FROM event WHERE id = $1`, [birth.id])
    expect(row.rows[0].is_preferred).toBe(true)
  })

  it("rejects a PERSON subjectId belonging to another tenant — 'not found', and no row lands", async () => {
    const otherTenant = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family 2', 'other-family-2') RETURNING id`)
    const otherTenantId = otherTenant.rows[0].id
    const otherPerson = await withTenant(otherTenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId: otherTenantId }))

    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: otherPerson.id, type: 'BIRTH', makePreferred: false,
    })))

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)

    const rows = await adminQuery(`SELECT 1 FROM event WHERE subject_id = $1`, [otherPerson.id])
    expect(rows.rowCount).toBe(0)
  })

  it("rejects a UNION subjectId belonging to another tenant — 'not found'", async () => {
    const fixture: SullivanRefs = await seedSullivanFixture()
    const result = await wrapAction(() => withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'UNION', subjectId: fixture.unions.liamEmma, type: 'MARRIAGE', makePreferred: false,
    })))
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected failure')
    expect(result.error).toMatch(/not found/i)
  })

  it('no date given: event created with UNKNOWN qualifier and null fields (never an error)', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const out = await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'OCCUPATION', makePreferred: false,
    }))
    const row = await adminQuery(
      `SELECT date_qualifier, date_start, date_text FROM event WHERE id = $1`, [out.eventId])
    expect(row.rows[0]).toMatchObject({ date_qualifier: 'UNKNOWN', date_start: null, date_text: null })
  })
})

describe('_updateEvent (internal)', () => {
  it('date change replaces all five date fields and captures old/new in revisions', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const created = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01', dateText: 'abt 1850',
    }))

    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: created.id, date: { text: '11 May 1923' },
    }))

    const row = await adminQuery(
      `SELECT date_qualifier, date_precision, date_start, date_text FROM event WHERE id = $1`, [created.id])
    expect(row.rows[0]).toMatchObject({
      date_qualifier: 'EXACT', date_precision: 'DAY', date_text: '11 May 1923',
    })
    expect((row.rows[0].date_start as Date).toISOString()).toMatch(/^1923-05-11/)

    const revs = await adminQuery(
      `SELECT field, old_value, new_value FROM revision WHERE record_id = $1 ORDER BY field`, [created.id])
    const fields = revs.rows.map((r) => r.field)
    expect(fields).toContain('date_qualifier')
    expect(fields).toContain('date_start')
    expect(fields).toContain('date_text')
    const qualifierRev = revs.rows.find((r) => r.field === 'date_qualifier')
    expect(qualifierRev.old_value).toBe('ABOUT')
    expect(qualifierRev.new_value).toBe('EXACT')
  })

  it('unparseable date text on update saves UNKNOWN + verbatim text, never throws', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const created = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1900-01-01',
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: created.id, date: { text: 'a long time ago' },
    }))
    const row = await adminQuery(
      `SELECT date_qualifier, date_text FROM event WHERE id = $1`, [created.id])
    expect(row.rows[0]).toMatchObject({ date_qualifier: 'UNKNOWN', date_text: 'a long time ago' })
  })

  it('placeText and description update independently of date', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const created = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE', description: 'orig',
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: created.id, placeText: 'Boston, MA', description: 'changed',
    }))
    const row = await adminQuery(
      `SELECT description, place_id FROM event WHERE id = $1`, [created.id])
    expect(row.rows[0].description).toBe('changed')
    expect(row.rows[0].place_id).not.toBeNull()
  })

  // Found in the phase-1b live gate: EditFactForm always posts every field,
  // so an untouched description arrives as ''. Storing that against a NULL
  // column counted as a change and wrote a revision — giving one user action
  // two history rows and two Undo buttons, the second reading
  // "description: (empty) →". placeText already normalizes '' to null
  // (see _updateEvent); description must do the same.
  it('blank description is stored as null and records no revision', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const created = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1991-05-11', dateText: '11 May 1991',
    }))

    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, {
      eventId: created.id, date: { text: '1992' }, description: '',
    }))

    const row = await adminQuery(`SELECT description FROM event WHERE id = $1`, [created.id])
    expect(row.rows[0].description).toBeNull()

    const revs = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1 AND field = 'description'`, [created.id])
    expect(revs.rows).toHaveLength(0)
  })

  it('whitespace-only description is normalized to null', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const created = await withTenant(tenantId, (tx) => eventRepo.create(tx, {
      createdBy: userId,
      tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE', description: 'orig',
    }))
    await withTenant(tenantId, (tx) => _updateEvent(ctx, tx, { eventId: created.id, description: '   ' }))
    const row = await adminQuery(`SELECT description FROM event WHERE id = $1`, [created.id])
    expect(row.rows[0].description).toBeNull()
  })

  it('_addEvent stores a blank description as null, not an empty string', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    const out = await withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH', description: '', makePreferred: false,
    }))
    const row = await adminQuery(`SELECT description FROM event WHERE id = $1`, [out.eventId])
    expect(row.rows[0].description).toBeNull()
  })
})

describe('_softDeletePerson (internal)', () => {
  it('hides the person from listPeople and attributes deleted_by to ctx.user.id', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: p.id }))
    const list = await withTenant(tenantId, (tx) => listPeople(tx))
    expect(list.map((c) => c.id)).not.toContain(p.id)

    const row = await adminQuery(`SELECT deleted_by FROM person WHERE id = $1`, [p.id])
    expect(row.rows[0].deleted_by).toBe(userId)
  })

})

// audit-ui-guards #1/#2, second instance. Task 6 routed family.ts's builders
// through requireLivePerson but left _addName/_addEvent on a bare
// personRepo.get, which by design has no deletedAt filter. That is reachable
// with no tampering whatsoever: the details page renders a removed person on
// purpose (for the "Undo removal" banner) and rendered both add forms
// unconditionally, so the forms were one navigation away from a removed
// subject.
describe('removed-person guards on _addName / _addEvent (I1)', () => {
  it('_addName refuses to attach a name to a removed person', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: p.id }))

    await expect(
      withTenant(tenantId, (tx) => _addName(ctx, tx, {
        personId: p.id, type: 'NICKNAME', given: 'Ghost', makePreferred: false,
      })),
    ).rejects.toThrow(/removed/i)

    const names = await adminQuery(`SELECT 1 FROM person_name WHERE person_id = $1`, [p.id])
    expect(names.rowCount).toBe(0)
  })

  it('_addEvent refuses to attach a fact to a removed person', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: p.id }))

    await expect(
      withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
        subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE',
        description: 'somewhere', makePreferred: false,
      })),
    ).rejects.toThrow(/removed/i)

    const events = await adminQuery(
      `SELECT 1 FROM event WHERE subject_id = $1 AND subject_type = 'PERSON'`, [p.id])
    expect(events.rowCount).toBe(0)
  })

  it('both still work for a live person — the guard is on removal, not on the read', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, { createdBy: userId, tenantId }))
    await expect(withTenant(tenantId, (tx) => _addName(ctx, tx, {
      personId: p.id, type: 'NICKNAME', given: 'Alive', makePreferred: false,
    }))).resolves.toBeDefined()
    await expect(withTenant(tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: p.id, type: 'RESIDENCE', makePreferred: false,
    }))).resolves.toBeDefined()
  })
})

describe('_createPerson: middle and preferred names', () => {
  it('records a middle name on the birth name', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Thomas', middle: 'Michael', surname: 'Keefe', sex: 'M',
    }))
    const rows = await adminQuery(
      `SELECT given, middle, surname, type FROM person_name WHERE person_id = $1`, [out.personId])
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({
      given: 'Thomas', middle: 'Michael', surname: 'Keefe', type: 'BIRTH',
    })
  })

  // The birth name stays on the record; the preferred one is what people read.
  it('a preferred name becomes the displayed name, with the birth name kept', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Thomas', preferred: 'Tom', surname: 'Keefe', sex: 'M',
    }))
    const rows = await adminQuery(
      `SELECT given, surname, type, is_preferred FROM person_name
        WHERE person_id = $1 ORDER BY type`, [out.personId])
    expect(rows.rows).toHaveLength(2)
    const birth = rows.rows.find((r) => r.type === 'BIRTH')
    const nick = rows.rows.find((r) => r.type === 'NICKNAME')
    expect(birth).toMatchObject({ given: 'Thomas', is_preferred: false })
    // Carries the surname: a nickname row holding only "Tom" would render as a
    // person with no family name.
    expect(nick).toMatchObject({ given: 'Tom', surname: 'Keefe', is_preferred: true })

    const [card] = await withTenant(tenantId, (tx) => listPeople(tx))
      .then((all) => all.filter((p) => p.id === out.personId))
    expect(card.displayName).toBe('Tom Keefe')
  })

  it('a preferred name equal to the given name writes no second row', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Tom', preferred: 'Tom', surname: 'Keefe', sex: 'M',
    }))
    const rows = await adminQuery(
      `SELECT type, is_preferred FROM person_name WHERE person_id = $1`, [out.personId])
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({ type: 'BIRTH', is_preferred: true })
  })

  it('no preferred name leaves the birth name preferred, as before', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Thomas', surname: 'Keefe', sex: 'M',
    }))
    const rows = await adminQuery(
      `SELECT type, is_preferred FROM person_name WHERE person_id = $1`, [out.personId])
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({ type: 'BIRTH', is_preferred: true })
  })
})

describe('_createPerson: a name that changed on marriage', () => {
  const namesOf = (id: string) => adminQuery(
    `SELECT type, given, surname, is_preferred FROM person_name
      WHERE person_id = $1 ORDER BY type`, [id])

  it('records the birth surname and makes the married one what they go by', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Diana', surname: 'Keefe', birthSurname: 'Sullivan', sex: 'F',
    }))
    const rows = await namesOf(out.personId)
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows.find((r) => r.type === 'BIRTH')).toMatchObject({
      surname: 'Sullivan', is_preferred: false,
    })
    expect(rows.rows.find((r) => r.type === 'MARRIED')).toMatchObject({
      surname: 'Keefe', is_preferred: true,
    })
  })

  it('surfaces as a maiden name on the profile', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Diana', surname: 'Keefe', birthSurname: 'Sullivan', sex: 'F',
    }))
    const b = await withTenant(tenantId, (tx) => getFocusBundle(tx, out.personId))
    expect(b?.maidenName).toBe('Sullivan')
    expect(b?.focus.displayName).toBe('Diana Keefe')
  })

  // The combination that broke the old rule: what they go by is the nickname,
  // so requiring the DISPLAYED name to be the married one lost the née.
  it('keeps the maiden name when they also go by a nickname', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Diana', preferred: 'Di', surname: 'Keefe', birthSurname: 'Sullivan', sex: 'F',
    }))
    const rows = await namesOf(out.personId)
    expect(rows.rows).toHaveLength(3)
    expect(rows.rows.find((r) => r.type === 'NICKNAME')).toMatchObject({ is_preferred: true })
    expect(rows.rows.find((r) => r.type === 'MARRIED')).toMatchObject({ is_preferred: false })

    const b = await withTenant(tenantId, (tx) => getFocusBundle(tx, out.personId))
    expect(b?.focus.displayName).toBe('Di Keefe')
    expect(b?.maidenName).toBe('Sullivan')
  })

  it('an unchanged surname writes no married name', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Diana', surname: 'Keefe', birthSurname: 'Keefe', sex: 'F',
    }))
    const rows = await namesOf(out.personId)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]).toMatchObject({ type: 'BIRTH', is_preferred: true })
  })

  // Nothing here reads gender. A man taking his wife's name records identically.
  it('works the same whoever changed their name', async () => {
    const out = await withTenant(tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Michael', surname: 'Sullivan', birthSurname: 'Keefe', sex: 'M',
    }))
    const b = await withTenant(tenantId, (tx) => getFocusBundle(tx, out.personId))
    expect(b?.maidenName).toBe('Keefe')
    expect(b?.focus.displayName).toBe('Michael Sullivan')
  })
})

// Correcting an existing name had no action until 2026-08-14. The only way to
// fix a typo was to add a SECOND name and promote it, leaving the wrong one on
// the record — which for a person's own name is not a workaround, it is a
// permanent second version of who they are.
describe('_updateName', () => {
  // adminQuery runs on a different pool, so it cannot see rows written by a
  // still-open withTenant transaction — see this file's header note. Every
  // lookup below therefore happens AFTER the transaction has committed.
  async function aName(given = 'Jonh', surname = 'Sullivan') {
    const { personId } = await withTenant(tenantId, (tx) =>
      _createPerson(ctx, tx, { given, surname, sex: 'M' }))
    const rows = await adminQuery(
      `SELECT id FROM person_name WHERE person_id = $1`, [personId])
    return { personId, nameId: rows.rows[0].id as string }
  }

  it('corrects the given name in place, leaving the surname alone', async () => {
    const { nameId } = await aName()
    await withTenant(tenantId, (tx) => _updateName(ctx, tx, { nameId, given: 'John' }))

    const row = await adminQuery(
      `SELECT given, surname FROM person_name WHERE id = $1`, [nameId])
    expect(row.rows[0].given).toBe('John')
    expect(row.rows[0].surname).toBe('Sullivan')
  })

  // The nameId comes from the client, and person_name.person_id is a plain FK
  // with no tenant awareness, so the tenant-scoped read is the actual boundary
  // — the same rule _addName's header states.
  it('refuses a name from another tenant and writes nothing', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-tree') RETURNING id`)
    const otherTenant = other.rows[0].id as string
    const foreignPerson = await withTenant(otherTenant, (tx) =>
      personRepo.create(tx, { createdBy: userId, tenantId: otherTenant }))
    const inserted = await adminQuery(
      `INSERT INTO person_name (tenant_id, person_id, type, given, is_preferred)
       VALUES ($1, $2, 'BIRTH', 'Untouched', true) RETURNING id`,
      [otherTenant, foreignPerson.id])
    const foreign = inserted.rows[0].id as string

    await expect(
      withTenant(tenantId, (tx) => _updateName(ctx, tx, { nameId: foreign, given: 'Hacked' })),
    ).rejects.toThrow()

    const row = await adminQuery(`SELECT given FROM person_name WHERE id = $1`, [foreign])
    expect(row.rows[0].given).toBe('Untouched')
  })

  it('refuses a name on a removed person', async () => {
    const { personId, nameId } = await aName()
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    await expect(
      withTenant(tenantId, (tx) => _updateName(ctx, tx, { nameId, given: 'John' })),
    ).rejects.toThrow()
  })
})
