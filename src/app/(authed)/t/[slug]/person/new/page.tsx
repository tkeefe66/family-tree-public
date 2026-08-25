import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { treePath } from '@/lib/paths'
import { NewPersonForm } from './NewPersonForm'
import { newPersonGate } from './gate'
import styles from '../../../../authed.module.css'

// Decides at page load whether the form can lead anywhere, instead of letting
// someone fill it in and refusing on submit. The rule and its copy live in
// ./gate.ts (pure, tested); this file only does the tenant-scoped read and
// renders the answer.
//
// THE ACTION-LAYER GUARD IS STILL THE BOUNDARY. _createPersonStandalone in
// src/lib/actions/person.ts refuses the same thing on every POST, including a
// direct one that never loaded this page. A page that hides a form is not a
// permission check, and this one is not trying to be — do not remove that
// guard on the strength of this check existing.
export default async function NewPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ self?: string }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const { self } = await searchParams
  const isSelf = self === '1'

  // Same tenant resolution as every other page under t/[slug]: the membership
  // in the tree the URL names, or a 404. Repeated here rather than inherited
  // from the layout because a layout cannot hand its result to a page, and a
  // layout guard does not protect this page's own tenant-scoped read below.
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  const treeHasPeople = await withTenant(membership.tenantId, (tx) => personRepo.hasAnyLive(tx))
  const gate = newPersonGate({ treeHasPeople, isSelf })

  if (gate.kind === 'form') {
    return (
      <div>
        <PageHeader title={gate.headerTitle} back={treePath(slug)} />
        <NewPersonForm slug={slug} isSelf={isSelf} />
      </div>
    )
  }

  return (
    <div>
      <PageHeader title={gate.headerTitle} back={treePath(slug)} />
      <EmptyState
        title={gate.title}
        body={gate.body}
        action={
          <Link
            href={treePath(slug)}
            className={`${styles.linkButton} ${styles.linkButtonPrimary} ${styles.linkButtonInline}`}
          >
            Go to the tree
          </Link>
        }
      />
    </div>
  )
}
