import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse } from '@/lib/actions/family'
import { createSession, SESSION_COOKIE } from '@/lib/auth/sessions'
import { adminQuery, resetDomainTables } from './helpers/db'

// revalidatePath is a no-op outside a request context in Next 16 — it throws.
// Mocking it is also what lets the fan-out below be asserted at all.
const revalidatePath = vi.fn()
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidatePath(p) }))

// submitUnionEdit calls the PUBLIC updateUnionDetailsAction (not the
// _-prefixed internal every other action test drives directly), because
// that's the real shape a route-local Server Action wraps. That path runs
// requireMemberAction(), which calls next/headers's cookies() — a no-op
// outside a real Next.js request scope, same as revalidatePath above, so it
// throws under vitest unless mocked. sessionToken is set fresh in each
// beforeEach (via a real createSession() row, same helper
// tests/actions-context.test.ts uses for _requireMemberForToken), and the
// mock factory reads it through closure at call time, not at registration
// time, so each test gets the actor session created for that run.
let sessionToken = ''
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === SESSION_COOKIE ? { name, value: sessionToken } : undefined),
  }),
}))

// Imported after both mocks are registered.
const { submitUnionEdit } = await import(
  '@/app/(authed)/t/[slug]/union/[id]/_components/actions')

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  revalidatePath.mockClear()
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
  const { token } = await createSession(u.rows[0].id)
  sessionToken = token
})

const unionRow = (unionId: string) => adminQuery(
  `SELECT type, is_current FROM family_union WHERE id = $1`, [unionId])

const liveMarriage = (unionId: string) => adminQuery(
  `SELECT date_text FROM event
    WHERE subject_type = 'UNION' AND subject_id = $1
      AND type = 'MARRIAGE' AND deleted_at IS NULL`, [unionId])

async function marriedCouple(): Promise<{ unionId: string; spouseId: string }> {
  return withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
    personId: fixture.people.joseph,
    spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
    unionType: 'MARRIAGE', marriedOn: { text: '1962' },
  }))
}

function formFor(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

describe('submitUnionEdit parses untrusted form input', () => {
  it('falls back to UNKNOWN for a type outside the enum', async () => {
    const { unionId } = await marriedCouple()
    // Clear the marriage first so leaving MARRIAGE is allowed.
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', marriageDate: '', marriagePlace: '',
      divorceDate: '', divorcePlace: '',
    }))
    const state = await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'HOUSEMATES', isCurrent: 'on',
    }))
    expect(state.error).toBeNull()
    expect((await unionRow(unionId)).rows[0].type).toBe('UNKNOWN')
  })

  it('treats a missing isCurrent checkbox as false', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({ unionId, type: 'MARRIAGE' }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })
})

describe('submitUnionEdit distinguishes an absent section from a blank one', () => {
  // The sections only render for a marriage, so their absence means "the form
  // did not offer these" — not "the user cleared them".
  it('leaves the marriage alone when the fields were never rendered', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
    }))
    expect((await liveMarriage(unionId)).rows[0].date_text).toBe('1962')
  })

  it('clears the marriage when the fields were rendered and submitted blank', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      marriageDate: '', marriagePlace: '',
    }))
    expect((await liveMarriage(unionId)).rows).toHaveLength(0)
  })
})

describe('submitUnionEdit reports refusals instead of throwing', () => {
  it('returns the refusal message as form state', async () => {
    const { unionId } = await marriedCouple()
    const state = await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'PARTNERSHIP', isCurrent: 'on',
    }))
    expect(state.error).toMatch(/Clear the marriage date and place/)
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
  })

  it('revalidates nothing when the write was refused', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'PARTNERSHIP', isCurrent: 'on',
    }))
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('submitUnionEdit revalidates both partners', () => {
  it('revalidates the union page and each partner’s pages', async () => {
    const { unionId, spouseId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      partnerAId: fixture.people.joseph, partnerBId: spouseId,
    }))
    // Written as literals, not as calls to the paths.ts helpers the action
    // now uses, and deliberately: asserting helper output against helper
    // output would pass no matter what those helpers produced. These strings
    // are the routes that must exist on disk, and the /t/<slug> prefix is the
    // whole point — a target without it matches no route, throws nothing, and
    // leaves the editor looking at the values they just replaced.
    const paths = revalidatePath.mock.calls.map((c) => c[0])
    expect(paths).toContain(`/t/${fixture.slug}/union/${unionId}`)
    expect(paths).toContain(`/t/${fixture.slug}/person/${fixture.people.joseph}`)
    expect(paths).toContain(`/t/${fixture.slug}/person/${spouseId}`)
    expect(paths).toContain(`/t/${fixture.slug}/person/${spouseId}/details`)
  })

  it('skips an empty partner slot rather than revalidating a person-less path', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      partnerAId: fixture.people.joseph, partnerBId: '',
    }))
    const paths = revalidatePath.mock.calls.map((c) => c[0])
    // Checked by shape rather than with `not.toContain('/person/')`, which was
    // vacuous: toContain on an array compares whole elements, and no element
    // was ever going to equal the bare prefix. An empty partner id would
    // produce a path ENDING at `/person/`, so that is what is asserted.
    expect(paths.some((path) => /\/person\/?$/.test(path))).toBe(false)
    expect(paths).toContain(`/t/${fixture.slug}/person/${fixture.people.joseph}`)
    // Exactly one partner was named, and a person contributes two paths
    // (profile + details), so the union path plus that pair is the whole fan-out.
    expect(paths).toHaveLength(3)
  })
})

// REPRODUCTION, 2026-08-14: reported as "editing a marriage and changing the
// marriage year will not save". Every existing test in this file covers leaving
// the marriage alone, clearing it, or being refused — none covers submitting a
// NEW value, which is the one thing a person actually does on that form.
describe('changing the marriage year', () => {
  it('saves a corrected year', async () => {
    const { unionId } = await marriedCouple()

    const state = await submitUnionEdit(fixture.slug, { error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      marriageDate: '1963', marriagePlace: '',
    }))

    expect(state.error).toBeNull()
    const rows = await liveMarriage(unionId)
    expect(rows.rows.map((r: { date_text: string }) => r.date_text)).toEqual(['1963'])
  })
})
