// Separate file from tests/takedown-cascade.test.ts on purpose: these two
// tests drive the PUBLIC takedownPersonAction, because the conditional
// session revocation lives in the wrapAction callback (src/lib/actions/
// takedown.ts) and nothing that calls _takedownPerson directly would ever
// exercise it. Driving a public *Action(slug, …) entry point requires
// vi.mock('next/headers') and vi.mock('next/cache') — see
// tests/union-form-action.test.ts:12-32, the only other file that does this
// and documents why. Those vi.mock calls are hoisted to module scope by
// vitest, so putting these two tests in takedown-cascade.test.ts would apply
// the mocks to all 17 tests already in that file. Hence this file.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { SESSION_COOKIE } from '@/lib/auth/sessions'
import { resetDomainTables } from './helpers/db'
import { seedTenantWithCurator, seedLinkedMember, addMembership, createSession, sessionIsLive } from './helpers/fixtures'

// revalidatePath is a no-op outside a request context in Next 16 — it throws
// unless mocked, same reasoning as tests/union-form-action.test.ts:12-15.
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

// takedownPersonAction runs requireMemberAction(), which calls next/headers's
// cookies() — a no-op outside a real Next.js request scope. sessionToken is
// set fresh in each test (via a real createSession() token) and the mock
// factory reads it through closure at call time, not at registration time —
// same pattern as tests/union-form-action.test.ts:27-32.
let sessionToken = ''
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === SESSION_COOKIE ? { name, value: sessionToken } : undefined),
  }),
}))

// Imported after both mocks are registered.
const { takedownPersonAction } = await import('@/lib/actions/takedown')

beforeEach(async () => {
  await resetDomainTables()
})

describe('takedown session revocation', () => {
  it('leaves sessions alone when the account still belongs to another tree', async () => {
    // The mutation this catches: reverting to unconditional revocation. It
    // REQUIRES a fixture where the account is in two tenants — with one
    // tenant both behaviours look identical and the test proves nothing.
    const a = await seedTenantWithCurator()
    const b = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(a.tenantId, a.ctx.user.id)
    await addMembership(b.tenantId, userId, 'MEMBER')
    const { token } = await createSession(userId)
    // sessionToken drives the ACTOR (the curator performing the takedown),
    // not the target being removed — a fresh session for the curator so the
    // action's own requireMemberAction() gate resolves.
    const { token: curatorToken } = await createSession(a.curatorId)
    sessionToken = curatorToken

    const result = await takedownPersonAction(a.slug, {
      personId, requestedAt: new Date(), verificationMethod: 'PHONE_ON_FILE',
    })

    expect(result.ok).toBe(true)
    expect(await sessionIsLive(token)).toBe(true)
  })

  it('revokes sessions when no membership remains anywhere', async () => {
    const a = await seedTenantWithCurator()
    const { personId, userId } = await seedLinkedMember(a.tenantId, a.ctx.user.id)
    const { token } = await createSession(userId)
    const { token: curatorToken } = await createSession(a.curatorId)
    sessionToken = curatorToken

    const result = await takedownPersonAction(a.slug, {
      personId, requestedAt: new Date(), verificationMethod: 'PHONE_ON_FILE',
    })

    expect(result.ok).toBe(true)
    expect(await sessionIsLive(token)).toBe(false)
  })
})
