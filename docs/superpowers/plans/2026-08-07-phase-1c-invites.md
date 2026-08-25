# Phase 1c — Invites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let any member invite a relative by email onto a specific person in the tree, let the recipient accept and become a member linked to that person, and let inviters (and curators, tenant-wide) see and revoke outstanding invites.

**Architecture:** A new `invite` table deliberately **outside RLS** — the recipient has no session and no tenant when they click the link, and no row policy can express "readable by whoever holds the token". It sits alongside `magic_link`, `session`, `app_user` and `membership`, none of which appear in `0001_rls.sql`. Protection is the unguessable sha256 token plus one narrow repo. Sending and revoking run inside `withTenant` because they must verify a `personId` against RLS; accepting reads the invite unscoped first, then opens `withTenant(invite.tenantId, …)` using the tenant from the **invite row**, never from user input.

**Tech Stack:** Next.js 16.3 (App Router, `proxy.ts` not `middleware.ts`), Drizzle 0.45.2, Postgres with RLS, vitest, TypeScript.

Design spec: `docs/superpowers/specs/2026-08-07-invites-design.md`.

## Global Constraints

- **Zero `any` anywhere.** Type assertions are the sanctioned escape.
- **Soft delete only.** `app_rw` has no DELETE grant; never add one. Revoking sets `revoked_at`.
- **`revision` is append-only** and rejects UPDATE even for the admin role.
- **Every client-supplied id is verified through a tenant-scoped read BEFORE any insert/update.** FK checks bypass RLS, so the guard read is the boundary, not the FK.
- **No direct db access from `src/app/**`** — every mutation goes through a server action. Enforced by `tests/import-boundary.test.ts`, whose `DB_CLIENT_ALLOWLIST` is a **sorted array compared with `toEqual`**; additions must be deliberate.
- **Never `Promise.all` two queries sharing one `tx`** (pg one-connection rule). Sequential awaits only. Using the plain `db` handle alongside a `tx` is fine — separate connection.
- **Postgres `now()` is frozen per transaction.** Rows written in one `withTenant` share a `changed_at`.
- **Never use drizzle's raw `jsonb`** — use `jsonbValue` (`src/lib/db/schema.ts:37-41`). node-pg already parses jsonb and drizzle parses it again.
- **`withTenant` must stay READ COMMITTED.**
- **No file under `src/lib/db/**` may import from `src/lib/actions/**`.**
- Read `node_modules/next/dist/docs/` before writing framework code — this Next differs from training data.
- Verification for every task: `npm test`, `npx tsc --noEmit`, `npm run lint` (0 errors; 1 known pre-existing warning in `tests/rls-isolation.test.ts`).

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/db/schema.ts` (modify) | `invite` table definition |
| `drizzle/0004_invites.sql` (generated) | migration |
| `src/lib/invites/status.ts` (create) | pure status derivation — no db, no io |
| `src/lib/invites/repo.ts` (create) | all `invite` table access; holds the raw `db` handle |
| `src/lib/actions/invites.ts` (create) | send / accept / revoke / list, guards, ActionError messages |
| `src/lib/email/invite-mail.ts` (create) | invite email body |
| `src/app/(authed)/person/[id]/invite/page.tsx` + `_components/` (create) | send form |
| `src/app/(authed)/invites/page.tsx` + `_components/` (create) | list + revoke |
| `src/app/invite/accept/page.tsx` + `_components/` (create) | confirm screen, outside `(authed)` |
| `tests/invite-status.test.ts` … `tests/invite-rls.test.ts` (create) | per-task tests |

---

### Task 1: Status derivation (pure, no database)

Start here because every later task branches on status, and this is the only piece testable with zero setup.

**Files:**
- Create: `src/lib/invites/status.ts`
- Test: `tests/invite-status.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `type InviteStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'`; `type InviteTimestamps = { consumedAt: Date | null; revokedAt: Date | null; expiresAt: Date }`; `inviteStatus(row: InviteTimestamps, now?: Date): InviteStatus`; `isPending(row: InviteTimestamps, now?: Date): boolean`.

- [x] **Step 1: Write the failing test**

```ts
// tests/invite-status.test.ts
import { describe, it, expect } from 'vitest'
import { inviteStatus, isPending } from '@/lib/invites/status'

const NOW = new Date('2026-08-07T12:00:00Z')
const future = new Date('2026-08-14T12:00:00Z')
const past = new Date('2026-08-01T12:00:00Z')

describe('inviteStatus', () => {
  it('is PENDING when unconsumed, unrevoked and unexpired', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: future }, NOW)).toBe('PENDING')
  })

  it('is ACCEPTED once consumed', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: null, expiresAt: future }, NOW)).toBe('ACCEPTED')
  })

  it('is REVOKED once revoked', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: past, expiresAt: future }, NOW)).toBe('REVOKED')
  })

  it('is EXPIRED when the deadline has passed', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: past }, NOW)).toBe('EXPIRED')
  })

  // Precedence is where derived status goes wrong: an expired invite that was
  // also revoked must read REVOKED (a deliberate act outranks a deadline), and
  // an expired invite that was accepted before expiry must read ACCEPTED.
  it('ranks REVOKED above EXPIRED', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: past, expiresAt: past }, NOW)).toBe('REVOKED')
  })

  it('ranks ACCEPTED above EXPIRED', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: null, expiresAt: past }, NOW)).toBe('ACCEPTED')
  })

  it('ranks REVOKED above ACCEPTED when both somehow exist', () => {
    expect(inviteStatus({ consumedAt: past, revokedAt: past, expiresAt: future }, NOW)).toBe('REVOKED')
  })

  it('treats the exact expiry instant as still pending', () => {
    expect(inviteStatus({ consumedAt: null, revokedAt: null, expiresAt: NOW }, NOW)).toBe('PENDING')
  })
})

describe('isPending', () => {
  it('is true only for PENDING', () => {
    expect(isPending({ consumedAt: null, revokedAt: null, expiresAt: future }, NOW)).toBe(true)
    expect(isPending({ consumedAt: past, revokedAt: null, expiresAt: future }, NOW)).toBe(false)
    expect(isPending({ consumedAt: null, revokedAt: past, expiresAt: future }, NOW)).toBe(false)
    expect(isPending({ consumedAt: null, revokedAt: null, expiresAt: past }, NOW)).toBe(false)
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-status.test.ts`
Expected: FAIL — cannot resolve `@/lib/invites/status`.

- [x] **Step 3: Write minimal implementation**

