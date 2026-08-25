import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { treePath } from '@/lib/paths'

export default async function Home() {
  const user = await getCurrentUser()
  if (!user) redirect('/login')
  // Signed in lands on the family, not on yourself. resolveBareRoute already
  // covers zero/one/many memberships (chooser, straight to the tree, or
  // chooser+next respectively) — see its header comment — so this stays a
  // two-way branch on sign-in state only, same as before the /t/<slug> move.
  redirect(await resolveBareRoute(user.id, treePath))
}
