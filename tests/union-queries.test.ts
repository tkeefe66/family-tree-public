import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent } from '@/lib/actions/family'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { getFocusBundle } from '@/lib/db/queries/profile'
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

describe('getUnionEditBundle', () => {
  it('returns both partners and the recorded marriage, prefilled verbatim', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: 'about 1962' }, marriedAtText: 'Cork',
    }))
    const bundle = await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))
    expect(bundle).not.toBeNull()
    expect(bundle!.partnerA?.id).toBe(fixture.people.joseph)
    expect(bundle!.partnerB?.displayName).toBe('Anna Rossi')
    // Verbatim, not reformatted: this text goes straight back into the input
    // the user typed it in, and a round-trip through the display formatter
    // would rewrite "about 1962" on a save that changed nothing.
    expect(bundle!.marriage?.dateText).toBe('about 1962')
    expect(bundle!.marriage?.placeText).toBe('Cork')
    expect(bundle!.divorce).toBeNull()
  })

  it('returns a null partner slot rather than failing', async () => {
    // bridgetUnknown has partner_b_id NULL — the union scaffolded by recording
    // a child's parentage, which the page header must render without a second
    // name to put in it.
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getUnionEditBundle(tx, fixture.unions.bridgetUnknown))
    expect(bundle!.partnerA?.id).toBe(fixture.people.bridget)
    expect(bundle!.partnerB).toBeNull()
  })

  it('returns null for another tenant’s union — the read is the boundary', async () => {
    const other = await seedSullivanFixture()
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getUnionEditBundle(tx, other.unions.ellenDaniel))
    expect(bundle).toBeNull()
  })

  it('returns null for a soft-deleted union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await adminQuery(`UPDATE family_union SET deleted_at = now() WHERE id = $1`, [out.unionId])
    expect(await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))).toBeNull()
  })

  it('ignores a soft-deleted marriage event', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: '1962' },
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    const bundle = await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))
    expect(bundle!.marriage).toBeNull()
  })
})

describe('FocusBundle carries the union id', () => {
  it('gives every union an id the tree view can link to', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getFocusBundle(tx, fixture.people.joseph))
    const ids = bundle!.graph.focusUnions.map((u) => u.unionId)
    expect(ids).toContain(out.unionId)
    // An id per union, no holes — the link is rendered unconditionally.
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
  })
})
