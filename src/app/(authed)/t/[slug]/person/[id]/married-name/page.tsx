import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getPersonBundle, pickPreferred, displayNameFor } from '@/lib/db/queries/profile'
import { isUuid } from '@/lib/domain/ids'
import { PageHeader } from '@/app/ui/PageHeader'
import { personPath } from '@/lib/paths'
import { MarriedNameForm } from './_components/MarriedNameForm'

// Task 9: the guided maiden-name workflow. This is nothing more than a
// pre-filled shortcut to the same write the Names section's general "Add
// name" form (AddNameForm) already makes — type MARRIED, made preferred —
// so skipping it changes nothing, and the same result stays reachable any
// time from there. `id` is whichever partner's name might have changed;
// the brief is explicit this is offered for EITHER partner, so the caller
// (person/[id]/page.tsx's banner) decides which one by which link it shows,
// not this page.
export default async function MarriedNamePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const user = await requireUser()
  const { slug, id } = await params
  const { spouse } = await searchParams
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  // Same "never trust an id off the query string" rule the focus page's
  // banner follows: shape-check, then resolve through a tenant-scoped read
  // before using anything from it. Unlike `id` (this page IS that person),
  // an unresolved spouse id doesn't fail the page — it just means there is
  // no surname to pre-fill, and the form still works with it typed by hand.
  const spouseId = typeof spouse === 'string' && isUuid(spouse) && spouse !== id ? spouse : null

  const { bundle, spouseBundle } = await withTenant(membership.tenantId, async (tx) => {
    const b = await getPersonBundle(tx, id)
    if (!b) return { bundle: null, spouseBundle: null }
    // Sequential, not Promise.all: both reads share one tx.
    const s = spouseId ? await getPersonBundle(tx, spouseId) : null
    return { bundle: b, spouseBundle: s }
  })
  if (!bundle) notFound()

  const personName = displayNameFor(bundle.names)
  const givenName = pickPreferred(bundle.names)?.given ?? ''
  const spouseSurname = spouseBundle ? (pickPreferred(spouseBundle.names)?.surname ?? '') : ''

  return (
    <div>
      <PageHeader title={`Did ${personName}'s last name change?`} back={personPath(slug, id)} />
      <MarriedNameForm slug={slug} personId={id} given={givenName} surname={spouseSurname} />
    </div>
  )
}
