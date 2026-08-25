# Phase 1a: Identity & Shell — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Working authentication (magic-link email + Google OAuth as peers, optional password never-the-front-door), server-revocable rolling sessions, the Keefe Family tenant resolved per request, a minimal signed-in shell, and the `web` service deployed on Railway.

**Architecture:** Hand-rolled auth (no Auth.js) so the brief's exact rules are directly testable: hashed single-use 15-minute magic links, hashed session tokens with 30-day rolling expiry and server-side revocation, Google OAuth code flow with PKCE+state and verified-email account linking. Auth tables are infrastructure (no tenant_id, no RLS — like tenant/app_user/membership); domain data continues through withTenant. Email through a swappable transport: console in dev, Resend HTTP API in prod.

**Tech Stack:** Existing phase-0 stack + `jose` (Google id_token verification via JWKS). No other new runtime deps: PKCE/state hand-rolled on `node:crypto`, Resend called via raw `fetch`, passwords via `node:crypto` scrypt.

## Global Constraints

- Magic links: single-use, stored hashed, 15-minute expiry (brief §6.3). Consume must be atomic (`UPDATE ... WHERE consumed_at IS NULL RETURNING`).
- Sessions: httpOnly, secure (prod), SameSite=Lax cookies; 30-day rolling expiry; sign-out revokes server-side (brief §6.3). Tokens stored hashed.
- Rate-limit auth endpoints per IP and per email (brief §6.3). No user enumeration: magic-link request always returns 200.
- Google OAuth and magic link are equal peer options; optional password is set from the account page after first login and is never the front door (brief §3) — login page presents magic link + Google as primary, password behind a secondary toggle.
- Account linking: a magic-link user later signing in with Google on the same verified email is linked (set `google_sub`), never duplicated (brief §4, §12).
- `user.email` unique globally; `google_sub` nullable+unique (already in schema).
- No RLS on auth/infra tables (session, magic_link, rate_limit_hit) — same category as tenant/app_user/membership; repo/module layer scoping only. `membership` deliberately stays non-RLS (cross-tenant "my memberships" query needs it) — documented decision from the phase-0 ledger.
- `db` from client.ts may now ALSO be imported by `src/lib/auth/*`, `src/lib/rate-limit.ts` (infra tables only — never domain tables). Domain data still exclusively via withTenant.
- app_rw has no DELETE anywhere: rate-limit cleanup runs on the owner connection inside scripts/backup-nightly.ts.
- BASE_URL env decides all absolute URLs (Railway domain now, custom domain later). New env vars: BASE_URL, RESEND_API_KEY (optional in dev), EMAIL_FROM (default `Family Tree <onboarding@resend.dev>`), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
- Tenant: "Keefe Family", slug `keefe`, owner tkeefe66@gmail.com (display name "Tom Keefe"), role CURATOR.
- Phase boundaries: NO invites, NO PURLs, NO contact UI, NO tree UI (plans 1c/1b). No placeholder files for them.
- Commit style: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`; print `Skill candidate: <...>` or `Skill candidate: none.` immediately before each commit. CI green after every push.
- UI in this plan is a deliberately minimal, clean shell (login, home, account) — the design pass comes with the tree UI in plan 1b.

---

## File Structure

```
src/lib/auth/tokens.ts        # token gen/hash, scrypt password hash/verify
src/lib/auth/sessions.ts      # create/get(rolling)/revoke, cookie names+options
src/lib/auth/magic.ts         # requestMagicLink, consumeMagicLink
src/lib/auth/google.ts        # authUrl(PKCE+state), exchangeCode, GoogleIdVerifier
src/lib/auth/current.ts       # getSessionUser (from cookies), requireUser, membershipsFor
src/lib/email/mailer.ts       # sendMail via transport: console (dev) | resend (prod); setTransportForTests
src/lib/rate-limit.ts         # pg sliding-window: assertRateLimit(key, limit, windowSec)
src/app/login/page.tsx        # email form, Google button, collapsed password option
src/app/(authed)/app/page.tsx     # tenant name + member list + sign out
src/app/(authed)/account/page.tsx # set password, sign out everywhere
src/app/api/auth/magic/request/route.ts
src/app/api/auth/magic/consume/route.ts
src/app/api/auth/google/route.ts
src/app/api/auth/google/callback/route.ts
src/app/api/auth/signout/route.ts
src/app/api/auth/password/set/route.ts
src/app/api/auth/password/login/route.ts
scripts/seed-keefe.ts
drizzle/0002_*.sql            # session, magic_link, rate_limit_hit
tests/auth-tokens.test.ts  tests/sessions.test.ts  tests/magic-flow.test.ts
tests/google-link.test.ts  tests/rate-limit.test.ts  tests/password.test.ts
```

---

### Task 1: Auth schema (session, magic_link, rate_limit_hit)

**Files:**
- Modify: `src/lib/db/schema.ts` (append; do NOT touch existing tables or DOMAIN_TABLES)
- Create: migration via `npm run db:generate`
- Test: extend `tests/schema.test.ts`

**Interfaces:**
- Produces tables: `session`, `magicLink`, `rateLimitHit` (exact columns below), exported from `@/lib/db/schema`.

- [ ] **Step 1: Append to schema.ts**

```ts
// ---- auth/infrastructure tables (no tenant_id, no RLS — see plan 1a) ----
export const session = pgTable('session', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  ip: text('ip'),
  userAgent: text('user_agent'),
}, (t) => [index('session_user_idx').on(t.userId)])

