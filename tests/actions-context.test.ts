import { describe, it, expect, beforeEach, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import {
  _requireMemberForToken,
  _runInTenantForToken,
  wrapAction,
  ActionError,
} from '@/lib/actions/context'
import { createSession } from '@/lib/auth/sessions'
import { RateLimitError } from '@/lib/rate-limit'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('m@example.com', 'M') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Test Family', 'test-family') RETURNING id`)
  tenantId = t.rows[0].id
})

describe('_requireMemberForToken', () => {
  it('valid token for a member resolves ctx with tenantId, role, and linkedPersonId', async () => {
    const personRow = await adminQuery(
      `INSERT INTO person (tenant_id, sex_at_birth) VALUES ($1, 'U') RETURNING id`, [tenantId])
    const personId = personRow.rows[0].id
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'CURATOR', $3)`,
      [tenantId, userId, personId],
    )
    const { token } = await createSession(userId)

    const ctx = await _requireMemberForToken(token, 'test-family')

    expect(ctx.user.id).toBe(userId)
    expect(ctx.tenantId).toBe(tenantId)
    expect(ctx.role).toBe('CURATOR')
    expect(ctx.linkedPersonId).toBe(personId)
  })

  it('member with no linked person gets linkedPersonId: null', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [tenantId, userId],
    )
    const { token } = await createSession(userId)

    const ctx = await _requireMemberForToken(token, 'test-family')

    expect(ctx.linkedPersonId).toBeNull()
  })

  it('valid session but zero memberships throws ActionError', async () => {
    const { token } = await createSession(userId)

    await expect(_requireMemberForToken(token, 'test-family')).rejects.toThrow(ActionError)
    await expect(_requireMemberForToken(token, 'test-family'))
      .rejects.toThrow('You are not a member of that family tree')
  })

  it('invalid/garbage token throws ActionError asking the user to sign in again', async () => {
    await expect(_requireMemberForToken('not-a-real-token', 'test-family')).rejects.toThrow(ActionError)
    await expect(_requireMemberForToken('not-a-real-token', 'test-family')).rejects.toThrow('Please sign in again')
  })

  // The two-membership case, which used to raise AmbiguousTenantError because
  // soleMembership had no correct answer to give. It has one now: the caller
  // names the tree. The older membership is deliberately the CURATOR one, so
  // resolving to it rather than to the named tree would show up as the wrong
  // role and not merely the wrong tenant id — the oldest-first fallback this
  // whole change exists to delete.
  it('resolves the NAMED tree when the user holds two memberships', async () => {
    const older = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Older Family', 'older-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, joined_at) VALUES ($1, $2, 'MEMBER', now())`,
      [tenantId, userId],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, joined_at) VALUES ($1, $2, 'CURATOR', now() - interval '1 day')`,
      [older.rows[0].id, userId],
    )
    const { token } = await createSession(userId)

    const ctx = await _requireMemberForToken(token, 'test-family')
    expect(ctx.tenantId).toBe(tenantId)
    expect(ctx.role).toBe('MEMBER')

    const other = await _requireMemberForToken(token, 'older-family')
    expect(other.tenantId).toBe(older.rows[0].id)
    expect(other.role).toBe('CURATOR')
  })

  // A tree the user is not in is refused outright — never quietly swapped for
  // one they are in. This is the whole point of naming the tenant in the URL.
  it('refuses a tree the user is not a member of', async () => {
    await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other Family', 'other-family')`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [tenantId, userId],
    )
    const { token } = await createSession(userId)

    await expect(_requireMemberForToken(token, 'other-family'))
      .rejects.toThrow('You are not a member of that family tree')
  })
})

describe('_runInTenantForToken', () => {
  it('composes _requireMemberForToken + withTenant, running fn in a tenant-scoped tx', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [tenantId, userId],
    )
    const { token } = await createSession(userId)

    const result = await _runInTenantForToken(token, 'test-family', async (tx, ctx) => {
      const row = await tx.execute(sql`SELECT current_setting('app.tenant_id', true) AS t`)
      expect((row.rows[0] as { t: string }).t).toBe(ctx.tenantId)
      return ctx.tenantId
    })

    expect(result).toBe(tenantId)
  })

  it('propagates ActionError from the membership check without running fn', async () => {
    const { token } = await createSession(userId)
    const fn = vi.fn()

    await expect(_runInTenantForToken(token, 'test-family', fn)).rejects.toThrow(ActionError)
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('wrapAction', () => {
  it('passes through ok data on success', async () => {
    const result = await wrapAction(async () => 'the data')
    expect(result).toEqual({ ok: true, data: 'the data' })
  })

  it('maps ActionError to its message verbatim', async () => {
    const result = await wrapAction(async () => {
      throw new ActionError('a specific user-facing message')
    })
    expect(result).toEqual({ ok: false, error: 'a specific user-facing message' })
  })

  it('maps RateLimitError to a friendly message containing "try again"', async () => {
    const result = await wrapAction(async () => {
      throw new RateLimitError('k', 60)
    })
    expect(result.ok).toBe(false)
    expect((result as { ok: false; error: string }).error).toMatch(/try again/i)
  })

  it('re-throws NEXT_REDIRECT digest errors instead of swallowing them', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })

    await expect(wrapAction(async () => {
      throw redirectError
    })).rejects.toBe(redirectError)
  })

  it('converts an unexpected error to the generic message and logs it', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await wrapAction(async () => {
      throw new Error('some internal db detail that should not leak')
    })

    expect(result).toEqual({ ok: false, error: 'Something went wrong — nothing was saved.' })
    expect(spy).toHaveBeenCalled()

    spy.mockRestore()
  })
})
