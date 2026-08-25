import { describe, it, expect, beforeEach } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'

let tenantId: string
let personId: string
let userId: string

beforeEach(async () => {
  await resetDomainTables()
  const f = await seedSullivanFixture()
  tenantId = f.tenantId
  personId = f.people.joseph
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('inviter@example.com', 'Inviter') RETURNING id`)
  userId = u.rows[0].id
})

describe('invite table', () => {
  it('stores an invite with its tenant, person, inviter and token hash', async () => {
    const res = await adminQuery(
      `INSERT INTO invite (tenant_id, person_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'mary@example.com', 'hash-1', $3, now() + interval '7 days')
       RETURNING id, role, consumed_at, revoked_at, revoked_by`,
      [tenantId, personId, userId],
    )
    expect(res.rows[0].role).toBe('MEMBER')
    expect(res.rows[0].consumed_at).toBeNull()
    expect(res.rows[0].revoked_at).toBeNull()
    expect(res.rows[0].revoked_by).toBeNull()
  })

  it('rejects a duplicate token hash', async () => {
    const insert = () => adminQuery(
      `INSERT INTO invite (tenant_id, person_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'a@example.com', 'same-hash', $3, now() + interval '7 days')`,
      [tenantId, personId, userId],
    )
    await insert()
    await expect(insert()).rejects.toThrow()
  })

  // Outside RLS on purpose (see the plan header). If someone later adds it to
  // 0001_rls.sql's table list, acceptance breaks in a way that is painful to
  // diagnose — the recipient has no tenant context to satisfy the policy.
  it('is not row-level-security protected', async () => {
    const res = await adminQuery(
      `SELECT relrowsecurity FROM pg_class WHERE relname = 'invite'`)
    expect(res.rows[0].relrowsecurity).toBe(false)
  })
})
