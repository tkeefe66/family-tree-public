import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { getPersonBundleForDetails } from '@/lib/db/queries/profile'
import { eventTypeEnum } from '@/lib/db/schema'
import { buildInfoRows, ALWAYS_SHOWN, VITALS, LIFE } from '@/lib/domain/info-rows'
import { _addEvent, type AddEventInput } from '@/lib/actions/person'
import type { MemberCtx } from '@/lib/actions/context'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { adminQuery, resetDomainTables } from './helpers/db'

let fixture: SullivanRefs
let ctx: MemberCtx

// _addEvent takes a MemberCtx, not just a tenant id — seedSullivanFixture
// creates its own tenant but no app_user/membership, so a minimal one is
// wired up here the same way tests/actions-person.test.ts does it.
beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  const userId = u.rows[0].id
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, userId],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, userId))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

async function rowsFor(personId: string) {
  return withTenant(fixture.tenantId, async (tx) => {
    const { bundle } = await getPersonBundleForDetails(tx, personId)
    return buildInfoRows(bundle!, 'Married', 'Female').flatMap((g) => g.rows)
  })
}

describe('buildInfoRows', () => {
  it('always shows the five core rows, marking the unrecorded ones', async () => {
    const rows = await rowsFor(fixture.people.emma)
    for (const key of ALWAYS_SHOWN) {
      expect(rows.find((r) => r.key === key), `${key} row missing`).toBeDefined()
    }
    const school = rows.find((r) => r.key === 'EDUCATION')!
    expect(school.value).toBeNull()
  })

  it('omits a non-core category that has no records', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.some((r) => r.key === 'NATURALIZATION')).toBe(false)
  })

  it('shows a non-core category once it has one', async () => {
    await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: fixture.people.emma,
      type: 'NATURALIZATION', date: { text: '1931' }, makePreferred: true,
    } satisfies AddEventInput))
    const rows = await rowsFor(fixture.people.emma)
    const nat = rows.find((r) => r.key === 'NATURALIZATION')
    expect(nat?.value).toContain('1931')
  })

  it('puts the preferred assertion in the row and the rest in alsoRecorded', async () => {
    const rows = await rowsFor(fixture.people.thomas)
    const born = rows.find((r) => r.key === 'BIRTH')!
    expect(born.value).not.toBeNull()
    expect(Array.isArray(born.alsoRecorded)).toBe(true)
    expect(born.alsoRecorded.length).toBe(1)
  })

  it('includes a Known as row from the preferred name', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.find((r) => r.key === 'KNOWN_AS')?.value).toBeTruthy()
  })

  it('includes the marital status it was handed', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.find((r) => r.key === 'MARITAL')?.value).toBe('Married')
  })

  // Regression coverage for the InfoPanel Critical: `value` (seeds the edit
  // form's date field) and `place` (seeds its place field) must never carry
  // the description — a fallback that lands description text in either one
  // is what emptied a saved description, or wrote prose into a Place row,
  // the moment the row was edited unchanged.
  it('keeps description off the date value when there is no place', async () => {
    await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: fixture.people.emma,
      type: 'MILITARY', description: 'served in the merchant marine', makePreferred: true,
    } satisfies AddEventInput))
    const rows = await rowsFor(fixture.people.emma)
    const military = rows.find((r) => r.key === 'MILITARY')!
    expect(military.description).toBe('served in the merchant marine')
    expect(military.place).toBeNull()
    expect(military.value).not.toContain('served in the merchant marine')
  })

  it('pins date, place and description to their own fields when all three are recorded', async () => {
    await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
      subjectType: 'PERSON', subjectId: fixture.people.emma,
      type: 'RESIDENCE', date: { text: '1955' }, placeText: 'Cork',
      description: 'above the bakery', makePreferred: true,
    } satisfies AddEventInput))
    const rows = await rowsFor(fixture.people.emma)
    const residence = rows.find((r) => r.key === 'RESIDENCE')!
    expect(residence.value).toContain('1955')
    expect(residence.place).toBe('Cork')
    expect(residence.description).toBe('above the bakery')
    expect(residence.value).not.toContain('above the bakery')
    expect(residence.value).not.toContain('Cork')
  })
})

// C-fix 1 (final whole-branch review). buildInfoRows is the ONLY thing that
// renders a fact now — the old FactsList, which mapped EVENT_TYPE_ORDER, is
// gone. So the guarantee "no fact type can go unrendered" has to be made
// against this function, and it has to be made behaviourally: VITALS and LIFE
// are hand-written lists that between them named ten of the twelve event
// types, and the two they missed (MARRIAGE, DIVORCE) were the ones a user
// could actually save. A person-subject Marriage went into the database and
// then appeared nowhere on the page — not visible, and therefore not
// editable, since the only edit form is the one attached to a row.
describe('buildInfoRows covers every event type', () => {
  it('produces a row for each of the twelve, including the two neither list names', async () => {
    for (const type of eventTypeEnum.enumValues) {
      await withTenant(fixture.tenantId, (tx) => _addEvent(ctx, tx, {
        subjectType: 'PERSON', subjectId: fixture.people.emma,
        type, date: { text: '1900' }, makePreferred: true,
      } satisfies AddEventInput))
    }

    const rows = await rowsFor(fixture.people.emma)
    for (const type of eventTypeEnum.enumValues) {
      const row = rows.find((r) => r.key === type)
      expect(row, `${type} produced no row — it would be unreachable in the UI`).toBeDefined()
      expect(row!.label, `${type} rendered with an empty label`).toBeTruthy()
      expect(row!.eventId, `${type} rendered without the id its edit form needs`).toBeTruthy()
    }
  })

  // The reason the catch-all above cannot be replaced by "just add the two
  // missing types to LIFE": the next migration that adds an event type would
  // reopen exactly the same hole, silently. Naming the gap here means a
  // maintainer who does extend the enum sees which mechanism caught them.
  it('leaves MARRIAGE and DIVORCE to the catch-all rather than to the hand-written lists', () => {
    const named = new Set<string>([...VITALS, ...LIFE])
    expect(named.has('MARRIAGE')).toBe(false)
    expect(named.has('DIVORCE')).toBe(false)
    const uncovered = eventTypeEnum.enumValues.filter((t) => !named.has(t))
    expect([...uncovered].sort()).toEqual(['DIVORCE', 'MARRIAGE'])
  })
})