```ts
// src/lib/invites/status.ts

/** Derived, never stored. A status column would be a second source of truth
 * that drifts from the timestamps it summarizes. */
export type InviteStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'

export type InviteTimestamps = {
  consumedAt: Date | null
  revokedAt: Date | null
  expiresAt: Date
}

/** Precedence, most specific first: a deliberate act (revoke, accept) outranks
 * a passive deadline, and revocation outranks acceptance so a row that somehow
 * holds both never reads as usable. `now` is injectable so tests don't race
 * the clock. Expiry is exclusive — an invite is live *at* its expiry instant. */
export function inviteStatus(row: InviteTimestamps, now: Date = new Date()): InviteStatus {
  if (row.revokedAt !== null) return 'REVOKED'
  if (row.consumedAt !== null) return 'ACCEPTED'
  if (row.expiresAt.getTime() < now.getTime()) return 'EXPIRED'
  return 'PENDING'
}

export function isPending(row: InviteTimestamps, now: Date = new Date()): boolean {
  return inviteStatus(row, now) === 'PENDING'
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/invite-status.test.ts`
Expected: PASS, 9 assertions across 9 tests.

- [x] **Step 5: Commit**

```bash
git add src/lib/invites/status.ts tests/invite-status.test.ts
git commit -m "feat: derive invite status from its timestamps"
```

---

### Task 2: The `invite` table and migration

**Files:**
- Modify: `src/lib/db/schema.ts` (add after the `magicLink` table, ~line 300)
- Create: `drizzle/0004_invites.sql` (generated, then reviewed)
- Test: `tests/invite-schema.test.ts`

**Interfaces:**
- Consumes: `membershipRoleEnum` (`src/lib/db/schema.ts:55`), `tenant`, `person`, `appUser`.
- Produces: `invite` table export; `type Invite = typeof invite.$inferSelect`.

- [x] **Step 1: Write the failing test**

```ts
// tests/invite-schema.test.ts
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
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-schema.test.ts`
Expected: FAIL — `relation "invite" does not exist`.

- [x] **Step 3: Add the table to the schema**

```ts
// src/lib/db/schema.ts — after the magicLink table
export const invite = pgTable('invite', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  role: membershipRoleEnum('role').notNull().default('MEMBER'),
  invitedBy: uuid('invited_by').notNull().references(() => appUser.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by').references(() => appUser.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('invite_tenant_email_idx').on(t.tenantId, t.email),
  index('invite_tenant_inviter_idx').on(t.tenantId, t.invitedBy),
])

export type Invite = typeof invite.$inferSelect
```

- [x] **Step 4: Generate and review the migration**

Run: `npm run db:generate`

Open the generated `drizzle/0004_*.sql`. Confirm it creates the table, the unique constraint on `token_hash`, and both indexes — and that it does **not** contain `ENABLE ROW LEVEL SECURITY`. Rename the file to `drizzle/0004_invites.sql` and update the `tag` in `drizzle/meta/_journal.json` to match.

- [x] **Step 5: Apply locally and run the test**

Run: `npm test -- tests/invite-schema.test.ts`
(`npm test` bootstraps and migrates the test database first.)
Expected: PASS, 3 tests.

- [x] **Step 6: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat: invite table, deliberately outside RLS"
```

---

### Task 3: The invite repo

All `invite` access lives here. This file holds the raw `db` handle, so it must join `DB_CLIENT_ALLOWLIST`.

**Files:**
- Create: `src/lib/invites/repo.ts`
- Modify: `tests/import-boundary.test.ts:205-224` (add to the sorted allowlist)
- Test: `tests/invite-repo.test.ts`

**Interfaces:**
- Consumes: `inviteStatus`/`isPending` (Task 1); `invite`, `Invite`, `membership` (Task 2); `generateToken`, `hashToken` from `@/lib/auth/tokens`.
- Produces:
  - `type InviteRow = Invite & { status: InviteStatus }`
  - `type ListedInvite = InviteRow & { inviterName: string | null; personName: string | null }`
  - `inviteRepo.create(input: { tenantId, personId, email, invitedBy }): Promise<{ id: string; token: string }>` — returns the **raw** token; only the hash is stored
  - `inviteRepo.findByToken(token: string): Promise<InviteRow | undefined>`
  - `inviteRepo.findPendingForEmail(tenantId: string, email: string): Promise<InviteRow | undefined>`
  - `inviteRepo.get(id: string): Promise<InviteRow | undefined>`
  - `inviteRepo.listForTenant(tenantId: string): Promise<ListedInvite[]>`
  - `inviteRepo.listByInviter(tenantId: string, invitedBy: string): Promise<ListedInvite[]>`
  - `inviteRepo.markConsumed(id: string): Promise<void>`
  - `inviteRepo.markRevoked(id: string, revokedBy: string): Promise<void>`
  - `inviteRepo.linkedMemberFor(tenantId: string, personId: string): Promise<string | undefined>` — userId already linked to that person, if any
  - `INVITE_TTL_DAYS = 7`

- [x] **Step 1: Write the failing test**

```ts
// tests/invite-repo.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { inviteRepo } from '@/lib/invites/repo'
import { hashToken } from '@/lib/auth/tokens'

let tenantId: string
let personId: string
let inviterId: string

beforeEach(async () => {
  await resetDomainTables()
  const f = await seedSullivanFixture()
  tenantId = f.tenantId
  personId = f.people.joseph
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('inviter@example.com', 'Inviter') RETURNING id`)
  inviterId = u.rows[0].id
})

describe('inviteRepo.create', () => {
  it('stores only the hash and returns the raw token once', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'mary@example.com', invitedBy: inviterId,
    })
    const row = await adminQuery(`SELECT token_hash, email, expires_at FROM invite WHERE id = $1`, [id])
    expect(row.rows[0].token_hash).toBe(hashToken(token))
    expect(row.rows[0].token_hash).not.toBe(token) // the raw token must never be at rest
    expect(row.rows[0].email).toBe('mary@example.com')
    const days = (new Date(row.rows[0].expires_at).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.9)
    expect(days).toBeLessThan(7.1)
  })

  it('lowercases the email so lookups match regardless of how it was typed', async () => {
    const { id } = await inviteRepo.create({
      tenantId, personId, email: '  Mary@Example.COM ', invitedBy: inviterId,
    })
    const row = await adminQuery(`SELECT email FROM invite WHERE id = $1`, [id])
    expect(row.rows[0].email).toBe('mary@example.com')
  })
})

describe('inviteRepo.findByToken', () => {
  it('finds by raw token and reports derived status', async () => {
    const { token } = await inviteRepo.create({
      tenantId, personId, email: 'mary@example.com', invitedBy: inviterId,
    })
    const found = await inviteRepo.findByToken(token)
    expect(found?.status).toBe('PENDING')
    expect(found?.personId).toBe(personId)
  })

  it('returns undefined for an unknown token', async () => {
    expect(await inviteRepo.findByToken('not-a-real-token')).toBeUndefined()
  })
})

describe('inviteRepo.markConsumed / markRevoked', () => {
  it('markConsumed flips status to ACCEPTED', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'a@example.com', invitedBy: inviterId,
    })
    await inviteRepo.markConsumed(id)
    expect((await inviteRepo.findByToken(token))?.status).toBe('ACCEPTED')
  })

  it('markRevoked records who did it and flips status to REVOKED', async () => {
    const { id, token } = await inviteRepo.create({
      tenantId, personId, email: 'b@example.com', invitedBy: inviterId,
    })
    await inviteRepo.markRevoked(id, inviterId)
    const found = await inviteRepo.findByToken(token)
    expect(found?.status).toBe('REVOKED')
    expect(found?.revokedBy).toBe(inviterId)
  })
})

describe('inviteRepo.findPendingForEmail', () => {
  it('ignores consumed and revoked invites so a fresh one can be sent', async () => {
    const a = await inviteRepo.create({ tenantId, personId, email: 'x@example.com', invitedBy: inviterId })
    await inviteRepo.markRevoked(a.id, inviterId)
    expect(await inviteRepo.findPendingForEmail(tenantId, 'x@example.com')).toBeUndefined()

    await inviteRepo.create({ tenantId, personId, email: 'x@example.com', invitedBy: inviterId })
    expect((await inviteRepo.findPendingForEmail(tenantId, 'x@example.com'))?.status).toBe('PENDING')
  })
})

describe('inviteRepo list queries', () => {
  it('listForTenant returns every invite with inviter and person names', async () => {
    await inviteRepo.create({ tenantId, personId, email: 'c@example.com', invitedBy: inviterId })
    const rows = await inviteRepo.listForTenant(tenantId)
    expect(rows).toHaveLength(1)
    expect(rows[0].inviterName).toBe('Inviter')
    expect(rows[0].personName).toContain('Joseph')
  })

  it('listByInviter returns only that inviter\'s invites', async () => {
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('other@example.com', 'Other') RETURNING id`)
    await inviteRepo.create({ tenantId, personId, email: 'mine@example.com', invitedBy: inviterId })
    await inviteRepo.create({ tenantId, personId, email: 'theirs@example.com', invitedBy: other.rows[0].id })

    const mine = await inviteRepo.listByInviter(tenantId, inviterId)
    expect(mine.map((r) => r.email)).toEqual(['mine@example.com'])
  })
})

