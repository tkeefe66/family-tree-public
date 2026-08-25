import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { personPath } from '@/lib/paths'

/** Pre-/t/<slug> URL. Migration affordance — see src/lib/bare-routes.ts.
 *  Safe to delete once old links have aged out of histories and inboxes.
 *
 *  `id` binds into a closure passed as `build`, per resolveBareRoute's own
 *  doc comment: the caller says where it meant, this module doesn't know
 *  every route shape. In the many-memberships case, `id` DOES reach the
 *  chooser — encoded inside the `next` query param (see resolveBareRoute's
 *  many-memberships branch for exactly what is and isn't guaranteed about
 *  that value). The chooser consumes it, and safely: it matches `next`
 *  EXACTLY against a fixed, hardcoded set of route names, so a crafted id is
 *  never recognised and falls through to the tree. That exact match is the
 *  safety property, and it is the chooser's to keep, not this file's. */
export default async function BarePersonPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, (slug) => personPath(slug, id)))
}
