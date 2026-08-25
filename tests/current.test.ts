import { describe, it, expect, beforeEach } from 'vitest'
import {
  membershipsFor, activeMembership, tenantMembers, linkedPersonCards,
} from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { _takedownPerson } from '@/lib/actions/takedown'
import { _softDeletePerson } from '@/lib/actions/person'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedTenantWithCurator, seedLinkedMember, seedPerson } from './helpers/fixtures'

let userId: string
let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('m@example.com', 'M') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Test Family', 'test-family') RETURNING id`)
  tenantId = t.rows[0].id
})

describe('membershipsFor', () => {
  it('returns an empty list for a user with no memberships', async () => {
    expect(await membershipsFor(userId)).toEqual([])
  })

  it('joins membership + tenant, returning tenant name/slug/role', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId],
    )
    const rows = await membershipsFor(userId)
    expect(rows).toEqual([
      { tenantId, tenantName: 'Test Family', slug: 'test-family', role: 'CURATOR', linkedPersonId: null },
    ])
  })

  it('orders by joined_at ascending, so the first element is the older membership — stable across calls', async () => {
    const older = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Older Family', 'older-family') RETURNING id`,
    )
    const newer = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Newer Family', 'newer-family') RETURNING id`,
    )
    // Insert the newer membership first so an unordered query would be free
    // to return it first — the ORDER BY must override insertion order.
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, joined_at) VALUES ($1, $2, 'MEMBER', now())`,
      [newer.rows[0].id, userId],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, joined_at) VALUES ($1, $2, 'CURATOR', now() - interval '1 day')`,
      [older.rows[0].id, userId],
    )

    for (let i = 0; i < 3; i++) {
      const rows = await membershipsFor(userId)
      expect(rows).toHaveLength(2)
      expect(rows[0]!.tenantName).toBe('Older Family')
      expect(rows[1]!.tenantName).toBe('Newer Family')
    }
  })
})

describe('activeMembership', () => {
  it('returns the membership matching the slug', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    const m = await activeMembership(userId, 'test-family')
    expect(m?.tenantId).toBe(tenantId)
    expect(m?.role).toBe('CURATOR')
    expect(m?.slug).toBe('test-family')
  })

  it('returns null for a tree the user is not in — never another tree', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    // The user IS in test-family. Asking for other-family must not fall back to it.
    expect(await activeMembership(userId, 'other-family')).toBeNull()
    expect(other.rows[0].id).toBeTruthy()
  })

  it('returns null for an unknown slug', async () => {
    expect(await activeMembership(userId, 'no-such-tree')).toBeNull()
  })

  // Two memberships is the state this whole change exists to make
  // representable — the deleted soleMembership raised here; activeMembership
  // answers, because the caller names the tree instead of asking "which one?".
  it('disambiguates a user who holds two memberships', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [other.rows[0].id, userId])

    expect((await activeMembership(userId, 'test-family'))?.role).toBe('CURATOR')
    expect((await activeMembership(userId, 'other-family'))?.role).toBe('MEMBER')
  })
})

// Task 8c, item 2: a self-takedown curator keeps their membership on purpose
// (Task 5's "skipped-self" branch), but /t/[slug]/members rendered
// {m.displayName} for every row with no gate beyond "is this a member of the
// tree" — so that account's name stayed listed, unmarked, to every MEMBER
// forever. Owner decision, 2026-08-18: mask the name, keep the row.
describe('tenantMembers', () => {
  beforeEach(resetDomainTables)

  it('masks the display name of a member whose linked person is under a live takedown', async () => {
    // A live takedown that leaves the membership row in place only happens
    // on the "skipped-self" branch (Task 5): the actor is a CURATOR taking
    // down their OWN linked person. Any takedown of a DIFFERENT member's
    // person deletes that membership outright (members.ts's non-self
    // branch), so there would be no row left to mask — this is the one case
    // this masking exists for.
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const members = await tenantMembers(tenantId)
    const row = members.find((m) => m.userId === curatorId)
    expect(row?.displayName).toBe('Unnamed member')
  })

  it('leaves an ordinary member\'s display name untouched', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { userId: memberUserId } = await seedLinkedMember(tenantId, ctx.user.id)

    const members = await tenantMembers(tenantId)
    const row = members.find((m) => m.userId === memberUserId)
    expect(row?.displayName).toBe('Linked Member')
  })

  // The one that proves this keys on TAKEDOWN, not on removal in general: an
  // ordinary soft delete of the linked person must NOT mask the name — only
  // takedownRepo.liveForMany (the sole reader of the takedown table) decides
  // this, never person.deleted_at directly.
  it('leaves a member\'s display name untouched when their linked person was ordinarily soft-deleted', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { userId: memberUserId, personId: memberPersonId } = await seedLinkedMember(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId: memberPersonId }))

    const members = await tenantMembers(tenantId)
    const row = members.find((m) => m.userId === memberUserId)
    expect(row?.displayName).toBe('Linked Member')
  })
})

