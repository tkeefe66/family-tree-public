import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSessionUser, SESSION_COOKIE, type AppUser } from '@/lib/auth/sessions'
import { activeMembership } from '@/lib/auth/current'
import { withTenant, type TenantTx } from '@/lib/db/tenant'
import { RateLimitError } from '@/lib/rate-limit'

/** Thrown by action-layer code for expected, user-facing failures — wrapAction
 * passes the message through verbatim (unlike unexpected errors, which get a
 * generic message so internals never leak to the client). */
export class ActionError extends Error {}

export type MemberCtx = {
  user: AppUser
  tenantId: string
  role: 'CURATOR' | 'MEMBER'
  linkedPersonId: string | null
}

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string }

// Testable core of requireMemberAction: takes a token directly so tests can
// exercise the session→membership pipeline with a real createSession() token,
// without going through cookies()/redirect() machinery.
//
// `slug` names the tree the action is acting on. It is not inferred: every
// action is invoked from a page that already sits at /t/<slug>/…, so the tree
// is a fact the caller holds rather than a guess this function has to make.
export async function _requireMemberForToken(token: string, slug: string): Promise<MemberCtx> {
  const result = await getSessionUser(token)
  if (!result) throw new ActionError('Please sign in again')

  // activeMembership: the caller names the tree, so there is no "which one?"
  // to guess at and no oldest-membership fallback to be wrong. The old
  // inference (memberships[0], and later the now-deleted soleMembership)
  // pointed every write at whichever tree the user joined first — see
  // Decision 0 in
  // docs/superpowers/specs/2026-08-14-multi-tree-small-version-design.md.
  const primary = await activeMembership(result.user.id, slug)
  if (!primary) throw new ActionError('You are not a member of that family tree')

  return {
    user: result.user,
    tenantId: primary.tenantId,
    role: primary.role,
    linkedPersonId: primary.linkedPersonId,
  }
}

/** Server-action gate: session → membership → ctx. No session cookie at all
 * redirects to /login (there's no user-facing message to show); an invalid/
 * expired session or a session with no memberships throws ActionError for
 * wrapAction to surface. */
export async function requireMemberAction(slug: string): Promise<MemberCtx> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) redirect('/login')
  return _requireMemberForToken(token, slug)
}

/** Testable core of requireUserAction — takes a token directly, same reason
 *  _requireMemberForToken does. */
export async function _requireUserForToken(token: string): Promise<AppUser> {
  const result = await getSessionUser(token)
  if (!result) throw new ActionError('Please sign in again')
  return result.user
}

/** Session, and deliberately no membership.
 *
 *  requireMemberAction(slug) cannot gate tenant CREATION: there is no slug yet
 *  and no membership row to resolve — the action is what creates both. This is
 *  the only sanctioned gate that stops at "is this a real, live session?", and
 *  it is not a weaker version of the member gate: anything that reads or writes
 *  an existing tree still has a tree to name and must keep using
 *  requireMemberAction. */
export async function requireUserAction(): Promise<AppUser> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) redirect('/login')
  return _requireUserForToken(token)
}

// Testable core of runInTenant — same reasoning as _requireMemberForToken.
export async function _runInTenantForToken<T>(
  token: string,
  slug: string,
  fn: (tx: TenantTx, ctx: MemberCtx) => Promise<T>,
): Promise<T> {
  const ctx = await _requireMemberForToken(token, slug)
  return withTenant(ctx.tenantId, (tx) => fn(tx, ctx))
}

/** Composes requireMemberAction + withTenant: resolves ctx, then runs fn
 * inside a tenant-scoped transaction with app.tenant_id set for RLS. */
export async function runInTenant<T>(
  slug: string,
  fn: (tx: TenantTx, ctx: MemberCtx) => Promise<T>,
): Promise<T> {
  const ctx = await requireMemberAction(slug)
  return withTenant(ctx.tenantId, (tx) => fn(tx, ctx))
}

// Next 16 throws to implement redirect() — a digest string prefixed
// NEXT_REDIRECT rather than a distinct error class. wrapAction must let these
// through unchanged; only the digest shape is public API, so we check it
// directly instead of importing next's internal redirect-error module.
function isRedirectError(e: unknown): boolean {
  const digest = (e as { digest?: unknown } | null)?.digest
  return typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT')
}

/** Wraps a server action body, converting thrown errors into an ActionResult
 * instead of letting Next's default error boundary handle them. ActionError
 * messages are user-facing and pass through verbatim; RateLimitError maps to
 * a friendly retry message; anything else is logged and replaced with a
 * generic message so internals never leak to the client. redirect() throws
 * are re-thrown untouched — they're control flow, not failures. */
export async function wrapAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const data = await fn()
    return { ok: true, data }
  } catch (e) {
    if (isRedirectError(e)) throw e
    if (e instanceof ActionError) return { ok: false, error: e.message }
    if (e instanceof RateLimitError) {
      return { ok: false, error: 'Too many attempts — please wait a bit and try again.' }
    }
    console.error('[wrapAction] unexpected error', e)
    return { ok: false, error: 'Something went wrong — nothing was saved.' }
  }
}