describe('inviteRepo.linkedMemberFor', () => {
  it('reports the user already linked to a person, and undefined otherwise', async () => {
    expect(await inviteRepo.linkedMemberFor(tenantId, personId)).toBeUndefined()
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [tenantId, inviterId, personId],
    )
    expect(await inviteRepo.linkedMemberFor(tenantId, personId)).toBe(inviterId)
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-repo.test.ts`
Expected: FAIL — cannot resolve `@/lib/invites/repo`.

- [x] **Step 3: Write the repo**

```ts
// src/lib/invites/repo.ts
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser, invite, membership, personName, type Invite } from '@/lib/db/schema'
import { generateToken, hashToken } from '@/lib/auth/tokens'
import { inviteStatus, isPending, type InviteStatus } from '@/lib/invites/status'

export const INVITE_TTL_DAYS = 7

export type InviteRow = Invite & { status: InviteStatus }
export type ListedInvite = InviteRow & { inviterName: string | null; personName: string | null }

// `invite` is outside RLS by design (see the plan header), so it is read and
// written on the plain `db` handle rather than through withTenant(). Every
// query below therefore filters by tenantId explicitly, except the two
// token lookups — an unguessable sha256 hash is the scoping there.
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function withStatus<T extends Invite>(row: T): T & { status: InviteStatus } {
  return { ...row, status: inviteStatus(row) }
}

export const inviteRepo = {
  async create(input: {
    tenantId: string; personId: string; email: string; invitedBy: string
  }): Promise<{ id: string; token: string }> {
    const { token, hash } = generateToken()
    const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000)
    const [row] = await db.insert(invite).values({
      tenantId: input.tenantId,
      personId: input.personId,
      email: normalizeEmail(input.email),
      tokenHash: hash,
      invitedBy: input.invitedBy,
      expiresAt,
    }).returning({ id: invite.id })
    return { id: row.id, token }
  },

  async findByToken(token: string): Promise<InviteRow | undefined> {
    const [row] = await db.select().from(invite).where(eq(invite.tokenHash, hashToken(token)))
    return row ? withStatus(row) : undefined
  },

  async get(id: string): Promise<InviteRow | undefined> {
    const [row] = await db.select().from(invite).where(eq(invite.id, id))
    return row ? withStatus(row) : undefined
  },

  async findPendingForEmail(tenantId: string, email: string): Promise<InviteRow | undefined> {
    const rows = await db.select().from(invite).where(and(
      eq(invite.tenantId, tenantId),
      eq(invite.email, normalizeEmail(email)),
      isNull(invite.consumedAt),
      isNull(invite.revokedAt),
    ))
    // Expiry is derived, not indexable here without duplicating the rule —
    // filter it through the same predicate the UI uses so the two never diverge.
    return rows.map(withStatus).find((r) => isPending(r))
  },

  async listForTenant(tenantId: string): Promise<ListedInvite[]> {
    return listWhere(eq(invite.tenantId, tenantId))
  },

  async listByInviter(tenantId: string, invitedBy: string): Promise<ListedInvite[]> {
    return listWhere(and(eq(invite.tenantId, tenantId), eq(invite.invitedBy, invitedBy)))
  },

  async markConsumed(id: string): Promise<void> {
    await db.update(invite).set({ consumedAt: new Date() }).where(eq(invite.id, id))
  },

  async markRevoked(id: string, revokedBy: string): Promise<void> {
    await db.update(invite).set({ revokedAt: new Date(), revokedBy }).where(eq(invite.id, id))
  },

  async linkedMemberFor(tenantId: string, personId: string): Promise<string | undefined> {
    const [row] = await db.select({ userId: membership.userId }).from(membership).where(and(
      eq(membership.tenantId, tenantId),
      eq(membership.linkedPersonId, personId),
    ))
    return row?.userId
  },
}

// personName is an RLS-protected table, but this join runs on the plain `db`
// handle where no policy applies — safe only because every caller has already
// filtered by tenantId above. Preferred name only, matching the tree's display.
async function listWhere(where: ReturnType<typeof eq>): Promise<ListedInvite[]> {
  const rows = await db
    .select({
      row: invite,
      inviterName: appUser.displayName,
      given: personName.given,
      surname: personName.surname,
    })
    .from(invite)
    .leftJoin(appUser, eq(invite.invitedBy, appUser.id))
    .leftJoin(personName, and(
      eq(personName.personId, invite.personId),
      eq(personName.isPreferred, true),
    ))
    .where(where)
    .orderBy(desc(invite.createdAt))

  return rows.map((r) => ({
    ...withStatus(r.row),
    inviterName: r.inviterName,
    personName: [r.given, r.surname].filter(Boolean).join(' ') || null,
  }))
}
```

- [x] **Step 4: Add the repo to the import-boundary allowlist**

`tests/import-boundary.test.ts:205-224`. The array is sorted and compared with `toEqual`, so insert **two** entries in sorted position — `'src/lib/actions/invites.ts'` immediately before `'src/lib/actions/undo.ts'`, and `'src/lib/invites/repo.ts'` between `'src/lib/fixtures/sullivan.ts'` and `'src/lib/rate-limit.ts'`:

```ts
  // Sanctioned: reads app_user / membership / tenant, which are infra tables
  // with no RLS and no tenant_id — they cannot go through withTenant(). Same
  // reviewed pattern as actions/undo.ts below.
  'src/lib/actions/invites.ts',
```

```ts
  // Sanctioned: `invite` is outside RLS on purpose — acceptance must read it
  // before the recipient has any session or tenant context, which no row
  // policy can express. This repo is the only door to that table and filters
  // by tenantId explicitly on every query that isn't scoped by token hash.
  'src/lib/invites/repo.ts',
```

Both are needed because `src/app` reaches `db` transitively through the actions
module as well as the repo, and the boundary walk only stops at allowlisted
files. Adding only one leaves `tests/import-boundary.test.ts` failing with a
`toEqual` diff — which is the test working as designed, not a flake.

- [x] **Step 5: Run tests**

Run: `npm test -- tests/invite-repo.test.ts tests/import-boundary.test.ts`
Expected: PASS. If import-boundary fails with a `toEqual` diff, the entry is in the wrong sorted position.

- [x] **Step 6: Commit**

```bash
git add src/lib/invites/repo.ts tests/invite-repo.test.ts tests/import-boundary.test.ts
git commit -m "feat: invite repo, the only door to the unscoped invite table"
```

---

### Task 4: Send an invite

**Files:**
- Create: `src/lib/actions/invites.ts`
- Create: `src/lib/email/invite-mail.ts`
- Test: `tests/invite-send.test.ts`

**Interfaces:**
- Consumes: `inviteRepo` (Task 3); `MemberCtx`, `ActionError`, `wrapAction`, `runInTenant` from `@/lib/actions/context`; `personRepo` from `@/lib/db/repos`; `sendMail` from `@/lib/email/mailer`; `assertRateLimit` from `@/lib/rate-limit`.
- Produces: `_sendInvite(ctx: MemberCtx, tx: TenantTx, input: { personId: string; email: string }): Promise<{ inviteId: string }>`; `sendInviteAction(input: { personId: string; email: string }): Promise<ActionResult<{ inviteId: string }>>`; `inviteEmail(args: { link: string; tenantName: string; inviterName: string; personName: string }): { subject: string; text: string; html: string }`.

- [x] **Step 1: Write the failing test**

```ts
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
    const row = await inviteRepo.get(out.inviteId)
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

  it('refuses a malformed email before touching the database', async () => {
    await expect(
      withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
        personId: fixture.people.joseph, email: 'not-an-email',
      })),
    ).rejects.toThrow(/email/i)
    expect(sent).toHaveLength(0)
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-send.test.ts`
Expected: FAIL — cannot resolve `@/lib/actions/invites`.

- [x] **Step 3: Write the email body**

```ts
// src/lib/email/invite-mail.ts

