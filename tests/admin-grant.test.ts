// tests/admin-grant.test.ts
//
// platform_admin has no app-pool write path at all — not even the narrow
// column grant email_verified_at gets. This is the one guarantee this file
// exists to pin: nothing short of the postgres role can ever set it.
import { describe, it, beforeEach } from 'vitest'
import { appQuery, adminQuery, resetDomainTables, expectRejectsWith } from './helpers/db'

beforeEach(async () => { await resetDomainTables() })

describe('app_user.platform_admin', () => {
  it('app_rw cannot write it, even on a row it owns', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`,
      ['admin-grant-test@example.com', 'Test'],
    )
    const id = rows[0].id
    await expectRejectsWith(
      appQuery(`UPDATE app_user SET platform_admin = true WHERE id = $1`, [id]),
      /permission denied/i,
    )
  })

  it('app_rw cannot set it on INSERT either', async () => {
    await expectRejectsWith(
      appQuery(
        `INSERT INTO app_user (email, display_name, platform_admin) VALUES ($1, $2, true)`,
        ['admin-grant-test-2@example.com', 'Test'],
      ),
      /permission denied/i,
    )
  })
})
