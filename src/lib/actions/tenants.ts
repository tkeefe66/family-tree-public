import { pool } from '@/lib/db/client'
import { deriveSlug } from '@/lib/domain/slug-derivation'
import { createTenantWithCurator } from '@/lib/tenants/create'
import { assertRateLimit } from '@/lib/rate-limit'
import {
  ActionError, wrapAction, requireUserAction, _requireUserForToken,
  type ActionResult,
} from '@/lib/actions/context'
import type { AppUser } from '@/lib/auth/sessions'

/** Above any real family, below a script. */
export const MAX_TENANTS_PER_ACCOUNT = 3
/** The account cap alone is defeated by making accounts, and public signup
 *  makes accounts free. */
export const TENANT_CREATE_PER_IP_PER_DAY = 5
/** Enough headroom that a real family never sees it, low enough that a
 *  pathological name cannot spin. Reaching it is a bug report, not a retry. */
export const MAX_SLUG_ATTEMPTS = 25

const MAX_NAME_LENGTH = 100

/** True only for a unique violation on tenant.slug — deliberately NOT any
 *  23505, because a membership insert colliding on its own key means something
 *  entirely different and must not be retried under a new slug. That
 *  narrowness is the load-bearing property here, and it is guarded by a direct
 *  unit test rather than by the integration tests: the membership INSERT in
 *  createTenantWithCurator carries ON CONFLICT DO UPDATE, so a membership
 *  23505 is unreachable today and a widened predicate would stay green.
 *
 *  On the error shape, measured rather than assumed: createTenantWithCurator
 *  takes a raw pg `Queryable` and this action hands it `pool`, so the failing
 *  statement is a plain pool.query() and no DrizzleQueryError can exist on
 *  this path. The error arrives UNWRAPPED — pg's own DatabaseError at depth 0,
 *  with code '23505', constraint 'tenant_slug_unique', and no `cause` at all.
 *  The cause walk below is therefore deliberate defensive headroom for the day
 *  a drizzle-backed Queryable is passed in (drizzle raises DrizzleQueryError
 *  whose own message is only `Failed query: …`, with the real error on
 *  `.cause`), not a description of today's behaviour. Same shape as
 *  isLinkedPersonCollision in src/lib/actions/invites.ts.
 *
 *  Exported under the underscore idiom this repo uses for testable cores. */
export function _isSlugConflict(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown }
    if (candidate.code === '23505' && candidate.constraint === 'tenant_slug_unique') return true
    current = candidate.cause
  }
  return false
}

async function createFor(user: AppUser, rawName: string, ip: string): Promise<{ slug: string }> {
  const name = rawName.trim()
  if (name.length === 0) throw new ActionError('Give your family tree a name.')
  if (name.length > MAX_NAME_LENGTH) {
    throw new ActionError(`A family tree name can be at most ${MAX_NAME_LENGTH} characters.`)
  }

  // THE GATE (spec §2). Holding an account, signing in, and accepting an
  // invite all require nothing; creating a tree requires proof of control of
  // the address. Checked here, before the limiter, so a blocked attempt costs
  // the attacker a slot they never get to use — and so an honest user who has
  // not clicked their link yet is not rate limited for it.
  //
  // user.emailVerifiedAt comes straight off the session's own app_user row
  // (sessions.ts selects the whole row on every request), so there is no
  // staleness window worth re-reading for.
  if (user.emailVerifiedAt === null) {
    throw new ActionError(
      'Confirm your email address before creating a family tree — use the sign-in link we emailed you.',
    )
  }

  // Accepted race: assertRateLimit records the hit before this function's quota
  // check can refuse. A request that ends up refused for being over quota still
  // spends an IP slot, asymmetric with the verified-email gate above, which is
  // checked first specifically so a blocked attempt costs nothing.
  //
  // `ip` is REQUIRED, and the `?? 'noip'` that used to sit here is gone. A
  // caller that forgot the argument silently shared ONE global bucket with
  // every other caller, so the limit that reads as "5 trees per IP per day"
  // was really "5 per day across the whole internet" — and the first attacker
  // to spend it locked out every legitimate signup. Making it required moves
  // that decision to compile time.
  //
  // The literal 'noip' is still a legal VALUE here; what changed is who may
  // choose it. clientIpFromHeaders returns it when X-Forwarded-For is absent,
  // which is right for a limiter — a header-less client must not be exempt —
  // and that one function is now the only thing entitled to decide it. The
  // route boundary supplies it, exactly as previewInvite and submitAccept do.
  await assertRateLimit(
    `tenant:create:ip:${ip}`, TENANT_CREATE_PER_IP_PER_DAY, 86_400)

  // created_by, not membership: accepting three invites does not spend the
  // creation quota, because joining someone else's tree is not creating one.
  //
  // Accepted race: this count-then-insert is a TOCTOU, same shape as the
  // limiter's own documented one. Two concurrent requests can both read
  // owned = 2 and both create, yielding 4 trees for one account.
  const counted = await pool.query(
    'SELECT count(*)::int AS n FROM tenant WHERE created_by = $1', [user.id])
  const owned = (counted.rows[0] as { n: number }).n
  if (owned >= MAX_TENANTS_PER_ACCOUNT) {
    throw new ActionError(
      `You can create up to ${MAX_TENANTS_PER_ACCOUNT} family trees. Ask a curator to invite you to theirs instead.`,
    )
  }

  // Retry on conflict, never pre-check. Two identical names submitted at the
  // same instant both read "free" under a pre-check and one INSERT loses;
  // tenant_slug_unique is the authority, so we let it decide and take the next
  // suffix. deriveSlug is total, so no attempt in this loop can throw for a
  // bad name — only the index can refuse.
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = deriveSlug(name, attempt)
    try {
      // `pool`, the app_rw pg handle, rather than drizzle: createTenantWithCurator
      // takes a Queryable so the ops script and this action run one
      // implementation. tenant and membership are infra tables with no RLS, so
      // there is no withTenant to go through — and there could not be, since
      // the tenant does not exist yet.
      const created = await createTenantWithCurator(
        pool, { name, slug, curatorUserId: user.id }, 'raise')
      return { slug: created.slug }
    } catch (err) {
      if (_isSlugConflict(err)) continue
      throw err
    }
  }
  throw new ActionError(
    'We could not find a free address for that name. Try a slightly different one.',
  )
}

/** Testable core — takes a session token directly, same pattern as
 *  _requireMemberForToken, so tests exercise the whole session→gate→write
 *  pipeline without cookies()/redirect() machinery. */
export async function _createTenantForToken(
  token: string, name: string, ip: string,
): Promise<{ slug: string }> {
  return createFor(await _requireUserForToken(token), name, ip)
}

export async function createTenantAction(
  name: string, ip: string,
): Promise<ActionResult<{ slug: string }>> {
  return wrapAction(async () => createFor(await requireUserAction(), name, ip))
}
