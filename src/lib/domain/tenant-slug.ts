export class SlugError extends Error {}

/** Names a tree may not take.
 *
 *  Two independent reasons, and both matter:
 *
 *  1. Route collision. Even though tenants are not in the URL today, `tenant.slug`
 *     is the obvious segment if they ever are, and a tree called `login` would
 *     shadow a real page.
 *  2. Impersonation. `admin`, `support` and `help` read as the operator speaking.
 *
 *  tests/tenant-slug.test.ts asserts every top-level route name appears here, so
 *  this list cannot fall behind the app the way a hand-maintained list normally
 *  does. */
export const RESERVED_SLUGS: readonly string[] = [
  // route space — kept in sync by the drift guard in tests/tenant-slug.test.ts
  'api', 'login', 'invite', 'account', 'app', 'tree', 'person', 'union',
  'members', 'invites', 'new', 't',
  // `signup` is reserved ahead of its route. Public registration is specced but
  // its front door is deliberately not built in this branch, and reserving a
  // name early is free and one-way: the drift guard in tests/tenant-slug.test.ts
  // requires every route directory to be reserved, never the reverse. Reserving
  // one costs nothing; failing to reserve one collides.
  'signup',
  // `activity` joined the list when the drift guard started walking
  // (authed)/t/[slug]: it used to sit at /app/activity, one level deeper than
  // the guard looked, and the /t/<slug> move brought it up alongside the rest.
  // Its absence for that whole time is the drift this guard exists to catch.
  'activity',
  // `ui` holds shared components rather than a route, but the guard treats every
  // directory under src/app as routable and that is the right bias: reserving a
  // name costs nothing, failing to reserve one collides.
  'ui',
  // operator impersonation
  'admin', 'administrator', 'support', 'help', 'staff', 'root', 'system',
  'security', 'official', 'moderator',
  // infrastructure names people reach for
  'www', 'static', 'assets', 'public', 'health', 'status', 'billing', 'settings',
]

const SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Exported so the derivation in slug-derivation.ts truncates to the same
 *  numbers this file rejects on. Two copies of 40 is how a derivation starts
 *  emitting slugs its own validator refuses. */
export const SLUG_MIN_LENGTH = 3
export const SLUG_MAX_LENGTH = 40

/** Returns the slug unchanged, or throws.
 *
 *  Deliberately does NOT normalise. It is called from an ops script where the
 *  slug becomes a permanent object key — `backups/weekly/<stamp>/<slug>.ged` in
 *  scripts/backup-nightly.ts — so quietly returning something other than what was
 *  typed is how one tree ends up with two names. Reject and let the operator
 *  retype.
 *
 *  That backup key is also why the charset rule is a security control and not
 *  housekeeping: an unvalidated slug is a path into the backup bucket. The SHAPE
 *  regex admits no dot and no slash, so `../`, `a/b` and `..` cannot survive it. */
export function assertValidSlug(slug: string): string {
  if (slug.length < SLUG_MIN_LENGTH || slug.length > SLUG_MAX_LENGTH) {
    throw new SlugError(`Tree slug must be ${SLUG_MIN_LENGTH}–${SLUG_MAX_LENGTH} characters; got ${slug.length}.`)
  }
  if (!SHAPE.test(slug)) {
    throw new SlugError(
      'Tree slug must be lowercase letters, digits and single hyphens between them '
      + `— no spaces, underscores, accents, leading or trailing hyphens. Got "${slug}".`,
    )
  }
  if (RESERVED_SLUGS.includes(slug)) {
    throw new SlugError(`"${slug}" is reserved.`)
  }
  return slug
}