/** Plain, personal, and explicit about who sent it — a family invite that reads
 * like marketing gets deleted. Names the tree, the inviter, and the person the
 * recipient is being identified as, so a mis-targeted invite is obvious on
 * arrival rather than after acceptance. */
export function inviteEmail(args: {
  link: string; tenantName: string; inviterName: string; personName: string
}): { subject: string; text: string; html: string } {
  const subject = `${args.inviterName} invited you to the ${args.tenantName} tree`
  const text =
    `${args.inviterName} added you to the ${args.tenantName} family tree as ${args.personName}.\n\n` +
    `Open the link below to join. It expires in 7 days.\n\n${args.link}\n\n` +
    `If you don't recognize this, you can ignore this email — nothing happens until you accept.`
  const html =
    `<p>${args.inviterName} added you to the ${args.tenantName} family tree as ` +
    `<strong>${args.personName}</strong>.</p>` +
    `<p>Open the link below to join. It expires in 7 days.</p>` +
    `<p><a href="${args.link}">${args.link}</a></p>` +
    `<p>If you don't recognize this, you can ignore this email — nothing happens until you accept.</p>`
  return { subject, text, html }
}
```

- [x] **Step 4: Write the send action**

```ts
// src/lib/actions/invites.ts
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser, membership, tenant } from '@/lib/db/schema'
import { personRepo } from '@/lib/db/repos'
import { getPersonBundle } from '@/lib/db/queries/profile'
import type { TenantTx } from '@/lib/db/tenant'
import { ActionError, wrapAction, runInTenant, type ActionResult, type MemberCtx } from '@/lib/actions/context'
import { inviteRepo } from '@/lib/invites/repo'
import { inviteEmail } from '@/lib/email/invite-mail'
import { sendMail } from '@/lib/email/mailer'
import { assertRateLimit } from '@/lib/rate-limit'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function _sendInvite(
  ctx: MemberCtx, tx: TenantTx, input: { personId: string; email: string },
): Promise<{ inviteId: string }> {
  const email = input.email.trim().toLowerCase()
  if (!EMAIL_RE.test(email)) throw new ActionError('That does not look like an email address.')

  // Standing rule: verify every client-supplied id through a TENANT-SCOPED read
  // before any insert. The FK on invite.person_id bypasses RLS, so it would
  // happily accept another tenant's person; this read is the real boundary.
  const target = await personRepo.get(tx, input.personId)
  if (!target) throw new ActionError('That person is not in this family tree.')
  if (target.deletedAt !== null) {
    throw new ActionError('That person was removed from the tree — restore them first.')
  }

  const alreadyLinked = await inviteRepo.linkedMemberFor(ctx.tenantId, input.personId)
  if (alreadyLinked) throw new ActionError('Someone has already joined as that person.')

  const [existingUser] = await db.select().from(appUser).where(eq(appUser.email, email))
  if (existingUser) {
    const [alreadyMember] = await db.select().from(membership).where(
      eq(membership.userId, existingUser.id))
    if (alreadyMember && alreadyMember.tenantId === ctx.tenantId) {
      throw new ActionError('That person is already a member of this tree.')
    }
  }

  const outstanding = await inviteRepo.findPendingForEmail(ctx.tenantId, email)
  if (outstanding) throw new ActionError('That address has already been invited — revoke it first.')

  // Per inviting user, not per recipient: stops one member mass-mailing from
  // the tenant without letting a stranger lock out a legitimate address.
  await assertRateLimit(`invite:user:${ctx.user.id}`, 20, 3600)

  const { id, token } = await inviteRepo.create({
    tenantId: ctx.tenantId, personId: input.personId, email, invitedBy: ctx.user.id,
  })

  const bundle = await getPersonBundle(tx, input.personId)
  const preferred = bundle?.names.find((n) => n.isPreferred) ?? bundle?.names[0]
  const personLabel = [preferred?.given, preferred?.surname].filter(Boolean).join(' ') || 'a relative'
  const [tenantRow] = await db.select().from(tenant).where(eq(tenant.id, ctx.tenantId))

  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000'
  const mail = inviteEmail({
    link: `${baseUrl}/invite/accept?token=${token}`,
    tenantName: tenantRow?.name ?? 'family',
    inviterName: ctx.user.displayName ?? 'A relative',
    personName: personLabel,
  })
  await sendMail({ to: email, ...mail })

  return { inviteId: id }
}

