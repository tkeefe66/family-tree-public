import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { invitesPath } from '@/lib/paths'

/** Pre-/t/<slug> URL. Migration affordance — see src/lib/bare-routes.ts.
 *  Safe to delete once old links have aged out of histories and inboxes. */
export default async function BareInvitesPage() {
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, invitesPath))
}
