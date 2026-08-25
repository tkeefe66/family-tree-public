import { describe, it, expect, beforeEach } from 'vitest'
import { resolveBareRoute } from '@/lib/bare-routes'
import { treePath } from '@/lib/paths'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('b@example.com', 'B') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Test Family', 'test-family') RETURNING id`)
  tenantId = t.rows[0].id
})

describe('resolveBareRoute', () => {
  // Mutation: `resolveBareRoute` ignoring `build` and always returning
  // `chooserPath()` regardless of membership count. A one-membership user
  // must land on the destination path `build` names, not on the chooser —
  // if the function dropped `build`, this would still see SOME string come
  // back but it would be '/app', not '/t/test-family/tree'.
  it('sends a user with one membership to that tree', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    expect(await resolveBareRoute(userId, treePath)).toBe('/t/test-family/tree')
  })

  // Mutation: `resolveBareRoute` falling through the zero-membership case to
  // a tree path (e.g. treating `memberships.length === 0` the same as `=== 1`
  // and calling `build(undefined)` or similar, or simply omitting the
  // `=== 0` branch so it drops through into the many-memberships branch).
  // A user with no memberships at all must land on the plain chooser with NO
  // `next` param — there is nothing to carry a destination hint FOR, and a
  // stray `?next=` here would be evidence the zero case was never actually
  // distinguished from the many case.
  it('sends a user with no memberships to the chooser', async () => {
    expect(await resolveBareRoute(userId, treePath)).toBe('/app')
  })

  // Carries the intended destination so the choice lands where the user was
  // going, rather than dumping them on the tree of whichever tree they pick.
  //
  // Mutation: the many-memberships branch returning bare `chooserPath()`
  // (i.e. dropping the `next` hint instead of deriving and appending it).
  // With two memberships this must come back as '/app?next=tree', not '/app'
  // — if the `next` hint were dropped, the result would collapse to the same
  // '/app' the zero-membership test above already expects, and this test
  // would fail on the missing query string.
  it('sends a user with two memberships to the chooser, carrying the destination', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [other.rows[0].id, userId])
    expect(await resolveBareRoute(userId, treePath)).toBe('/app?next=tree')
  })
})
