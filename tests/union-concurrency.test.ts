import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent, _updateUnion } from '@/lib/actions/family'
import { adminQuery, resetDomainTables } from './helpers/db'

// The invariant: a live MARRIAGE event implies its union's type is MARRIAGE.
// Otherwise a profile renders "Married 1962" while deriving a non-married
// status.
//
// Every single-transaction path to breaking it is guarded. This file covers the
// one that no guard can close on its own: two transactions that each pass every
// check, on state the other has not committed yet. Under READ COMMITTED the
// writes touch different rows, so nothing at the row level stops them —
// lockTenantGraph is the only thing that does.
//
// These tests really do run two connections concurrently. A barrier holds each
// transaction open past its guard read so the interleaving is deterministic
// rather than a race the test hopes to lose. Without the advisory lock they
// fail; that is the whole point of the file, and the comment on each test says
// which state it would leave behind.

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

/** A promise plus its resolver — the barrier that pins the interleaving. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = () => resolve() })
  return { wait, open }
}

const liveMarriages = (unionId: string) => adminQuery(
  `SELECT count(*)::int AS n FROM event
    WHERE subject_type = 'UNION' AND subject_id = $1
      AND type = 'MARRIAGE' AND deleted_at IS NULL`, [unionId])

const unionType = async (unionId: string): Promise<string> =>
  (await adminQuery(`SELECT type FROM family_union WHERE id = $1`, [unionId])).rows[0].type

/** The end state the whole feature exists to make unreachable. */
async function expectNoContradiction(unionId: string): Promise<void> {
  const type = await unionType(unionId)
  const live = (await liveMarriages(unionId)).rows[0].n
  expect(
    type === 'MARRIAGE' || live === 0,
    `contradiction: union is ${type} carrying ${live} live MARRIAGE event(s)`,
  ).toBe(true)
}

describe('concurrent union writes cannot strand a marriage event', () => {
  // A records a wedding while B retypes the union away from MARRIAGE.
  //
  // Unserialized: A reads MARRIAGE and inserts the event; B reads MARRIAGE,
  // findLiveUnionEvent sees nothing because A is uncommitted, so B writes
  // PARTNERSHIP. Both commit. Live MARRIAGE event on a PARTNERSHIP union, with
  // every guard having passed.
  it('serializes _setUnionEvent against a concurrent _updateUnion', async () => {
    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE',
    }))

    const aStarted = gate()
    const bDone = gate()

    const a = withTenant(fixture.tenantId, async (tx) => {
      const out = await _setUnionEvent(ctx, tx, {
        unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
      })
      // Hold A's transaction open past its write. B is released here, so B
      // reaches its own guard read while A is still uncommitted — the exact
      // window the lock has to cover.
      aStarted.open()
      await Promise.race([
        bDone.wait,
        new Promise((r) => setTimeout(r, 2000)),
      ])
      return out
    })

    const b = aStarted.wait.then(() =>
      withTenant(fixture.tenantId, (tx) =>
        _updateUnion(ctx, tx, { unionId, type: 'PARTNERSHIP' }),
      ).then(
        () => 'committed' as const,
        () => 'refused' as const,
      ).finally(() => bDone.open()),
    )

    await a
    const bOutcome = await b

    // B may legitimately be refused (it woke to find the wedding recorded) —
    // what must never happen is B committing over it.
    expect(bOutcome).toBe('refused')
    expect(await unionType(unionId)).toBe('MARRIAGE')
    expect((await liveMarriages(unionId)).rows[0].n).toBe(1)
    await expectNoContradiction(unionId)
  })

  // The mirror image: B retypes first, A tries to record the wedding after.
  // Here A is the one that must lose, and it must lose loudly rather than
  // writing a MARRIAGE event onto what is now a partnership.
  it('refuses a wedding that lands after a concurrent retype', async () => {
    const { unionId } = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE',
    }))

    const bStarted = gate()
    const aDone = gate()

    const b = withTenant(fixture.tenantId, async (tx) => {
      await _updateUnion(ctx, tx, { unionId, type: 'PARTNERSHIP' })
      bStarted.open()
      await Promise.race([aDone.wait, new Promise((r) => setTimeout(r, 2000))])
    })

    const a = bStarted.wait.then(() =>
      withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
      })).then(
        () => 'committed' as const,
        () => 'refused' as const,
      ).finally(() => aDone.open()),
    )

    await b
    expect(await a).toBe('refused')
    expect(await unionType(unionId)).toBe('PARTNERSHIP')
    expect((await liveMarriages(unionId)).rows[0].n).toBe(0)
    await expectNoContradiction(unionId)
  })

  // Not a race — a guard against the lock being "tidied" into the wrong place.
  // _updateUnionDetails reaches lockTenantGraph twice (via _updateUnion, then
  // via _setUnionEvent). pg_advisory_xact_lock is re-entrant within one
  // transaction, so that must not self-deadlock. If this ever hangs, someone
  // has swapped it for a non-re-entrant lock or a row lock taken twice.
  it('does not self-deadlock when one submit takes the lock twice', async () => {
    const unionId = fixture.unions.bridgetUnknown
    const { _updateUnionDetails } = await import('@/lib/actions/family')

    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'MARRIAGE', isCurrent: true,
        marriage: { date: { text: '1962' }, placeText: 'Cork' },
      })),
    ).resolves.toBeUndefined()

    expect(await unionType(unionId)).toBe('MARRIAGE')
    expect((await liveMarriages(unionId)).rows[0].n).toBe(1)
  })
})
