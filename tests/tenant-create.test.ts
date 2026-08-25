import { describe, it, expect, beforeEach } from 'vitest'
import { pool } from '@/lib/db/client'
import { SlugError } from '@/lib/domain/tenant-slug'
import { createTenantWithCurator } from '@/lib/tenants/create'
import { adminPool, adminQuery, resetDomainTables } from './helpers/db'

async function newUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

beforeEach(async () => { await resetDomainTables() })

describe('createTenantWithCurator', () => {
  it('writes tenant.created_by — the column that has been null on every row since phase 0', async () => {
    const userId = await newUser('curator@example.com')
    const { tenantId, slug } = await createTenantWithCurator(
      adminPool, { name: "The O'Brien Family", slug: 'the-obrien-family', curatorUserId: userId })

    const { rows } = await adminQuery(
      'SELECT name, slug, created_by FROM tenant WHERE id = $1', [tenantId])
    expect(rows[0]).toMatchObject({
      name: "The O'Brien Family", slug: 'the-obrien-family', created_by: userId,
    })
    expect(slug).toBe('the-obrien-family')
  })

  // _createPerson's self-link does `UPDATE membership SET linked_person_id = …`
  // with NO rowCount check, so a person created before the membership row links
  // to nobody and reports success. This asserts the ordering that makes that
  // impossible, not merely that both rows exist at the end.
  it('creates the CURATOR membership, and no person', async () => {
    const userId = await newUser('c2@example.com')
    const { tenantId } = await createTenantWithCurator(
      adminPool, { name: 'Second', slug: 'second-family', curatorUserId: userId })

    const members = await adminQuery(
      'SELECT role, linked_person_id FROM membership WHERE tenant_id = $1', [tenantId])
    expect(members.rows).toEqual([{ role: 'CURATOR', linked_person_id: null }])

    const people = await adminQuery(
      'SELECT count(*)::int AS n FROM person WHERE tenant_id = $1', [tenantId])
    expect((people.rows[0] as { n: number }).n).toBe(0)
  })

  it('validates the slug BEFORE touching the database', async () => {
    const userId = await newUser('c3@example.com')
    await expect(createTenantWithCurator(
      adminPool, { name: 'Bad', slug: '../etc', curatorUserId: userId })).rejects.toThrow(SlugError)

    // Nothing was written. The slug becomes a permanent backup object key
    // (backups/weekly/<stamp>/<slug>.ged), so a row that exists with an
    // unvalidated slug is a path into the bucket that no later check removes.
    const { rows } = await adminQuery('SELECT count(*)::int AS n FROM tenant')
    expect((rows[0] as { n: number }).n).toBe(0)
  })

  it("raises the unique violation on a taken slug when asked to, so a caller can retry", async () => {
    const a = await newUser('a@example.com')
    const b = await newUser('b@example.com')
    await createTenantWithCurator(adminPool, { name: 'One', slug: 'shared-slug', curatorUserId: a })

    await expect(createTenantWithCurator(
      adminPool, { name: 'Two', slug: 'shared-slug', curatorUserId: b }, 'raise'))
      .rejects.toMatchObject({ code: '23505' })
  })

  it("adopts an existing tree's slug when asked to, updating the name and creating no second membership row", async () => {
    const a = await newUser('a2@example.com')
    const first = await createTenantWithCurator(
      adminPool, { name: 'Typo', slug: 'adopt-me', curatorUserId: a }, 'adopt')
    const second = await createTenantWithCurator(
      adminPool, { name: 'Fixed', slug: 'adopt-me', curatorUserId: a }, 'adopt')

    expect(second.tenantId).toBe(first.tenantId)
    const { rows } = await adminQuery('SELECT name FROM tenant WHERE id = $1', [first.tenantId])
    expect(rows[0]).toMatchObject({ name: 'Fixed' })
    const members = await adminQuery(
      'SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1', [first.tenantId])
    expect((members.rows[0] as { n: number }).n).toBe(1)
  })

  // The spec's shared-path gate (§9): the script and the action must produce
  // identical rows for identical inputs. They share this function, so what is
  // actually at risk is the CONNECTION — the script runs as the owner over
  // MIGRATIONS_DATABASE_URL, the action as app_rw over DATABASE_URL, and a
  // column app_rw cannot write would show up here as a difference, not as an
  // error somewhere else later.
  it('produces identical rows over the owner pool and the app pool', async () => {
    const a = await newUser('owner-path@example.com')
    const b = await newUser('app-path@example.com')
    const viaOwner = await createTenantWithCurator(
      adminPool, { name: 'Parity Family', slug: 'parity-owner', curatorUserId: a })
    const viaApp = await createTenantWithCurator(
      pool, { name: 'Parity Family', slug: 'parity-app', curatorUserId: b })

    const shape = async (tenantId: string, userId: string) => {
      const t = await adminQuery(
        'SELECT name, created_by, plan FROM tenant WHERE id = $1', [tenantId])
      const m = await adminQuery(
        'SELECT role, linked_person_id, invited_by FROM membership WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, userId])
      return { tenant: { ...(t.rows[0] as object), created_by: null }, membership: m.rows[0] }
    }
    expect(await shape(viaOwner.tenantId, a)).toEqual(await shape(viaApp.tenantId, b))
  })
  // ATOMICITY. createTenantWithCurator writes two rows — tenant, then
  // membership — and a failure between them is not hypothetical: membership
  // .user_id carries an FK to app_user, so a curator id that does not exist
  // fails the SECOND statement after the first has already landed.
  //
  // The residue is permanent and expensive out of proportion to the cause.
  // The app role has no DELETE grant on tenant, so the orphan cannot be
  // cleaned up by the app; it burns one of the creator's MAX_TENANTS_PER_
  // ACCOUNT slots (the quota counts `tenant WHERE created_by = $1`, and the
  // orphan matches); and it holds that slug against tenant_slug_unique
  // forever, so the name can never be reused.
  //
  // Asserting on the ROW rather than on the throw is the point — the throw
  // happens either way, and only the row count distinguishes atomic from not.
  it('leaves no tenant row behind when the membership insert fails', async () => {
    const ghost = '00000000-0000-0000-0000-0000000000ff'   // no such app_user
    await expect(createTenantWithCurator(
      adminPool, { name: 'Orphan Family', slug: 'orphan-family', curatorUserId: ghost },
    )).rejects.toThrow()

    const t = await adminQuery('SELECT id FROM tenant WHERE slug = $1', ['orphan-family'])
    expect(t.rowCount).toBe(0)
  })

  // ...and the slug must still be free afterwards, which is the consequence
  // that actually reaches a user: "that name is taken" for a tree that does
  // not exist and cannot be deleted.
  it('leaves the slug reusable after a failed create', async () => {
    const ghost = '00000000-0000-0000-0000-0000000000ff'
    await expect(createTenantWithCurator(
      adminPool, { name: 'Retry Family', slug: 'retry-family', curatorUserId: ghost },
    )).rejects.toThrow()

    const real = await newUser('retry@example.com')
    const ok = await createTenantWithCurator(
      adminPool, { name: 'Retry Family', slug: 'retry-family', curatorUserId: real })
    expect(ok.slug).toBe('retry-family')
  })
})
