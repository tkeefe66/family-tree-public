import { describe, it, expect, beforeEach } from 'vitest'
import { createSession } from '@/lib/auth/sessions'
import {
  _createTenantForToken, _isSlugConflict,
  MAX_TENANTS_PER_ACCOUNT, TENANT_CREATE_PER_IP_PER_DAY,
} from '@/lib/actions/tenants'
import { ActionError } from '@/lib/actions/context'
import { RateLimitError } from '@/lib/rate-limit'
import { adminQuery, resetDomainTables } from './helpers/db'

async function verifiedUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    `INSERT INTO app_user (email, display_name, email_verified_at)
     VALUES ($1, $2, now()) RETURNING id`, [email, email])
  return (rows[0] as { id: string }).id
}

async function unverifiedUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

const tokenFor = async (userId: string) => (await createSession(userId)).token

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit, consent CASCADE')
})

describe('createTenantAction — the verified-email gate', () => {
  // "at the action, not only in the UI" (spec §9). A page that hides a button
  // is not a permission check, and this action is reachable by POST from
  // anywhere with a session cookie.
  it('refuses an account with no email_verified_at, writing nothing', async () => {
    const token = await tokenFor(await unverifiedUser('nope@example.com'))
    await expect(_createTenantForToken(token, 'The Nope Family', '203.0.113.10'))
      .rejects.toThrow(ActionError)

    const { rows } = await adminQuery('SELECT count(*)::int AS n FROM tenant')
    expect((rows[0] as { n: number }).n).toBe(0)
  })

  it('creates the tree and the curator membership for a verified account', async () => {
    const userId = await verifiedUser('yes@example.com')
    const { slug } = await _createTenantForToken(await tokenFor(userId), "The O'Brien Family", '203.0.113.11')
    expect(slug).toBe('the-obrien-family')

    const { rows } = await adminQuery(
      `SELECT t.name, t.created_by, m.role, m.linked_person_id
         FROM tenant t JOIN membership m ON m.tenant_id = t.id
        WHERE t.slug = $1`, [slug])
    expect(rows).toEqual([{
      name: "The O'Brien Family", created_by: userId, role: 'CURATOR', linked_person_id: null,
    }])
  })

  it('refuses a blank name before it reaches the slug derivation', async () => {
    const token = await tokenFor(await verifiedUser('blank@example.com'))
    await expect(_createTenantForToken(token, '   ', '203.0.113.12')).rejects.toThrow(ActionError)
  })
})

describe('createTenantAction — slug collisions', () => {
  it('suffixes a taken slug rather than failing', async () => {
    const a = await verifiedUser('a@example.com')
    const b = await verifiedUser('b@example.com')
    expect((await _createTenantForToken(await tokenFor(a), 'Sullivan Family', '203.0.113.13')).slug)
      .toBe('sullivan-family')
    expect((await _createTenantForToken(await tokenFor(b), 'Sullivan Family', '203.0.113.14')).slug)
      .toBe('sullivan-family-2')
  })

  // The race the spec names: two identical names submitted at once both read
  // "free" under a pre-check, and one INSERT loses on tenant_slug_unique.
  // Retry-on-conflict is why both survive. If this ever fails with a 23505
  // reaching the caller, the loop is catching the wrong error shape.
  //
  // On this path the error is NOT wrapped — measured, not assumed:
  // createTenantWithCurator takes a raw pg Queryable and the action hands it
  // `pool`, so the 23505 arrives as pg's own DatabaseError at depth 0 with no
  // `cause`. _isSlugConflict still walks the cause chain as headroom for a
  // future drizzle-backed Queryable; the unit test below covers that branch,
  // since nothing here can reach it.
  it('gives two concurrent identical names two distinct slugs', async () => {
    const a = await verifiedUser('race-a@example.com')
    const b = await verifiedUser('race-b@example.com')
    const [ta, tb] = [await tokenFor(a), await tokenFor(b)]

    const results = await Promise.all([
      _createTenantForToken(ta, 'Race Family', '203.0.113.15'),
      _createTenantForToken(tb, 'Race Family', '203.0.113.16'),
    ])
    const slugs = results.map((r) => r.slug).sort()
    expect(new Set(slugs).size).toBe(2)
    expect(slugs[0]).toBe('race-family')
    expect(slugs[1]).toBe('race-family-2')
  })

  it('never lets a reserved word become a slug', async () => {
    const userId = await verifiedUser('res@example.com')
    const { slug } = await _createTenantForToken(await tokenFor(userId), 'Admin', '203.0.113.17')
    expect(slug).toBe('admin-2')
  })
})

