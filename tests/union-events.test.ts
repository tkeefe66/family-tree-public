import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent } from '@/lib/actions/family'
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

const eventsFor = (unionId: string) => adminQuery(
  `SELECT e.type, e.date_text, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_type = 'UNION' AND e.subject_id = $1`, [unionId])

describe('marriage details on add-spouse', () => {
  it('records a MARRIAGE event on the union, not on either partner', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE',
      marriedOn: { text: '1962' }, marriedAtText: "St Mary's, Boston",
    }))
    const evs = await eventsFor(out.unionId)
    expect(evs.rows).toHaveLength(1)
    expect(evs.rows[0]).toMatchObject({ type: 'MARRIAGE', date_text: '1962', place: "St Mary's, Boston" })

    const onPerson = await adminQuery(
      `SELECT count(*)::int AS n FROM event
        WHERE subject_type = 'PERSON' AND subject_id IN ($1, $2) AND type = 'MARRIAGE'`,
      [out.spouseId, fixture.people.joseph])
    expect(onPerson.rows[0].n).toBe(0)
  })

  it('creates no event when neither date nor place is given', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    expect((await eventsFor(out.unionId)).rows).toHaveLength(0)
  })
})

// The profile derives marital status from union.type but renders each union's
// own line from its MARRIAGE event. Let a non-marriage union carry one and the
// same screen states two contradictory things about one relationship
// ("Married 1962" over "Partnered"). The action refuses the combination rather
// than dropping the date or coercing the type — see the Task 8 fix report.
describe('a marriage date only applies to a marriage', () => {
  const MESSAGE = 'A marriage date or place only applies to a marriage.'

  // PARTNERSHIP contradicts an explicit choice; UNKNOWN merely has no type to
  // agree with — both are refused, because a two-branch rule ("this one
  // errors, that one silently becomes a marriage") is the kind nobody
  // remembers when the third caller arrives.
  for (const unionType of ['PARTNERSHIP', 'UNKNOWN'] as const) {
    it(`refuses a married-on date on a ${unionType} union`, async () => {
      await expect(
        withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
          personId: fixture.people.joseph,
          spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
          unionType, marriedOn: { text: '1962' },
        })),
      ).rejects.toThrow(MESSAGE)
    })

    it(`refuses a married-at place on a ${unionType} union`, async () => {
      await expect(
        withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
          personId: fixture.people.joseph,
          spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
          unionType, marriedAtText: "St Mary's, Boston",
        })),
      ).rejects.toThrow(MESSAGE)
    })
  }

  // The check runs before the lock and before every read, so a refusal must
  // leave nothing behind — no union, and above all no half-created spouse.
  it('creates nothing when it refuses', async () => {
    const before = await adminQuery(`SELECT count(*)::int AS n FROM person WHERE tenant_id = $1`, [fixture.tenantId])
    await expect(
      withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
        personId: fixture.people.joseph,
        spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
        unionType: 'PARTNERSHIP', marriedOn: { text: '1962' },
      })),
    ).rejects.toThrow(ActionError)

    const after = await adminQuery(`SELECT count(*)::int AS n FROM person WHERE tenant_id = $1`, [fixture.tenantId])
    expect(after.rows[0].n).toBe(before.rows[0].n)
    const unions = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE partner_a_id = $1`, [fixture.people.joseph])
    expect(unions.rows[0].n).toBe(1) // only the fixture's own josephLine union
  })

  // The whitespace-only case has to agree with the "capture-first, no event"
  // branch below it: a blank date is not a marriage claim, so a partnership
  // with blank marriage fields is a perfectly ordinary partnership.
  it('allows a non-marriage union whose marriage fields are blank', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'PARTNERSHIP', marriedOn: { text: '   ' }, marriedAtText: '  ',
    }))
    const row = await adminQuery(`SELECT type FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0].type).toBe('PARTNERSHIP')
    expect((await eventsFor(out.unionId)).rows).toHaveLength(0)
  })

  // The union type is never quietly rewritten to fit the date: the caller's
  // MARRIAGE stays MARRIAGE and the event lands, which is the only
  // combination that produces one consistent story on the profile.
  it('still records the event when the union really is a marriage', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: '1962' },
    }))
    const row = await adminQuery(`SELECT type FROM family_union WHERE id = $1`, [out.unionId])
    expect(row.rows[0].type).toBe('MARRIAGE')
    expect((await eventsFor(out.unionId)).rows[0]).toMatchObject({ type: 'MARRIAGE', date_text: '1962' })
  })
})

describe('_setUnionEvent', () => {
  it('records a DIVORCE event against an existing union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'DIVORCE', date: { text: '1975' }, placeText: '',
    }))
    const evs = await eventsFor(out.unionId)
    expect(evs.rows.find((r) => r.type === 'DIVORCE')?.date_text).toBe('1975')
  })

  // I-fix 2 (final whole-branch review). _addSpouse refused a marriage
  // date/place on a non-marriage union, but _setUnionEvent — the path a
  // "record a marriage on an existing union" UI will use — did not, so the
  // same contradiction ("Married 1962" over "Partnered") was reachable from
  // the other side. The rule now lives in one helper both call.
  it('refuses a MARRIAGE event on a PARTNERSHIP union, and creates nothing', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'PARTNERSHIP',
    }))
    const placesBefore = await adminQuery(
      `SELECT count(*)::int AS n FROM place WHERE tenant_id = $1`, [fixture.tenantId])

    await expect(
      withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId: out.unionId, type: 'MARRIAGE',
        date: { text: '1962' }, placeText: "St Mary's, Boston",
      })),
    ).rejects.toThrow('A marriage date or place only applies to a marriage.')

    // No event, and no place scaffolded on the way to one.
    expect((await eventsFor(out.unionId)).rows).toHaveLength(0)
    const placesAfter = await adminQuery(
      `SELECT count(*)::int AS n FROM place WHERE tenant_id = $1`, [fixture.tenantId])
    expect(placesAfter.rows[0].n).toBe(placesBefore.rows[0].n)
  })

  // A DIVORCE carries no such rule — a partnership can end. Pinned so the
  // guard is shown to be scoped to the event type it is about, rather than
  // quietly freezing every event on a non-marriage union.
  it('still allows a DIVORCE event on a PARTNERSHIP union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'DIVORCE', date: { text: '1975' }, placeText: '',
    }))
    expect((await eventsFor(out.unionId)).rows.find((r) => r.type === 'DIVORCE')?.date_text)
      .toBe('1975')
  })

  it('refuses a union from another tenant — the tenant-scoped read is the boundary', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId: other.unions.ellenDaniel, type: 'DIVORCE', date: { text: '1975' }, placeText: '',
      })),
    ).rejects.toThrow(ActionError)
  })
})
