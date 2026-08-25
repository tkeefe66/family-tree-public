// tests/invite-send.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

beforeEach(async () => {
  await resetDomainTables()
  sent = []
  setTransportForTests(async (m) => { sent.push(m) })
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id],
  )
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

afterEach(() => setTransportForTests(null))

describe('_sendInvite', () => {
  it('creates a pending invite and emails a link containing the raw token', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'mary@example.com',
    }))
    const row = await inviteRepo.get(fixture.tenantId, out.inviteId)
    expect(row?.status).toBe('PENDING')
    expect(row?.personId).toBe(fixture.people.joseph)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('mary@example.com')
    // The link must carry the raw token; only its hash is at rest.
    const match = sent[0].text.match(/token=([A-Za-z0-9_-]+)/)
    expect(match).not.toBeNull()
    expect((await inviteRepo.findByToken(match![1]))?.id).toBe(out.inviteId)
  })

  it('refuses a person in another tenant — the tenant-scoped read is the boundary', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: other.people.joseph, email: 'mary@example.com',
      })),
    ).rejects.toThrow(ActionError)
  })

  it('refuses a soft-deleted person', async () => {
    await adminQuery(`UPDATE person SET deleted_at = now() WHERE id = $1`, [fixture.people.joseph])
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'mary@example.com',
      })),
    ).rejects.toThrow(/removed/i)
  })

  it('refuses a person already linked to a member', async () => {
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('taken@example.com', 'Taken') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, other.rows[0].id, fixture.people.joseph],
    )
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'mary@example.com',
      })),
    ).rejects.toThrow(/already/i)
  })

  it('refuses a second outstanding invite to the same address', async () => {
    await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'mary@example.com',
    }))
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.bridget, email: 'mary@example.com',
      })),
    ).rejects.toThrow(/already been invited/i)
  })

  it('refuses an address that already belongs to a member', async () => {
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'actor@example.com',
      })),
    ).rejects.toThrow(/already a member/i)
  })

  it('invites an address that is only a member of a different tenant', async () => {
    // Catches an over-strict already-a-member check: a real user of this app
    // can belong to more than one family tree, and that alone must not block
    // an invite into a tree they haven't joined yet.
    const other = await seedSullivanFixture()
    const u = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('multi@example.com', 'Multi') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [other.tenantId, u.rows[0].id],
    )
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'multi@example.com',
    }))
    expect(out.inviteId).toBeTruthy()
    expect(sent).toHaveLength(1)
  })

  it('refuses an address that is a member of this tenant AND another', async () => {
    // The tenant filter belongs in the WHERE, not a post-hoc comparison on an
    // unordered first row — a user with memberships in two tenants must still
    // be refused for THIS tenant's invite, regardless of row order.
    //
    // "Regardless of row order" is load-bearing, not decorative: measured via
    // EXPLAIN ANALYZE against this exact query shape (`SELECT * FROM
    // membership WHERE user_id = $1`, no ORDER BY, on membership_pk = a
    // unique btree on (tenant_id, user_id)) that Postgres answers it with an
    // Index Scan on membership_pk, returning matches sorted ascending by
    // tenant_id — NOT by insertion order.
    //
    // A broken guard that reads only the first returned row is therefore
    // refuted deterministically only when the OTHER tenant's id is
    // guaranteed to sort before this tenant's id. A first attempt at this
    // (generate a random "other" tenant, retry up to 20 times until its id
    // happened to sort lower than fixture.tenantId) looked deterministic in
    // small samples but wasn't: whether a random draw beats fixture.tenantId
    // is fixture.tenantId's own percentile in the UUID space, which is
    // itself uniformly random across test runs — averaged over many runs,
    // P(20 random draws all fail) = 1/21, an observed ~1-in-15 flake, not a
    // vanishingly rare edge case. Fixed for real by not leaving it to chance
    // at all: this tenant's id is pinned to the all-zero UUID, the lowest
    // possible value, so it sorts before literally any randomly-generated
    // id, every time. Its membership row is also inserted first (this
    // tenant's second) so insertion order agrees with id order too, in case
    // a future planner/stats change ever picks a Seq Scan for this query.
    const otherTenantId = '00000000-0000-0000-0000-000000000000'
    await adminQuery(
      `INSERT INTO tenant (id, name, slug) VALUES ($1, 'Other', 'other-' || gen_random_uuid())`,
      [otherTenantId],
    )

    const u = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('multi2@example.com', 'Multi2') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [otherTenantId, u.rows[0].id],
    )
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [fixture.tenantId, u.rows[0].id],
    )
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'multi2@example.com',
      })),
    ).rejects.toThrow(/already a member/i)
  })

  it('returns no link on the email path — the token must not travel back to the sender', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'mary@example.com',
    }))
    expect(out.link).toBeNull()
  })

  it('refuses a malformed email before touching the database', async () => {
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'not-an-email',
      })),
    ).rejects.toThrow(/email/i)
    expect(sent).toHaveLength(0)
  })
})