export const magicLink = pgTable('magic_link', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  purpose: text('purpose').notNull().default('LOGIN'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  requestIp: text('request_ip'),
}, (t) => [index('magic_link_email_idx').on(t.email, t.createdAt)])

export const rateLimitHit = pgTable('rate_limit_hit', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  key: text('key').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('rate_limit_key_at_idx').on(t.key, t.at)])
```

- [ ] **Step 2: Failing test** — extend `tests/schema.test.ts`:

```ts
it('auth tables exist and are NOT under RLS (infrastructure category)', async () => {
  for (const table of ['session', 'magic_link', 'rate_limit_hit']) {
    const cls = await adminQuery(
      `SELECT relrowsecurity FROM pg_class WHERE relname = $1`, [table])
    expect(cls.rowCount, `${table} missing`).toBe(1)
    expect(cls.rows[0].relrowsecurity, `${table} unexpectedly has RLS`).toBe(false)
  }
})

it('session token_hash and magic_link token_hash are unique', async () => {
  for (const [table, col] of [['session', 'token_hash'], ['magic_link', 'token_hash']] as const) {
    const res = await adminQuery(
      `SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = $1 AND indexdef LIKE '%UNIQUE%' AND indexdef LIKE '%' || $2 || '%'`,
      [table, col])
    expect(res.rows[0].n).toBeGreaterThan(0)
  }
})
```

- [ ] **Step 3:** `npm run db:generate` (expect `drizzle/0002_*.sql` creating exactly the three tables), `NODE_ENV=test npm run db:migrate`, run test → PASS. Confirm the RLS drift-guard test still passes (count still equals DOMAIN_TABLES length — these are not domain tables).
- [ ] **Step 4:** Full suite, tsc, lint. **Step 5:** Commit `feat: auth schema (session, magic_link, rate_limit_hit)`, push, CI green.

---

### Task 2: Tokens & passwords module

**Files:**
- Create: `src/lib/auth/tokens.ts`
- Test: `tests/auth-tokens.test.ts`

**Interfaces:**
- `generateToken(): { token: string; hash: string }` — 32 random bytes base64url; hash = sha256 hex of token
- `hashToken(token: string): string` — sha256 hex
- `hashPassword(password: string): string` — scrypt, format `scrypt:1:{saltB64}:{hashB64}` (N=16384, r=8, p=1, keylen 64, random 16-byte salt)
- `verifyPassword(password: string, stored: string): boolean` — timingSafeEqual; false (never throw) on malformed stored value
- `class AuthTokenError extends Error`

- [ ] **Step 1: Failing tests**

```ts
import { describe, it, expect } from 'vitest'
import { generateToken, hashToken, hashPassword, verifyPassword } from '@/lib/auth/tokens'

