import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { activityPath } from '@/lib/paths'

/** Pre-/t/<slug> URL. Migration affordance — see src/lib/bare-routes.ts.
 *  Safe to delete once old links have aged out of histories and inboxes.
 *
 *  The only stub whose route did not live at the top level: /app/activity was
 *  the old path, so the stub nests under the chooser's own segment. A
 *  multi-membership user reaches the chooser with `next=activity`, which is
 *  not one of ROUTE_FOR's keys and so falls through to the tree — correct on
 *  the merits, since activity is curator-only and the tree is the one route
 *  every membership can reach. */
export default async function BareActivityPage() {
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, activityPath))
}