describe('_isSlugConflict', () => {
  // The narrowness is the point. A membership primary-key collision is also a
  // 23505 and means something entirely different — retrying it under a new slug
  // would silently paper over a real bug. Nothing else in this suite defends
  // this: the membership INSERT carries ON CONFLICT DO UPDATE, so that
  // collision is unreachable today and a widened predicate would stay green.
  it('matches only a tenant_slug_unique violation', () => {
    expect(_isSlugConflict({ code: '23505', constraint: 'tenant_slug_unique' })).toBe(true)
    // membership_pk is the real index name in src/lib/db/schema.ts.
    expect(_isSlugConflict({ code: '23505', constraint: 'membership_pk' })).toBe(false)
    expect(_isSlugConflict({ code: '23503', constraint: 'tenant_slug_unique' })).toBe(false)
    expect(_isSlugConflict(new Error('nope'))).toBe(false)
    expect(_isSlugConflict(null)).toBe(false)
    // Wrapped, which is what the cause walk exists for even though today's path
    // delivers the error unwrapped.
    expect(_isSlugConflict({ cause: { code: '23505', constraint: 'tenant_slug_unique' } }))
      .toBe(true)
  })
})

describe('createTenantAction — quotas', () => {
  // A fresh IP per call, deliberately: this test is templated on
  // MAX_TENANTS_PER_ACCOUNT, so raising that constant to
  // TENANT_CREATE_PER_IP_PER_DAY or beyond would make the over-cap call throw
  // RateLimitError — which extends Error, not ActionError — and the test would
  // fail for a reason it does not name. Giving each call its own key takes the
  // limiter out of the picture entirely, at any constant.
  //
  // The original form of this note warned that *omitting* `ip` would drop
  // every call into one shared `tenant:create:ip:noip` bucket. That is no
  // longer reachable: `ip` became a required parameter on 2026-08-18, so the
  // compiler refuses the omission rather than the test having to remember.
  it(`refuses tenant number ${MAX_TENANTS_PER_ACCOUNT + 1} on one account`, async () => {
    const userId = await verifiedUser('cap@example.com')
    const token = await tokenFor(userId)
    for (let i = 0; i < MAX_TENANTS_PER_ACCOUNT; i++) {
      await _createTenantForToken(token, `Capped Family ${i}`, `198.51.100.1${i}`)
    }
    await expect(_createTenantForToken(token, 'One Too Many', '198.51.100.99'))
      .rejects.toThrow(ActionError)

    const { rows } = await adminQuery(
      'SELECT count(*)::int AS n FROM tenant WHERE created_by = $1', [userId])
    expect((rows[0] as { n: number }).n).toBe(MAX_TENANTS_PER_ACCOUNT)
  })

  // The quota counts tenant.created_by, NOT membership rows: accepting an
  // invite is joining someone else's tree, not creating one. An implementation
  // that counted memberships instead passes every other test in this file, so
  // this is the only one that tells the two apart — with MAX_TENANTS_PER_ACCOUNT
  // memberships already in place, it would refuse the very first creation here.
  //
  // A distinct IP per call, so the per-IP limiter cannot interfere at any value
  // of MAX_TENANTS_PER_ACCOUNT.
  it('does not let memberships in other trees spend the creation quota', async () => {
    const userId = await verifiedUser('guest@example.com')
    const ownerId = await verifiedUser('owner@example.com')
    // Written straight to the tables: this is the state an accepted invite
    // leaves behind, and building it here rather than driving the invite flow
    // keeps this test about the quota and nothing else.
    for (let i = 0; i < MAX_TENANTS_PER_ACCOUNT; i++) {
      const created = await adminQuery(
        'INSERT INTO tenant (name, slug, created_by) VALUES ($1, $2, $3) RETURNING id',
        [`Someone Else ${i}`, `someone-else-${i}`, ownerId])
      await adminQuery(
        `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
        [(created.rows[0] as { id: string }).id, userId])
    }

    const token = await tokenFor(userId)
    for (let i = 0; i < MAX_TENANTS_PER_ACCOUNT; i++) {
      await _createTenantForToken(token, `Own Family ${i}`, `198.51.100.2${i}`)
    }

    const { rows } = await adminQuery(
      'SELECT count(*)::int AS n FROM tenant WHERE created_by = $1', [userId])
    expect((rows[0] as { n: number }).n).toBe(MAX_TENANTS_PER_ACCOUNT)
  })

  // The account cap alone is defeated by making accounts, which public signup
  // makes free. Different users, same IP.
  it(`refuses tenant number ${TENANT_CREATE_PER_IP_PER_DAY + 1} from one IP in a day`, async () => {
    const ip = '198.51.100.7'
    for (let i = 0; i < TENANT_CREATE_PER_IP_PER_DAY; i++) {
      const token = await tokenFor(await verifiedUser(`ip-${i}@example.com`))
      await _createTenantForToken(token, `IP Family ${i}`, ip)
    }
    const token = await tokenFor(await verifiedUser('ip-over@example.com'))
    await expect(_createTenantForToken(token, 'Over The Line', ip))
      .rejects.toThrow(RateLimitError)
  })

  it('does not spend an IP slot on an unverified account', async () => {
    const ip = '198.51.100.8'
    const token = await tokenFor(await unverifiedUser('unver@example.com'))
    await expect(_createTenantForToken(token, 'Blocked', ip)).rejects.toThrow(ActionError)

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM rate_limit_hit WHERE key = $1`, [`tenant:create:ip:${ip}`])
    expect((rows[0] as { n: number }).n).toBe(0)
  })
})

describe('createTenantAction — the per-IP limiter is per-IP', () => {
  // The property `ip` being required exists to protect. Before 2026-08-18 the
  // parameter was optional and fell back to a literal 'noip', so any caller
  // that omitted it shared ONE bucket with every other such caller — meaning
  // the first attacker to spend TENANT_CREATE_PER_IP_PER_DAY locked every
  // legitimate signup out of tree creation for a day, from anywhere.
  //
  // Written as "exhaust one address, then prove a DIFFERENT address is still
  // served". A shared-bucket implementation passes the exhaustion half and
  // fails the second half, which is the half that matters.
  it('exhausting one IP does not lock out another', async () => {
    const attacker = await verifiedUser('flood@example.com')
    const attackerToken = await tokenFor(attacker)

    // Spend the whole per-IP budget from one address. MAX_TENANTS_PER_ACCOUNT
    // is smaller than the IP limit, so the account quota refuses first — an
    // ActionError, not a RateLimitError. Either refusal still records the hit,
    // which is what fills the bucket (the "accepted race" createFor documents:
    // assertRateLimit counts before the quota check can refuse).
    for (let i = 0; i < TENANT_CREATE_PER_IP_PER_DAY; i++) {
      await _createTenantForToken(attackerToken, `Flood ${i}`, '198.51.100.200')
        .catch(() => { /* quota refusals still spend an IP slot, by design */ })
    }
    await expect(_createTenantForToken(attackerToken, 'Once More', '198.51.100.200'))
      .rejects.toThrow(RateLimitError)

    // The victim: a different account at a different address, untouched.
    const victim = await verifiedUser('bystander@example.com')
    const { slug } = await _createTenantForToken(
      await tokenFor(victim), 'Bystander Family', '198.51.100.201')
    expect(slug).toBe('bystander-family')
  })
})