describe('tokens', () => {
  it('generates url-safe tokens whose hash matches hashToken', () => {
    const { token, hash } = generateToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/)
    expect(hash).toBe(hashToken(token))
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
  it('two tokens differ', () => {
    expect(generateToken().token).not.toBe(generateToken().token)
  })
})

describe('passwords', () => {
  it('round-trips and rejects wrong password', () => {
    const stored = hashPassword('correct horse')
    expect(stored.startsWith('scrypt:1:')).toBe(true)
    expect(verifyPassword('correct horse', stored)).toBe(true)
    expect(verifyPassword('wrong', stored)).toBe(false)
  })
  it('same password hashes differently (salt)', () => {
    expect(hashPassword('x')).not.toBe(hashPassword('x'))
  })
  it('malformed stored value returns false, never throws', () => {
    expect(verifyPassword('x', 'garbage')).toBe(false)
    expect(verifyPassword('x', '')).toBe(false)
  })
})
```

- [ ] **Step 2: Run fail. Step 3: Implement**

```ts
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export class AuthTokenError extends Error {}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 }

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, SCRYPT.keylen, SCRYPT)
  return `scrypt:1:${salt.toString('base64')}:${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, version, saltB64, hashB64] = stored.split(':')
    if (scheme !== 'scrypt' || version !== '1' || !saltB64 || !hashB64) return false
    const expected = Buffer.from(hashB64, 'base64')
    const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT)
    return expected.length > 0 && timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}
```

- [ ] **Step 4:** green + full suite. **Step 5:** Commit `feat: auth token and scrypt password primitives`.

---

### Task 3: Mailer with swappable transport

**Files:**
- Create: `src/lib/email/mailer.ts`
- Test: `tests/mailer.test.ts` (new file, no DB)

**Interfaces:**
- `type Mail = { to: string; subject: string; text: string; html?: string }`
- `sendMail(mail: Mail): Promise<void>` — transport order: test-injected > Resend (if `RESEND_API_KEY`) > console log (dev)
- `setTransportForTests(t: ((mail: Mail) => Promise<void>) | null): void`
- Resend transport: `POST https://api.resend.com/emails` with `{from: EMAIL_FROM, to, subject, text, html}`, `Authorization: Bearer`; non-2xx → throw `MailError` with status + body (actionable).
- `class MailError extends Error`

- [ ] **Step 1: Failing tests**

```ts
import { describe, it, expect, afterEach } from 'vitest'
import { sendMail, setTransportForTests, type Mail } from '@/lib/email/mailer'

afterEach(() => setTransportForTests(null))

describe('mailer', () => {
  it('uses the injected test transport', async () => {
    const sent: Mail[] = []
    setTransportForTests(async (m) => { sent.push(m) })
    await sendMail({ to: 'a@b.c', subject: 's', text: 'hello' })
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('a@b.c')
  })

  it('falls back to console transport without RESEND_API_KEY (no throw)', async () => {
    delete process.env.RESEND_API_KEY
    await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).resolves.toBeUndefined()
  })

  it('resend transport surfaces API errors actionably', async () => {
    process.env.RESEND_API_KEY = 'test-key'
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('{"message":"invalid from"}', { status: 422 })) as typeof fetch
    try {
      await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).rejects.toThrow(/422.*invalid from/s)
    } finally {
      globalThis.fetch = origFetch
      delete process.env.RESEND_API_KEY
    }
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement** (straightforward from the interface; console transport logs `[mail] to=<to> subject=<subject>` plus the text body so dev magic links are clickable from the terminal). **Step 4:** green. **Step 5:** Commit `feat: mailer with resend/console/test transports`.

---

### Task 4: Rate limiter (+ owner-side cleanup in nightly script)

**Files:**
- Create: `src/lib/rate-limit.ts`
- Modify: `scripts/backup-nightly.ts` (add owner-connection cleanup: `DELETE FROM rate_limit_hit WHERE at < now() - interval '2 days'`, logged)
- Test: `tests/rate-limit.test.ts`

**Interfaces:**
- `assertRateLimit(key: string, limit: number, windowSeconds: number): Promise<void>` — records a hit, throws `RateLimitError` (message includes retry guidance) if hits-in-window > limit. Uses `db` (app pool) — insert + count.
- `class RateLimitError extends Error` with `status = 429`.

- [ ] **Step 1: Failing tests**

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { assertRateLimit, RateLimitError } from '@/lib/rate-limit'
import { adminQuery } from './helpers/db'

beforeEach(async () => { await adminQuery('TRUNCATE rate_limit_hit') })

describe('rate limiter', () => {
  it('allows up to the limit then throws 429', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k1', 3, 60)
    await expect(assertRateLimit('k1', 3, 60)).rejects.toThrow(RateLimitError)
  })
  it('keys are independent', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k2', 3, 60)
    await expect(assertRateLimit('k3', 3, 60)).resolves.toBeUndefined()
  })
  it('hits outside the window do not count', async () => {
    for (let i = 0; i < 3; i++) await assertRateLimit('k4', 3, 60)
    await adminQuery(`UPDATE rate_limit_hit SET at = at - interval '2 minutes' WHERE key = 'k4'`)
    await expect(assertRateLimit('k4', 3, 60)).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement**

```ts
import { sql } from 'drizzle-orm'
import { db } from './db/client'
import { rateLimitHit } from './db/schema'