// OWNER FIX, 2026-08-18. The three masking sites keyed on
// membership.linked_person_id, which the takedown cascade DELETES for any
// non-self target — so the mask could only ever fire for the self-takedown
// above. They key on takedown.subject_user_id now, written by the cascade in
// the same transaction and before the delete.
//
// On THIS surface the two keyings agree in every reachable state, because a
// membership the cascade deleted leaves no row here to mask (proved in
// tests/takedown-account-name.test.ts). This is the assertion that proves
// tenantMembers really consults the takedown row and not the membership: strip
// linked_person_id off the surviving membership and the mask must hold.
describe('tenantMembers keys on the takedown row, not on membership', () => {
  beforeEach(resetDomainTables)

  it('still masks after the membership loses its linked_person_id', async () => {
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))
    // The one fact the old guard read, removed. takedown.subject_user_id is
    // untouched by this, which is the entire point of recording it.
    await adminQuery(
      `UPDATE membership SET linked_person_id = NULL WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, curatorId],
    )

    const row = (await tenantMembers(tenantId)).find((m) => m.userId === curatorId)
    expect(row?.displayName).toBe('Unnamed member')
  })
})

// Members page "Linked to" column (turn 6a/6b): tenantMembers must select
// linked_person_id, and mask it exactly like displayName for a taken-down
// row — the mask exists so the account behind a masked name can't be
// reconstructed some other way, and the raw id is the one column that could
// do it.
describe('tenantMembers: linkedPersonId', () => {
  beforeEach(resetDomainTables)

  it('returns the linked person id for an ordinary linked member', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { userId: memberUserId, personId } = await seedLinkedMember(tenantId, ctx.user.id)

    const row = (await tenantMembers(tenantId)).find((m) => m.userId === memberUserId)
    expect(row?.linkedPersonId).toBe(personId)
  })

  it('nulls the linked person id on a row masked by a live takedown', async () => {
    const { tenantId, personId, curatorId, ctx } = await seedTenantWithCurator()
    await withTenant(tenantId, (tx) => _takedownPerson(ctx, tx, {
      personId, requestedAt: new Date(), verificationMethod: 'OTHER',
    }))

    const row = (await tenantMembers(tenantId)).find((m) => m.userId === curatorId)
    expect(row?.displayName).toBe('Unnamed member')
    expect(row?.linkedPersonId).toBeNull()
  })

  it('leaves the linked person id untouched when the person was only ordinarily soft-deleted', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const { userId: memberUserId, personId } = await seedLinkedMember(tenantId, ctx.user.id)
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const row = (await tenantMembers(tenantId)).find((m) => m.userId === memberUserId)
    expect(row?.linkedPersonId).toBe(personId)
  })
})

describe('linkedPersonCards', () => {
  beforeEach(resetDomainTables)

  it('returns one query worth of cards, keyed by person id', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anne', surname: 'Keefe' })

    const cards = await linkedPersonCards(tenantId, [personId])
    expect(cards.get(personId)?.displayName).toBe('Anne Keefe')
  })

  it('ignores nulls and dedupes repeated ids without extra queries', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anne', surname: 'Keefe' })

    const cards = await linkedPersonCards(tenantId, [personId, personId, null, null])
    expect(cards.size).toBe(1)
    expect(cards.get(personId)?.displayName).toBe('Anne Keefe')
  })

  it('returns an empty map for an all-null input with no query at all', async () => {
    const { tenantId } = await seedTenantWithCurator()
    expect(await linkedPersonCards(tenantId, [null, null])).toEqual(new Map())
  })

  // A soft-deleted person (which includes every person behind a live
  // takedown) must not resolve to a card — same rule as loadCardMap
  // elsewhere, and the second line of defense behind tenantMembers already
  // nulling linked_person_id for a masked row.
  it('drops a soft-deleted linked person from the result', async () => {
    const { tenantId, ctx } = await seedTenantWithCurator()
    const personId = await seedPerson(tenantId, ctx.user.id, { given: 'Anne', surname: 'Keefe' })
    await withTenant(tenantId, (tx) => _softDeletePerson(ctx, tx, { personId }))

    const cards = await linkedPersonCards(tenantId, [personId])
    expect(cards.has(personId)).toBe(false)
  })
})