// deliver: 'link' exists so a sender can text an invite. It is the same
// invite, created by the same guards — only the delivery differs — so these
// pin the two things that DO differ, and invite-reissue.test.ts pins what
// happens when the one-time link is lost.
describe("_sendInvite with deliver: 'link'", () => {
  it('sends no email and hands the raw token back to the sender instead', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'texted@example.com', deliver: 'link',
    }))
    expect(sent).toHaveLength(0)
    expect(out.link).toContain('/invite/accept?token=')

    // Same assertion the email path makes about its link, and parsed the same
    // way: BASE_URL is not an absolute URL in the test environment, so `new
    // URL` cannot read it. The token in the link must actually resolve to this
    // invite, not merely look like one.
    const token = out.link!.match(/token=([A-Za-z0-9_-]+)/)?.[1]
    expect((await inviteRepo.findByToken(token!))?.id).toBe(out.inviteId)
  })

  it('still creates a PENDING invite bound to the address, not to whoever opens it', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'texted@example.com', deliver: 'link',
    }))
    const row = await inviteRepo.get(fixture.tenantId, out.inviteId)
    expect(row?.status).toBe('PENDING')
    expect(row?.email).toBe('texted@example.com')
  })

  it('is held to every send-time guard — a claimed person is refused and nothing is minted', async () => {
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('taken2@example.com', 'Taken') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, other.rows[0].id, fixture.people.joseph],
    )
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'texted@example.com', deliver: 'link',
      })),
    ).rejects.toThrow(/already/i)
    const rows = await adminQuery(`SELECT id FROM invite WHERE email = 'texted@example.com'`)
    expect(rows.rows).toHaveLength(0)
  })
})

// A partial unique index now enforces "at most one live invite per
// (tenant, email)" at the storage layer, because the application guard alone
// was check-then-write. `live` means unconsumed and unrevoked — expiry cannot
// be in the predicate, since Postgres requires an IMMUTABLE expression and
// `expires_at > now()` is not one. So an EXPIRED invite still occupies the
// index slot, and re-inviting that address must retire it first or the insert
// violates the constraint. These pin both halves.
describe('one live invite per address', () => {
  it('lets you re-invite an address whose earlier invite expired, retiring the old row', async () => {
    const first = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'lapsed@example.com',
    }))
    await adminQuery(`UPDATE invite SET expires_at = now() - interval '1 day' WHERE id = $1`,
      [first.inviteId])

    const second = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'lapsed@example.com',
    }))
    expect(second.inviteId).not.toBe(first.inviteId)

    const rows = await adminQuery(
      `SELECT id, revoked_at FROM invite WHERE email = 'lapsed@example.com' ORDER BY created_at`)
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows[0].revoked_at).not.toBeNull() // the expired one was retired
    expect(rows.rows[1].revoked_at).toBeNull()     // the fresh one is live
  })

  it('still refuses a second invite while the first is genuinely pending', async () => {
    await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'waiting@example.com',
    }))
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.bridget, email: 'waiting@example.com',
      })),
    ).rejects.toThrow(/already been invited/i)
  })

  it('the database refuses two live invites for one address even if the guard is bypassed', async () => {
    const first = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'racer@example.com',
    }))
    const row = await adminQuery(`SELECT tenant_id, person_id, invited_by FROM invite WHERE id = $1`,
      [first.inviteId])
    const r = row.rows[0]
    // Insert directly, exactly as a lost race would — the guard never runs.
    await expect(adminQuery(
      `INSERT INTO invite (tenant_id, person_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'racer@example.com', 'some-other-hash', $3, now() + interval '7 days')`,
      [r.tenant_id, r.person_id, r.invited_by],
    )).rejects.toThrow(/duplicate key|unique/i)
  })

  it('does not constrain a consumed or revoked invite', async () => {
    const a = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'reusable@example.com',
    }))
    await adminQuery(`UPDATE invite SET consumed_at = now() WHERE id = $1`, [a.inviteId])
    const b = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.bridget, email: 'reusable@example.com',
    }))
    await adminQuery(`UPDATE invite SET revoked_at = now() WHERE id = $1`, [b.inviteId])
    // Two dead rows for one address, and a third live one is still allowed.
    await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
      personId: fixture.people.joseph, email: 'reusable@example.com',
    }))
    const rows = await adminQuery(`SELECT count(*)::int AS n FROM invite WHERE email = 'reusable@example.com'`)
    expect(rows.rows[0].n).toBe(3)
  })
})