export class RateLimitError extends Error {
  status = 429
  constructor(key: string, windowSeconds: number) {
    super(`rate limit exceeded for ${key}; retry after up to ${windowSeconds}s`)
  }
}

export async function assertRateLimit(key: string, limit: number, windowSeconds: number): Promise<void> {
  await db.insert(rateLimitHit).values({ key })
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM rate_limit_hit
    WHERE key = ${key} AND at > now() - make_interval(secs => ${windowSeconds})`)
  const n = (res.rows[0] as { n: number }).n
  if (n > limit) throw new RateLimitError(key, windowSeconds)
}
```

- [ ] **Step 4:** green + full suite (backup-nightly cleanup is fire-and-forget owner SQL — verify by running the script without R2 creds: cleanup line logs before the R2 error). **Step 5:** Commit `feat: pg sliding-window rate limiter with nightly cleanup`.

---

### Task 5: Sessions (create / rolling get / revoke) + cookie helpers

**Files:**
- Create: `src/lib/auth/sessions.ts`
- Test: `tests/sessions.test.ts`

**Interfaces:**
- `SESSION_COOKIE = 'ft_session'`
- `sessionCookieOptions(): { httpOnly: true; sameSite: 'lax'; secure: boolean; path: '/'; maxAge: number }` — secure when NODE_ENV=production; maxAge 30 days in seconds
- `createSession(userId: string, meta?: { ip?: string; userAgent?: string }): Promise<{ token: string }>` — stores hash, expires now+30d
- `getSessionUser(token: string): Promise<{ user: AppUser; sessionId: string } | null>` — null if missing/expired/revoked. Rolling: if `lastSeenAt` older than 6h, update lastSeenAt=now and expiresAt=now+30d.
- `revokeSession(token: string): Promise<void>`; `revokeAllSessions(userId: string): Promise<void>`
- `type AppUser = typeof appUser.$inferSelect` re-exported

- [ ] **Step 1: Failing tests** (DB-backed; create a user via adminQuery):

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { createSession, getSessionUser, revokeSession, revokeAllSessions } from '@/lib/auth/sessions'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session CASCADE')
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('t@example.com', 'T') RETURNING id`)
  userId = r.rows[0].id
})

describe('sessions', () => {
  it('create → get returns the user; token is not stored in plaintext', async () => {
    const { token } = await createSession(userId)
    const got = await getSessionUser(token)
    expect(got?.user.email).toBe('t@example.com')
    const raw = await adminQuery(`SELECT token_hash FROM session`)
    expect(raw.rows[0].token_hash).not.toBe(token)
  })
  it('expired session returns null', async () => {
    const { token } = await createSession(userId)
    await adminQuery(`UPDATE session SET expires_at = now() - interval '1 minute'`)
    expect(await getSessionUser(token)).toBeNull()
  })
  it('revoked session returns null immediately (server-side sign-out)', async () => {
    const { token } = await createSession(userId)
    await revokeSession(token)
    expect(await getSessionUser(token)).toBeNull()
  })
  it('rolling expiry: stale lastSeen extends expiry', async () => {
    const { token } = await createSession(userId)
    await adminQuery(`UPDATE session SET last_seen_at = now() - interval '7 hours', expires_at = now() + interval '1 day'`)
    await getSessionUser(token)
    const r = await adminQuery(`SELECT expires_at > now() + interval '29 days' AS extended FROM session`)
    expect(r.rows[0].extended).toBe(true)
  })
  it('revokeAllSessions kills every session for the user', async () => {
    const a = await createSession(userId); const b = await createSession(userId)
    await revokeAllSessions(userId)
    expect(await getSessionUser(a.token)).toBeNull()
    expect(await getSessionUser(b.token)).toBeNull()
  })
  it('garbage token returns null', async () => {
    expect(await getSessionUser('not-a-token')).toBeNull()
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement** using `db` + drizzle (`and(eq(session.tokenHash, hashToken(token)), isNull(session.revokedAt), gt(session.expiresAt, new Date()))`, join `appUser`; rolling update when `lastSeenAt < now-6h`). **Step 4:** green + full suite. **Step 5:** Commit `feat: revocable rolling sessions`.

---

### Task 6: Magic-link flow (module + routes + login page)

**Files:**
- Create: `src/lib/auth/magic.ts`, `src/app/api/auth/magic/request/route.ts`, `src/app/api/auth/magic/consume/route.ts`, `src/app/api/auth/signout/route.ts`, `src/app/login/page.tsx` (+ `login.module.css` minimal)
- Test: `tests/magic-flow.test.ts`

**Interfaces:**
- `requestMagicLink(email: string, ip?: string): Promise<void>` — normalizes email (trim/lowercase); rate limits `magic:email:{email}` 5/hour and `magic:ip:{ip}` 20/hour; inserts magic_link (15-min expiry); sends mail with link `${BASE_URL}/api/auth/magic/consume?token={token}`. NEVER discloses whether the email has an account.
- `consumeMagicLink(token: string): Promise<{ userId: string } | null>` — atomic single-use consume; expired/consumed/unknown → null. Finds-or-creates app_user by email (displayName = email local part).
- Routes: `POST /api/auth/magic/request` (json `{email}` → always `{ok:true}` 200 unless rate-limited 429); `GET /api/auth/magic/consume?token=` → on success createSession + Set-Cookie + redirect `/app`; on failure redirect `/login?error=link`. `POST /api/auth/signout` → revoke + clear cookie + redirect `/login`.
- Login page: email input + "Email me a sign-in link" (posts, shows "check your email" state), "Continue with Google" link to `/api/auth/google`, and a `<details>`-collapsed "Sign in with a password instead" form posting to `/api/auth/password/login` (task 8 wires the endpoint; render the form now but point it at that path).

- [ ] **Step 1: Failing tests** (capture the mail via test transport; drive the route handlers directly as functions):

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { requestMagicLink, consumeMagicLink } from '@/lib/auth/magic'
import { adminQuery, resetDomainTables } from './helpers/db'

let inbox: Mail[]
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
  inbox = []
  setTransportForTests(async (m) => { inbox.push(m) })
  process.env.BASE_URL = 'http://localhost:3000'
})
afterEach(() => setTransportForTests(null))

function tokenFromMail(): string {
  const m = inbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)
  return m![1]
}

describe('magic link flow', () => {
  it('request → consume creates a user and returns userId', async () => {
    await requestMagicLink('New.Person@Example.com')
    const res = await consumeMagicLink(tokenFromMail())
    expect(res).not.toBeNull()
    const u = await adminQuery(`SELECT email, display_name FROM app_user`)
    expect(u.rows[0].email).toBe('new.person@example.com')
  })
  it('tokens are stored hashed, never plaintext', async () => {
    await requestMagicLink('a@example.com')
    const raw = await adminQuery(`SELECT token_hash FROM magic_link`)
    expect(raw.rows[0].token_hash).not.toBe(tokenFromMail())
  })
  it('a link is single-use', async () => {
    await requestMagicLink('a@example.com')
    const t = tokenFromMail()
    expect(await consumeMagicLink(t)).not.toBeNull()
    expect(await consumeMagicLink(t)).toBeNull()
  })
  it('expired links fail', async () => {
    await requestMagicLink('a@example.com')
    await adminQuery(`UPDATE magic_link SET expires_at = now() - interval '1 minute'`)
    expect(await consumeMagicLink(tokenFromMail())).toBeNull()
  })
  it('existing user is reused, not duplicated', async () => {
    await requestMagicLink('a@example.com'); await consumeMagicLink(tokenFromMail())
    await requestMagicLink('a@example.com'); await consumeMagicLink(tokenFromMail())
    const n = await adminQuery(`SELECT count(*)::int AS n FROM app_user`)
    expect(n.rows[0].n).toBe(1)
  })
  it('per-email rate limit throws after 5 in an hour', async () => {
    for (let i = 0; i < 5; i++) await requestMagicLink('a@example.com')
    await expect(requestMagicLink('a@example.com')).rejects.toThrow(/rate limit/)
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement** module + routes + page. Route handlers are plain `(req: Request) => Response` functions using `next/headers` cookies for Set-Cookie; keep them thin over the module. **Step 4:** green + full suite; manually verify in `npm run dev`: login page renders, request logs a console mail, clicking the link signs in (session cookie set, redirected — /app 404s until task 8; that's expected mid-plan, note it). **Step 5:** Commit `feat: magic-link auth flow with login page`.

---

### Task 7: Google OAuth (PKCE) + account linking

**Files:**
- Create: `src/lib/auth/google.ts`, `src/app/api/auth/google/route.ts`, `src/app/api/auth/google/callback/route.ts`
- Test: `tests/google-link.test.ts`
- Add dep: `npm i jose`

**Interfaces:**
- `googleAuthUrl(state: string, codeChallenge: string): string` — accounts.google.com/o/oauth2/v2/auth with client_id, redirect_uri `${BASE_URL}/api/auth/google/callback`, response_type=code, scope `openid email profile`, state, code_challenge(+S256)
- `exchangeCode(code: string, codeVerifier: string): Promise<{ idToken: string }>` — POST oauth2.googleapis.com/token; non-2xx → actionable AuthTokenError
- `type GoogleIdentity = { sub: string; email: string; emailVerified: boolean; name?: string }`
- `verifyGoogleIdToken(idToken: string): Promise<GoogleIdentity>` — jose `jwtVerify` against Google JWKS (`createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))`), audience GOOGLE_CLIENT_ID, issuer accounts.google.com/https://accounts.google.com
- `setGoogleVerifierForTests(v: ((t: string) => Promise<GoogleIdentity>) | null)`
- `loginWithGoogleIdentity(id: GoogleIdentity): Promise<{ userId: string }>` — THE linking rule:
  1. user with `google_sub = id.sub` → that user.
  2. else user with `email = id.email` AND `id.emailVerified` → link (set google_sub) → that user. (Unverified email → create new user WITHOUT linking, google_sub set, email stored — collision on unique email with an existing row → reject with clear error.)
  3. else → create user (google_sub, email, displayName from name/email).
- Route `/api/auth/google`: sets `ft_oauth_state` + `ft_oauth_verifier` short-lived (10 min) httpOnly cookies, redirects to googleAuthUrl. Callback: verifies state matches cookie, exchanges, verifies id_token, `loginWithGoogleIdentity`, createSession, clear oauth cookies, redirect `/app`; any failure → `/login?error=google`.

- [ ] **Step 1: Failing tests** (inject fake verifier; no network):

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { loginWithGoogleIdentity } from '@/lib/auth/google'
import { requestMagicLink, consumeMagicLink } from '@/lib/auth/magic'
import { setTransportForTests, type Mail } from '@/lib/email/mailer'
import { adminQuery, resetDomainTables } from './helpers/db'

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE magic_link, session, rate_limit_hit CASCADE')
})

describe('google account linking (brief §4/§12)', () => {
  it('magic-link user + later google sign-in on same verified email → linked, not duplicated', async () => {
    const inbox: Mail[] = []
    setTransportForTests(async (m) => { inbox.push(m) })
    process.env.BASE_URL = 'http://localhost:3000'
    await requestMagicLink('tom@example.com')
    const token = inbox[0].text.match(/token=([A-Za-z0-9_-]+)/)![1]
    const first = await consumeMagicLink(token)
    setTransportForTests(null)

    const g = await loginWithGoogleIdentity({ sub: 'g-123', email: 'tom@example.com', emailVerified: true })
    expect(g.userId).toBe(first!.userId)
    const rows = await adminQuery(`SELECT google_sub FROM app_user WHERE email = 'tom@example.com'`)
    expect(rows.rowCount).toBe(1)
    expect(rows.rows[0].google_sub).toBe('g-123')
  })
  it('repeat google sign-in resolves by sub', async () => {
    const a = await loginWithGoogleIdentity({ sub: 's1', email: 'x@example.com', emailVerified: true })
    const b = await loginWithGoogleIdentity({ sub: 's1', email: 'renamed@example.com', emailVerified: true })
    expect(b.userId).toBe(a.userId)
  })
  it('UNVERIFIED email does NOT link to an existing account', async () => {
    await adminQuery(`INSERT INTO app_user (email, display_name) VALUES ('victim@example.com', 'V')`)
    await expect(
      loginWithGoogleIdentity({ sub: 's2', email: 'victim@example.com', emailVerified: false }),
    ).rejects.toThrow(/verified/i)
  })
  it('fresh google user is created with sub + email', async () => {
    const r = await loginWithGoogleIdentity({ sub: 's3', email: 'new@example.com', emailVerified: true, name: 'New Person' })
    const row = await adminQuery(`SELECT display_name, google_sub FROM app_user WHERE id = $1`, [r.userId])
    expect(row.rows[0]).toEqual({ display_name: 'New Person', google_sub: 's3' })
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement** module + routes (PKCE verifier = 64 random bytes base64url, challenge = sha256 base64url). **Step 4:** green + full suite (live Google walkthrough happens in Task 9 — credentials don't exist yet; routes must fail with an actionable "GOOGLE_CLIENT_ID is not set" error until then). **Step 5:** Commit `feat: google oauth with PKCE and verified-email account linking`.

---

### Task 8: Authed shell — current-user helpers, password endpoints, pages, Keefe seed

**Files:**
- Create: `src/lib/auth/current.ts`, `src/app/(authed)/layout.tsx`, `src/app/(authed)/app/page.tsx`, `src/app/(authed)/account/page.tsx`, `src/app/api/auth/password/set/route.ts`, `src/app/api/auth/password/login/route.ts`, `scripts/seed-keefe.ts`
- Modify: `src/app/page.tsx` (root redirects: signed-in → /app, else → /login)
- Test: `tests/password.test.ts` (+ light handler test for current.ts)

**Interfaces:**
- `getCurrentUser(): Promise<AppUser | null>` — reads SESSION_COOKIE via next/headers, getSessionUser
- `requireUser(): Promise<AppUser>` — redirect('/login') when null (server components)
- `membershipsFor(userId: string): Promise<{ tenantId: string; tenantName: string; slug: string; role: 'CURATOR' | 'MEMBER' }[]>` — joins membership+tenant on the app pool (membership is non-RLS infra by design)
- `setPassword(userId, password)` — min length 10, hashPassword → app_user.password_hash; `passwordLogin(email, password): Promise<{userId} | null>` — rate limit `pw:{email}` 5/15min; verifyPassword; null on any mismatch (no enumeration)
- `(authed)/layout.tsx`: requireUser + header (tenant name, links to /app /account, sign-out form POSTing /api/auth/signout)
- `/app` page: tenant name + member list (display name, role, joined) via membershipsFor + a member-list query; `/account`: set-password form (+ "sign out everywhere" → revokeAllSessions)
- `scripts/seed-keefe.ts` (relative imports, owner pool): upsert tenant name "Keefe Family" slug `keefe`; upsert app_user email from `SEED_OWNER_EMAIL` env default `tkeefe66@gmail.com`, display name "Tom Keefe"; upsert CURATOR membership. Idempotent; prints ids.

- [ ] **Step 1: Failing tests**

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { setPassword, passwordLogin } from '@/lib/auth/current'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit CASCADE')
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('t@example.com', 'T') RETURNING id`)
  userId = r.rows[0].id
})

