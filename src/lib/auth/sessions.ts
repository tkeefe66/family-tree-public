import { and, count, eq, gt, isNull, ne } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { appUser, membership, session } from '@/lib/db/schema'
import { generateToken, hashToken } from '@/lib/auth/tokens'

export type AppUser = typeof appUser.$inferSelect

export const SESSION_COOKIE = 'ft_session'

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 3600
const ROLLING_THRESHOLD_MS = 6 * 3600 * 1000

export function sessionCookieOptions(): {
  httpOnly: true
  sameSite: 'lax'
  secure: boolean
  path: '/'
  maxAge: number
} {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  }
}

export async function createSession(
  userId: string,
  meta?: { ip?: string; userAgent?: string },
): Promise<{ token: string }> {
  const { token, hash } = generateToken()
  const now = Date.now()
  await db.insert(session).values({
    userId,
    tokenHash: hash,
    expiresAt: new Date(now + SESSION_MAX_AGE_SECONDS * 1000),
    lastSeenAt: new Date(now),
    ip: meta?.ip,
    userAgent: meta?.userAgent,
  })
  return { token }
}

export async function getSessionUser(
  token: string,
): Promise<{ user: AppUser; sessionId: string } | null> {
  const tokenHash = hashToken(token)
  const [row] = await db
    .select({ session, user: appUser })
    .from(session)
    .innerJoin(appUser, eq(session.userId, appUser.id))
    .where(and(
      eq(session.tokenHash, tokenHash),
      isNull(session.revokedAt),
      gt(session.expiresAt, new Date()),
    ))

  if (!row) return null

  const now = new Date()
  if (now.getTime() - row.session.lastSeenAt.getTime() > ROLLING_THRESHOLD_MS) {
    await db.update(session)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000) })
      .where(eq(session.id, row.session.id))
  }

  return { user: row.user, sessionId: row.session.id }
}

export async function revokeSession(token: string): Promise<void> {
  await db.update(session)
    .set({ revokedAt: new Date() })
    .where(eq(session.tokenHash, hashToken(token)))
}

export async function revokeAllSessions(userId: string): Promise<void> {
  await db.update(session)
    .set({ revokedAt: new Date() })
    .where(eq(session.userId, userId))
}

/** How many tenants this account still belongs to, across every tree — not
 *  scoped to any one tenant, because that is the whole point of it: a session
 *  is account-wide (D16), so "should this account be signed out everywhere"
 *  is an account-level question, and it belongs beside the other
 *  account-level session functions rather than in a tenant-scoped repo where
 *  it could not even be asked (a tenant-scoped read only ever sees its own
 *  tenant's rows).
 *
 *  Used by the takedown cascade to decide whether losing access to ONE tree
 *  should end sessions everywhere. Runs on the bare `db` client, same as
 *  every other function in this file — membership has no RLS policy of its
 *  own to require a tenant-scoped `tx` (see members.ts / takedown.ts's own
 *  comments on that point). */
export async function countMembershipsFor(userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(membership).where(eq(membership.userId, userId))
  return row?.n ?? 0
}

/** Every session for this user except the one named — used after a password
 *  change, where revokeAllSessions would sign the user out of the browser they
 *  just changed it in and land a successful action on a login screen.
 *
 *  Scoped by userId as well as session id on purpose: the id alone would be
 *  enough for the `ne` to be correct, but pinning the owner means a wrong id
 *  can only ever under-revoke this user's own sessions, never touch someone
 *  else's. */
export async function revokeOtherSessions(userId: string, keepSessionId: string): Promise<void> {
  await db.update(session)
    .set({ revokedAt: new Date() })
    .where(and(eq(session.userId, userId), ne(session.id, keepSessionId)))
}