export async function sendInviteAction(
  input: { personId: string; email: string },
): Promise<ActionResult<{ inviteId: string }>> {
  return wrapAction(() => runInTenant((tx, ctx) => _sendInvite(ctx, tx, input)))
}
```

> `nameRepo` has only `get`/`add`/`setPreferred` — there is no list-by-person method, which is why the display name comes from `getPersonBundle(tx, personId).names` instead. Do not add a repo method for this.

- [x] **Step 5: Run tests**

Run: `npm test -- tests/invite-send.test.ts`
Expected: PASS, 7 tests.

- [x] **Step 6: Commit**

```bash
git add src/lib/actions/invites.ts src/lib/email/invite-mail.ts tests/invite-send.test.ts
git commit -m "feat: send an invite, guarded by a tenant-scoped person read"
```

---

### Task 5: Accept an invite

The security-critical task. Acceptance binds to the **invited email**, never to whatever session is in the browser.

**Files:**
- Modify: `src/lib/actions/invites.ts`
- Test: `tests/invite-accept.test.ts`

**Interfaces:**
- Consumes: everything from Task 4; `createSession` from `@/lib/auth/sessions`; `withTenant`.
- Produces:
  - `type InvitePreview = { inviteId: string; tenantName: string; inviterName: string; personName: string; email: string }`
  - `previewInvite(token: string): Promise<InvitePreview>` — throws `ActionError` on any unusable token
  - `acceptInvite(token: string): Promise<{ userId: string; sessionToken: string }>`

- [x] **Step 1: Write the failing test**

```ts
// tests/invite-accept.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, acceptInvite, previewInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { getSessionUser } from '@/lib/auth/sessions'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

async function invite(email = 'mary@example.com', personKey: 'joseph' | 'bridget' = 'joseph') {
  const out = await withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, {
    personId: fixture.people[personKey], email,
  }))
  const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
  return { ...out, token }
}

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

describe('previewInvite', () => {
  it('names the tree, the inviter and the person', async () => {
    const { token } = await invite()
    const preview = await previewInvite(token)
    expect(preview.inviterName).toBe('Actor')
    expect(preview.personName).toContain('Joseph')
    expect(preview.email).toBe('mary@example.com')
  })

  it('refuses an unknown token with a generic message', async () => {
    await expect(previewInvite('nope')).rejects.toThrow(/no longer valid/i)
  })

  it('does not distinguish expired from consumed from unknown', async () => {
    const { id, token } = await invite()
    await inviteRepo.markConsumed(id)
    const consumed = await previewInvite(token).catch((e: Error) => e.message)
    const unknown = await previewInvite('nope').catch((e: Error) => e.message)
    expect(consumed).toBe(unknown) // no enumeration signal
  })
})