describe('optional password (never the front door)', () => {
  it('set then login succeeds; wrong password and unknown email return null identically', async () => {
    await setPassword(userId, 'a-long-password')
    expect((await passwordLogin('t@example.com', 'a-long-password'))?.userId).toBe(userId)
    expect(await passwordLogin('t@example.com', 'wrong-password')).toBeNull()
    expect(await passwordLogin('nobody@example.com', 'whatever-pass')).toBeNull()
  })
  it('rejects short passwords', async () => {
    await expect(setPassword(userId, 'short')).rejects.toThrow(/10/)
  })
  it('login with no password set returns null (not an error)', async () => {
    expect(await passwordLogin('t@example.com', 'anything-here')).toBeNull()
  })
})
```

- [ ] **Step 2: fail. Step 3: Implement** all files; run `npx tsx scripts/seed-keefe.ts` against local dev DB and verify idempotency (run twice). **Step 4:** green + full suite + `npm run dev` manual pass: login via console magic link → lands on /app showing "Keefe Family" and Tom Keefe (CURATOR); /account sets a password; password login works from the collapsed form; sign out works. **Step 5:** Commit `feat: authed shell, optional password, Keefe Family seed`.

---

### Task 9: Deploy web service + live credential walkthroughs

Interactive task — needs the user for Google OAuth and Resend.

- [ ] **Step 1:** Create `web` service in the Railway `family-tree` project: source GitHub repo `tkeefe66/family-tree` branch main; build = Next.js default; generate a Railway domain. Set env vars: `DATABASE_URL` (app_rw URL), `MIGRATIONS_DATABASE_URL` is NOT set on web (least privilege), `CONTACT_ENCRYPTION_KEY` (from Railway backup service — same key), `BASE_URL=https://<railway-domain>`, `EMAIL_FROM=Family Tree <onboarding@resend.dev>`. Run migrations against prod (owner URL from your escrow note / Railway) — 0002 must apply. Run `scripts/seed-keefe.ts` against prod.
- [ ] **Step 2 (user walkthrough — Google):** console.cloud.google.com → new project `family-tree` → OAuth consent screen (External, app name Family Tree, your email; publishing status Testing with your email as test user is fine for phase 1) → Credentials → Create OAuth client ID (Web application) → Authorized redirect URI: `https://<railway-domain>/api/auth/google/callback` AND `http://localhost:3000/api/auth/google/callback`. User pastes client ID + secret; set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` on the web service (and in local `.env` for dev).
- [ ] **Step 3 (user walkthrough — Resend):** resend.com → sign up (free) → API Keys → create key → paste; set `RESEND_API_KEY` on web. Until the custom domain is added, Resend only delivers to the account owner's inbox — sufficient for phase 1a (solo use). Record in the plan-1c pre-flight that domain verification is REQUIRED before inviting anyone else.
- [ ] **Step 4:** Deploy; smoke test live: magic-link sign-in end-to-end to tkeefe66@gmail.com, Google sign-in end-to-end (must land on the SAME user — the linking rule, observed live), /app shows Keefe Family, sign out. Session cookie is Secure on the live domain.
- [ ] **Step 5:** Update `.env.example` with the new vars + comments. Commit `chore: web service deploy config and env documentation`, push, CI green. Phase 1a gate: report status; plan 1b (tree UI) is next.

---

## Self-Review (performed)

- **Spec coverage:** §6.3 magic-link rules → Tasks 1/6 (hashed, single-use atomic, 15-min, rate-limited, no enumeration). §6.3 sessions → Task 5 (hashed tokens, rolling 30d, server revoke, cookie flags). §3 auth peers + optional password → Tasks 6/7/8 (login page hierarchy; password behind toggle, set from account page). §4 linking → Task 7 (verified-email rule + §12 test verbatim; unverified cannot capture an existing account). Tenant resolution + seed → Task 8. Deploy + BASE_URL/custom-domain readiness → Task 9. Rate limits per IP AND email → Tasks 4/6. No invite/PURL/contact/tree code — respects sub-plan boundaries.
- **Placeholder scan:** Task 3 Step 3 and Task 5 Step 3 delegate to their Interfaces blocks, which carry exact signatures, formats, and behaviors — no TBDs. Login page references the password endpoint that Task 8 creates; flagged explicitly in Task 6 so the mid-plan 404 is expected, not a bug.
- **Type consistency:** `hashToken`/`generateToken` (T2) used by sessions (T5) + magic (T6); `Mail`/`setTransportForTests` (T3) used in T6/T7 tests; `assertRateLimit` (T4) used in T6/T8; `GoogleIdentity`/`loginWithGoogleIdentity` (T7) standalone; `AppUser` re-export consistent with schema.
