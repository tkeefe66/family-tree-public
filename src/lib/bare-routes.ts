import { membershipsFor } from '@/lib/auth/current'
import { chooserPath } from '@/lib/paths'

/** Where a pre-/t/<slug> URL should send this user.
 *
 *  These stubs are a migration affordance with an expiry, not API. /tree and
 *  friends are in browser histories and in sent email; they keep working until
 *  those have aged out. Delete them — and this module — once they have.
 *
 *  `build` is the paths.ts helper for the destination, so the caller says where
 *  it meant rather than this module knowing every route. Deliberately imports
 *  `membershipsFor` from @/lib/auth/current rather than `@/lib/db/client`
 *  directly — this module lives under src/lib, not src/app, but it is still
 *  held to the same "route the raw db handle only through a sanctioned
 *  gateway" rule tests/import-boundary.test.ts enforces, and membershipsFor
 *  already IS that gateway for the membership/tenant infra tables. */
export async function resolveBareRoute(
  userId: string,
  build: (slug: string) => string,
): Promise<string> {
  const memberships = await membershipsFor(userId)

  // Exactly one tree: no choice to make, go straight there. This is the
  // overwhelmingly common case in production today — one tenant, one member.
  if (memberships.length === 1) return build(memberships[0].slug)

  // No tree at all: nothing to redirect into. The chooser already renders the
  // zero-membership empty state, so this is not a dead end.
  if (memberships.length === 0) return chooserPath()

  // More than one: the user has to pick, and the chooser needs to know where
  // to send them once they do, via a `next` hint that is meant to be a route
  // NAME, never a path.
  //
  // What calling build('x') actually fixes is the SHAPE of that name — it is
  // always `paths.ts`'s own segment layout, e.g. `person/<id>`, never an
  // arbitrary string the caller hands in directly. It does NOT fix the VALUE:
  // for the /person/[id] and /union/[id] stubs, `build` closes over a
  // caller-supplied `id`, and that id lands inside the emitted name (e.g.
  // `person/<id>`) and is only percent-encoded, not stripped or validated.
  // `id = "../../evil"` reaches `next` as `person%2F..%252F..%252Fevil` —
  // encoded, not neutralized.
  //
  // The consumer exists: the chooser at src/app/(authed)/app/page.tsx reads
  // `next`. It is safe there for one reason and one reason only — it compares
  // the value by EXACT match against ROUTE_FOR, a fixed, hardcoded set of
  // route names, and anything unrecognised falls through to `tree`. A crafted
  // id-bearing name is therefore discarded rather than routed. That exact
  // match must STAY exact: the value reaching it is caller-influenced, so a
  // prefix test, a pattern, or a decode-and-reassemble would feed URL-supplied
  // input straight into a redirect target. The constraint lives in the
  // chooser; it is not enforced here and this function cannot enforce it.
  //
  // Splitting on '/' and dropping the first 3 segments assumes every
  // paths.ts helper shapes its output as `/t/<slug>/<name...>` — true for
  // every helper this module is called with today (treePath, membersPath,
  // invitesPath, personPath, unionPath all start with TENANT_ROOT + a slug
  // segment). If that shape ever changes, this needs to change with it.
  const name = build('x').split('/').slice(3).join('/')
  return `${chooserPath()}?next=${encodeURIComponent(name)}`
}