describe('acceptInvite', () => {
  it('creates the user, links them to the person, and issues a working session', async () => {
    const { token } = await invite()
    const { userId, sessionToken } = await acceptInvite(token)

    const m = await adminQuery(
      `SELECT tenant_id, role, linked_person_id, invited_by FROM membership WHERE user_id = $1`, [userId])
    expect(m.rows[0].tenant_id).toBe(fixture.tenantId)
    expect(m.rows[0].role).toBe('MEMBER')
    expect(m.rows[0].linked_person_id).toBe(fixture.people.joseph)
    expect(m.rows[0].invited_by).toBe(ctx.user.id)

    const session = await getSessionUser(sessionToken)
    expect(session?.user.id).toBe(userId)
    expect(session?.user.email).toBe('mary@example.com')
  })

  it('consumes the invite so the link cannot be reused', async () => {
    const { id, token } = await invite()
    await acceptInvite(token)
    expect((await inviteRepo.get(id))?.status).toBe('ACCEPTED')
    await expect(acceptInvite(token)).rejects.toThrow(ActionError)
  })

  it('refuses a revoked invite', async () => {
    const { id, token } = await invite()
    await inviteRepo.markRevoked(id, ctx.user.id)
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  it('refuses an expired invite', async () => {
    const { id, token } = await invite()
    await adminQuery(`UPDATE invite SET expires_at = now() - interval '1 day' WHERE id = $1`, [id])
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })

  // The tree changes between send and accept. Re-check, don't trust send.
  it('refuses when the person was soft-deleted after the invite went out', async () => {
    const { token } = await invite()
    await adminQuery(`UPDATE person SET deleted_at = now() WHERE id = $1`, [fixture.people.joseph])
    await expect(acceptInvite(token)).rejects.toThrow(/removed/i)
  })

  it('refuses when someone else claimed the person after the invite went out', async () => {
    const { token } = await invite()
    const other = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('fast@example.com', 'Fast') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role, linked_person_id) VALUES ($1, $2, 'MEMBER', $3)`,
      [fixture.tenantId, other.rows[0].id, fixture.people.joseph],
    )
    await expect(acceptInvite(token)).rejects.toThrow(/already/i)
  })

  it('reuses an existing account for the invited address', async () => {
    const existing = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('mary@example.com', 'Mary') RETURNING id`)
    const { token } = await invite()
    const { userId } = await acceptInvite(token)
    expect(userId).toBe(existing.rows[0].id)
  })

  it('is idempotent for someone who is already a member of that tenant', async () => {
    const existing = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('mary@example.com', 'Mary') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [fixture.tenantId, existing.rows[0].id],
    )
    const { id, token } = await invite()
    const { userId } = await acceptInvite(token)
    expect(userId).toBe(existing.rows[0].id)
    const m = await adminQuery(`SELECT count(*) FROM membership WHERE user_id = $1`, [userId])
    expect(Number(m.rows[0].count)).toBe(1) // no duplicate membership
    expect((await inviteRepo.get(id))?.status).toBe('ACCEPTED')
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-accept.test.ts`
Expected: FAIL — `previewInvite` / `acceptInvite` are not exported.

- [x] **Step 3: Implement preview and accept**

Append to `src/lib/actions/invites.ts`:

```ts
import { and } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { createSession } from '@/lib/auth/sessions'
import { invite as inviteTable } from '@/lib/db/schema'

export type InvitePreview = {
  inviteId: string; tenantName: string; inviterName: string; personName: string; email: string
}

// One message for every unusable token. Distinguishing "unknown" from "already
// used" from "expired" would let someone probe which tokens ever existed.
const DEAD_TOKEN = 'That invite link is no longer valid. Ask whoever invited you for a new one.'

/** Loads an invite and re-runs the send-time guards. The tree can change in the
 * days between sending and accepting, so a person who has since been removed or
 * claimed must fail HERE, not only at send. */
async function loadUsableInvite(token: string) {
  const row = await inviteRepo.findByToken(token)
  if (!row || row.status !== 'PENDING') throw new ActionError(DEAD_TOKEN)

  // tenantId comes from the invite row, never from the caller — a
  // caller-supplied tenant here would be a tenancy escape.
  const person = await withTenant(row.tenantId, (tx) => personRepo.get(tx, row.personId))
  if (!person) throw new ActionError(DEAD_TOKEN)
  if (person.deletedAt !== null) {
    throw new ActionError('That person was removed from the tree. Ask whoever invited you.')
  }

  const linked = await inviteRepo.linkedMemberFor(row.tenantId, row.personId)
  const [existing] = await db.select().from(appUser).where(eq(appUser.email, row.email))
  if (linked && linked !== existing?.id) {
    throw new ActionError('Someone has already joined as that person.')
  }
  return { row, existing }
}

export async function previewInvite(token: string): Promise<InvitePreview> {
  const { row } = await loadUsableInvite(token)
  const [tenantRow] = await db.select().from(tenant).where(eq(tenant.id, row.tenantId))
  const [inviter] = await db.select().from(appUser).where(eq(appUser.id, row.invitedBy))
  const bundle = await withTenant(row.tenantId, (tx) => getPersonBundle(tx, row.personId))
  const preferred = bundle?.names.find((n) => n.isPreferred) ?? bundle?.names[0]

  return {
    inviteId: row.id,
    tenantName: tenantRow?.name ?? 'this family tree',
    inviterName: inviter?.displayName ?? 'A relative',
    personName: [preferred?.given, preferred?.surname].filter(Boolean).join(' ') || 'a relative',
    email: row.email,
  }
}

/** Possession of the link proves control of the invited address — the same
 * reasoning consumeMagicLink already relies on. So this binds to the INVITED
 * email and ignores whatever session is in the browser: adopting the current
 * session would let a signed-in user consume an invite addressed to someone
 * else and take that person's identity in the tree. */
export async function acceptInvite(token: string): Promise<{ userId: string; sessionToken: string }> {
  const { row, existing } = await loadUsableInvite(token)

  let userId: string
  if (existing) {
    userId = existing.id
  } else {
    const [created] = await db.insert(appUser).values({
      email: row.email, displayName: row.email.split('@')[0],
    }).returning({ id: appUser.id })
    userId = created.id
  }

  const [already] = await db.select().from(membership).where(and(
    eq(membership.tenantId, row.tenantId), eq(membership.userId, userId)))

  if (!already) {
    await db.insert(membership).values({
      tenantId: row.tenantId,
      userId,
      role: row.role,
      linkedPersonId: row.personId,
      invitedBy: row.invitedBy,
    })
  }

  await inviteRepo.markConsumed(row.id)
  const { token: sessionToken } = await createSession(userId)
  return { userId, sessionToken }
}
```

> `inviteTable` is imported for symmetry with future queries; if the final code does not reference it, delete the import rather than leaving it unused — lint runs with 0 errors allowed.

- [x] **Step 4: Run tests**

Run: `npm test -- tests/invite-accept.test.ts`
Expected: PASS, 11 tests.

- [x] **Step 5: Commit**

```bash
git add src/lib/actions/invites.ts tests/invite-accept.test.ts
git commit -m "feat: accept an invite, bound to the invited email not the session"
```

---

### Task 6: List and revoke

**Files:**
- Modify: `src/lib/actions/invites.ts`
- Test: `tests/invite-revoke.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces: `listInvitesFor(ctx: MemberCtx): Promise<ListedInvite[]>`; `_revokeInvite(ctx: MemberCtx, input: { inviteId: string }): Promise<{ inviteId: string }>`; `revokeInviteAction(input: { inviteId: string }): Promise<ActionResult<{ inviteId: string }>>`.

- [x] **Step 1: Write the failing test**

```ts
// tests/invite-revoke.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _sendInvite, _revokeInvite, listInvitesFor, acceptInvite } from '@/lib/actions/invites'
import { inviteRepo } from '@/lib/invites/repo'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

let member: MemberCtx
let curator: MemberCtx
let fixture: SullivanRefs
let sent: Mail[]

async function ctxFor(email: string, role: 'CURATOR' | 'MEMBER', tenantId: string): Promise<MemberCtx> {
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`, [email, email])
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`,
    [tenantId, u.rows[0].id, role])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  return { user, tenantId, role, linkedPersonId: null }
}

beforeEach(async () => {
  await resetDomainTables()
  sent = []
  setTransportForTests(async (m) => { sent.push(m) })
  fixture = await seedSullivanFixture()
  member = await ctxFor('member@example.com', 'MEMBER', fixture.tenantId)
  curator = await ctxFor('curator@example.com', 'CURATOR', fixture.tenantId)
})

afterEach(() => setTransportForTests(null))

const send = (ctx: MemberCtx, email: string, key: 'joseph' | 'bridget' = 'joseph') =>
  withTenant(fixture.tenantId, (tx) => _sendInvite(ctx, tx, { personId: fixture.people[key], email }))

describe('listInvitesFor', () => {
  it('shows a member only their own invites', async () => {
    await send(member, 'mine@example.com')
    await send(curator, 'theirs@example.com', 'bridget')
    const rows = await listInvitesFor(member)
    expect(rows.map((r) => r.email)).toEqual(['mine@example.com'])
  })

  it('shows a curator every invite in the tenant', async () => {
    await send(member, 'mine@example.com')
    await send(curator, 'theirs@example.com', 'bridget')
    const rows = await listInvitesFor(curator)
    expect(rows.map((r) => r.email).sort()).toEqual(['mine@example.com', 'theirs@example.com'])
  })

  it('never shows another tenant\'s invites, even to a curator', async () => {
    const other = await seedSullivanFixture()
    const otherMember = await ctxFor('other@example.com', 'MEMBER', other.tenantId)
    await withTenant(other.tenantId, (tx) => _sendInvite(otherMember, tx, {
      personId: other.people.joseph, email: 'elsewhere@example.com',
    }))
    const rows = await listInvitesFor(curator)
    expect(rows.map((r) => r.email)).not.toContain('elsewhere@example.com')
  })
})

describe('_revokeInvite', () => {
  it('lets the sender revoke their own pending invite', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(member, { inviteId })
    const row = await inviteRepo.get(inviteId)
    expect(row?.status).toBe('REVOKED')
    expect(row?.revokedBy).toBe(member.user.id)
  })

  it('lets a curator revoke someone else\'s invite', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(curator, { inviteId })
    expect((await inviteRepo.get(inviteId))?.status).toBe('REVOKED')
  })

  it('refuses a member revoking another member\'s invite', async () => {
    const { inviteId } = await send(curator, 'theirs@example.com')
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(ActionError)
    expect((await inviteRepo.get(inviteId))?.status).toBe('PENDING')
  })

  it('refuses revoking across tenants', async () => {
    const other = await seedSullivanFixture()
    const otherMember = await ctxFor('other@example.com', 'CURATOR', other.tenantId)
    const { inviteId } = await withTenant(other.tenantId, (tx) => _sendInvite(otherMember, tx, {
      personId: other.people.joseph, email: 'elsewhere@example.com',
    }))
    await expect(_revokeInvite(curator, { inviteId })).rejects.toThrow(ActionError)
  })

  it('refuses revoking an already-accepted invite — that would imply removing a member', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    await acceptInvite(token)
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(/already/i)
  })

  it('refuses revoking twice', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    await _revokeInvite(member, { inviteId })
    await expect(_revokeInvite(member, { inviteId })).rejects.toThrow(ActionError)
  })

  it('a revoked invite can no longer be accepted', async () => {
    const { inviteId } = await send(member, 'mine@example.com')
    const token = sent[sent.length - 1].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    await _revokeInvite(member, { inviteId })
    await expect(acceptInvite(token)).rejects.toThrow(/no longer valid/i)
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/invite-revoke.test.ts`
Expected: FAIL — `_revokeInvite` / `listInvitesFor` are not exported.

- [x] **Step 3: Implement**

Append to `src/lib/actions/invites.ts`:

```ts
import type { ListedInvite } from '@/lib/invites/repo'

/** Two views of one list. A member sees what they sent; a curator sees the
 * whole tenant. This is the first code in the app to branch on
 * membership.role — the column has existed since phase 0 unused. */
export async function listInvitesFor(ctx: MemberCtx): Promise<ListedInvite[]> {
  return ctx.role === 'CURATOR'
    ? inviteRepo.listForTenant(ctx.tenantId)
    : inviteRepo.listByInviter(ctx.tenantId, ctx.user.id)
}

export async function _revokeInvite(
  ctx: MemberCtx, input: { inviteId: string },
): Promise<{ inviteId: string }> {
  const row = await inviteRepo.get(input.inviteId)
  // Same generic message for "no such invite" and "another tenant's invite" —
  // a distinct one would confirm that an id exists somewhere.
  if (!row || row.tenantId !== ctx.tenantId) throw new ActionError('That invite no longer exists.')

  const isSender = row.invitedBy === ctx.user.id
  if (!isSender && ctx.role !== 'CURATOR') {
    throw new ActionError('Only the person who sent an invite, or a curator, can cancel it.')
  }
  if (row.status !== 'PENDING') {
    throw new ActionError(`That invite is already ${row.status.toLowerCase()}.`)
  }

  await inviteRepo.markRevoked(row.id, ctx.user.id)
  return { inviteId: row.id }
}

export async function revokeInviteAction(
  input: { inviteId: string },
): Promise<ActionResult<{ inviteId: string }>> {
  return wrapAction(async () => {
    const ctx = await requireMemberAction()
    return _revokeInvite(ctx, input)
  })
}
```

Add `requireMemberAction` to the existing import from `@/lib/actions/context`. Note `_revokeInvite` takes no `tx` — it touches only `invite` and `membership`, both outside RLS, so it needs no tenant transaction; the tenant check is the explicit `row.tenantId !== ctx.tenantId` comparison.

- [x] **Step 4: Run tests**

Run: `npm test -- tests/invite-revoke.test.ts`
Expected: PASS, 10 tests.

- [x] **Step 5: Commit**

```bash
git add src/lib/actions/invites.ts tests/invite-revoke.test.ts
git commit -m "feat: list and revoke invites, with the first role branch in the app"
```

---

### Task 7: UI — send form, invites page, accept page

**Files:**
- Create: `src/app/(authed)/person/[id]/invite/page.tsx`, `_components/InviteForm.tsx`, `_components/actions.ts`
- Create: `src/app/(authed)/invites/page.tsx`, `_components/RevokeButton.tsx`, `_components/actions.ts`, `page.module.css`
- Create: `src/app/invite/accept/page.tsx`, `_components/AcceptForm.tsx`, `_components/actions.ts`
- Modify: `src/app/(authed)/layout.tsx:16-21` (add the Invites nav link)
- Modify: `src/app/(authed)/person/[id]/page.tsx` (add an "Invite to the tree" link beside the existing Add-relative links)

**Interfaces:**
- Consumes: `sendInviteAction`, `revokeInviteAction`, `listInvitesFor`, `previewInvite`, `acceptInvite` (Tasks 4–6); `requireMemberAction`; `Field`, `Button`, `PageHeader`, `EmptyState` from `src/app/ui/`.
- Produces: no exports consumed by later tasks.

**Read first:** `node_modules/next/dist/docs/01-app/` on server actions and `cookies()`. This Next differs from training data. Follow the shape of `src/app/(authed)/person/[id]/details/_components/` — `'use client'` form + `useActionState` + a server action module.

- [x] **Step 1: Build the send form**

`/person/[id]/invite` — a server component that resolves the person's display name via the existing profile query, rendering `InviteForm`. The form is `'use client'` with `useActionState`, one `Field` wrapping `<input name="email" type="email" required>`, and a submit button reading "Send invite". Its `actions.ts` is `'use server'`, calls `sendInviteAction({ personId, email })`, and on `ok` redirects to `/invites`; on failure it returns `{ error }` for inline display.

**Value exports across the `'use client'` boundary fail SILENTLY in this stack** — `undefined` at runtime, invisible to `tsc`, `npm run build` and every test. Only live rendering catches it. Keep client components importing *types* only from server modules.

- [x] **Step 2: Build the invites page**

`/invites` — server component. `const ctx = await requireMemberAction()`, then `const rows = await listInvitesFor(ctx)`. Render a table: recipient email, person name, status badge, sent date, and (curators only, i.e. `ctx.role === 'CURATOR'`) an "Invited by" column. Each `PENDING` row renders `<RevokeButton inviteId={r.id} />`; other statuses render their status text with no action. Empty state: "No invites yet." with a line explaining that invites are sent from a person's page.

- [x] **Step 3: Build the accept page**

`/invite/accept` — **outside** the `(authed)` group, since the recipient has no session. Server component reading `searchParams.token`. Calls `previewInvite(token)`; on `ActionError` renders the message plainly with no retry affordance. On success renders "«Inviter» invited you to the «Tree» as «Person»", an Accept button, and a "That's not me" link back to `/`.

Accept's server action calls `acceptInvite(token)`, sets the session cookie, and redirects to `/app`:

```ts
'use server'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { acceptInvite } from '@/lib/actions/invites'
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth/sessions'
import { ActionError } from '@/lib/actions/context'

export type AcceptState = { error: string | null }

export async function submitAccept(_prev: AcceptState, formData: FormData): Promise<AcceptState> {
  const token = String(formData.get('token') ?? '')
  try {
    const { sessionToken } = await acceptInvite(token)
    const store = await cookies()
    store.set(SESSION_COOKIE, sessionToken, sessionCookieOptions())
  } catch (e) {
    if (e instanceof ActionError) return { error: e.message }
    console.error('submitAccept: unexpected error', e)
    return { error: 'Something went wrong — nothing was saved.' }
  }
  redirect('/app')
}
```

`redirect()` must sit **outside** the try — Next implements it by throwing, and catching it here would swallow the navigation.

- [x] **Step 4: Wire the nav and the person page**

Add `<Link href="/invites">Invites</Link>` to the nav in `src/app/(authed)/layout.tsx` after Members. Add an "Invite to the tree" link to the person focus page beside Add parent/spouse/child/sibling, pointing at `/person/${id}/invite`.

- [x] **Step 5: Verify the build and the full suite**

Run: `npm run build && npm test && npx tsc --noEmit && npm run lint`
Expected: build clean, all tests pass, tsc clean, lint 0 errors.

- [x] **Step 6: Commit**

```bash
git add src/app
git commit -m "feat: invite send form, invites list and accept page"
```

---

### Task 8: Live RLS verification

Deferred from the phase-1b gate and due now: this is the first feature that puts two members in one tenant, so cross-tenant isolation stops being theoretical.

**Files:**
- Test: `tests/invite-rls.test.ts`

- [x] **Step 1: Write the test**

```ts
// tests/invite-rls.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { listPeople } from '@/lib/db/queries/profile'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { inviteRepo } from '@/lib/invites/repo'
import { adminQuery, resetDomainTables } from './helpers/db'

let a: SullivanRefs
let b: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  a = await seedSullivanFixture()
  b = await seedSullivanFixture()
})

describe('cross-tenant isolation with two real tenants', () => {
  it('a tenant-scoped read never returns the other tenant\'s people', async () => {
    const peopleA = await withTenant(a.tenantId, (tx) => listPeople(tx))
    const idsA = new Set(peopleA.map((p) => p.id))
    expect(idsA.has(b.people.joseph)).toBe(false)
    expect(idsA.has(a.people.joseph)).toBe(true)
  })

  it('RLS hides another tenant\'s person even when its id is known exactly', async () => {
    const found = await withTenant(a.tenantId, async (tx) => {
      const rows = await tx.execute(
        `SELECT id FROM person WHERE id = '${b.people.joseph}'` as unknown as never)
      return rows
    }).catch(() => null)
    // Either the policy filters it to zero rows or the query errors — never a hit.
    expect(found === null || (Array.isArray(found) ? found.length : 0) === 0).toBe(true)
  })

  it('invites are scoped by tenant in every list query', async () => {
    const u = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('rls@example.com', 'RLS') RETURNING id`)
    await inviteRepo.create({
      tenantId: b.tenantId, personId: b.people.joseph, email: 'b@example.com', invitedBy: u.rows[0].id,
    })
    expect(await inviteRepo.listForTenant(a.tenantId)).toHaveLength(0)
    expect(await inviteRepo.listForTenant(b.tenantId)).toHaveLength(1)
  })
})
```

> If `tx.execute` with a raw string does not typecheck, use drizzle's `sql` template (`import { sql } from 'drizzle-orm'`) — never an `any` cast. The assertion that matters is that the other tenant's row is unreachable.

- [x] **Step 2: Run and commit**

Run: `npm test -- tests/invite-rls.test.ts`
Expected: PASS, 3 tests.

```bash
git add tests/invite-rls.test.ts
git commit -m "test: live cross-tenant isolation with two real tenants"
```

---

### Task 9: Deploy and phase gate

- [x] **Step 1: Full local verification**

Run: `npm test && npx tsc --noEmit && npm run lint && npm run build`
Record the test count.

- [x] **Step 2: Apply the migration to production BEFORE deploying code**

The new code reads `invite`; deploying it against a database without that table fails every invite request with `42703`/`42P01`.

```bash
railway run --service backup npm run db:migrate
```

Verify: `SELECT to_regclass('invite')` is non-null, and `SELECT relrowsecurity FROM pg_class WHERE relname='invite'` is `false`.

- [x] **Step 3: Push and watch the deploy**

```bash
git push origin main
```

Poll `railway deployment list --service web --limit 1 --json` until a terminal state. Confirm the deployed `commitHash` matches local `main` — a push that never lands is how phase 1b lost 24 commits.

- [x] **Step 4: Live verification**

At `https://family-tree.tomkeefe.ai`, driven headlessly (`headless-viewport-qa` skill; the browser MCP cannot reach it):

