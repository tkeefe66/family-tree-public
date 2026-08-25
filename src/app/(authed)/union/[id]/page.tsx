import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { unionPath } from '@/lib/paths'

/** Pre-/t/<slug> URL. Migration affordance — see src/lib/bare-routes.ts.
 *  Safe to delete once old links have aged out of histories and inboxes.
 *
 *  Same shape as the person/[id] stub: `id` binds into a closure passed as
 *  `build`, and in the many-memberships case reaches the chooser encoded
 *  inside the `next` query param — see that stub's comment and
 *  resolveBareRoute's own for what is and isn't guaranteed about it. The
 *  chooser does read `next`, and it is what makes this safe: it matches the
 *  value EXACTLY against a fixed, hardcoded set of route names, so an
 *  id-bearing one is never recognised and falls through to the tree. That
 *  exact match is the chooser's to keep, not this file's to enforce. */
export default async function BareUnionPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, (slug) => unionPath(slug, id)))
}