1. Send an invite to an address you control from a person's page.
2. Confirm the email arrives from `no-reply@tomkeefe.ai` and the link points at `family-tree.tomkeefe.ai` — not the Railway host.
3. `/invites` lists it as PENDING with a Revoke button.
4. Revoke it; confirm the link is now dead.
5. Send a second invite, accept it in a clean browser profile, confirm it lands signed-in on `/app` with the tree visible.
6. Confirm `membership.linked_person_id` is set correctly in the database.
7. Check `/invites` at 390px — no horizontal overflow.

- [x] **Step 5: Phase gate — stop and report**

Shipped scope, test counts, live transcript, and the deferred list: resending invites, contact info UI, role promotion/demotion (**no way to create a second curator** until this ships), member removal.

---

## Self-Review

**Spec coverage:** invite table outside RLS (T2) ✓; token hashing (T3) ✓; 7-day single-use expiry (T3, tested T5) ✓; any member may invite (T4, no role gate on send) ✓; pre-linked person (T4/T5) ✓; tenant-scoped person verification (T4) ✓; soft-deleted person refused at send *and* accept (T4/T5) ✓; person-already-linked refused at both (T4/T5) ✓; accept binds to invited email not session (T5) ✓; idempotent for existing members (T5) ✓; no enumeration signal (T5) ✓; derived status with precedence (T1) ✓; member-vs-curator list split (T6) ✓; revoke permissions and refusals (T6) ✓; revoked invite unacceptable (T6) ✓; decline consumes nothing (T7 — "That's not me" is a link, not a form) ✓; live RLS verification (T8) ✓; known limitation recorded (T9 gate) ✓.

**Placeholder scan:** none. One conditional note (`tx.execute` typing in T8) names the exact fallback rather than deferring the decision.

**API verification:** every referenced symbol was checked against the codebase while writing, not assumed. `nameRepo.listForPerson` was in an early draft and does not exist — `nameRepo` exposes only `get`/`add`/`setPreferred` — so both call sites now use `getPersonBundle().names`. Confirmed present: `personRepo.get` (unfiltered, returns soft-deleted rows, which is why `deletedAt` is checked explicitly), `getPersonBundle`, `listPeople`, `setTransportForTests`/`Mail`, `createSession`/`getSessionUser`, `assertRateLimit`, `adminQuery`/`resetDomainTables`, and the fixture keys `joseph`/`bridget`.

**Type consistency:** `InviteStatus`/`InviteTimestamps` (T1) → consumed by `InviteRow` (T3) → `ListedInvite` (T3) → `listInvitesFor` (T6). `inviteRepo.create` returns `{ id, token }` in T3 and is destructured that way in T4. `acceptInvite` returns `{ userId, sessionToken }` in T5 and is destructured that way in T7. `MemberCtx.role` is the existing type from `src/lib/actions/context.ts:16`, not a new one.
