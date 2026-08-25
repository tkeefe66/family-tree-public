import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { isUuid } from '@/lib/domain/ids'
import { PageHeader } from '@/app/ui/PageHeader'
import { personPath, treePath } from '@/lib/paths'
import { UnionForm } from './_components/UnionForm'
import { unionTitle } from '../labels'
import authedStyles from '../../../../authed.module.css'

export default async function UnionPage({
  params,
}: {
  // Next 16: params is a Promise and must be awaited (see
  // node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md).
  params: Promise<{ slug: string; id: string }>
}) {
  const user = await requireUser()
  const { slug, id } = await params
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  // A malformed id is a 22P02 from Postgres rather than a null, so the shape
  // check is the caller's job — same rule getPersonCard's header states.
  if (!isUuid(id)) notFound()

  // The unionId comes from the URL, so this tenant-scoped read is the
  // boundary — FK checks bypass RLS. A foreign or soft-deleted union returns
  // null here and 404s rather than rendering an editor.
  const bundle = await withTenant(membership.tenantId, (tx) => getUnionEditBundle(tx, id))
  if (!bundle) notFound()

  const { union, partnerA, partnerB, marriage, divorce } = bundle
  const title = unionTitle(partnerA?.displayName ?? null, partnerB?.displayName ?? null)
  const back = partnerA?.id ?? partnerB?.id

  return (
    <div>
      <PageHeader title={title} back={back ? personPath(slug, back) : treePath(slug)} />

      <section className={authedStyles.card} aria-labelledby="union-heading">
        <h2 id="union-heading">Relationship details</h2>
        {/* UnionForm is uncontrolled by design (defaultChecked/useState-on-mount,
            not value) so it behaves as a plain field set inside a Server Action
            <form>. That means a save that changes a server-derived value without
            a redirect — revalidatePath re-renders this page onto the SAME
            UnionForm fiber — leaves stale text on screen: recording a divorce
            forces union.isCurrent to false server-side (_updateUnionDetails),
            but without this key the "This relationship is current" checkbox
            would keep showing checked until a hard reload, contradicting the
            "Recording a divorce also marks this marriage as ended" copy right
            above it. Keying on every value the form seeds from forces a remount
            on any server-side change, the same fix FactEditDisclosure uses for
            EditFactForm.

            The two presence flags are in the key for their own reason: an
            event whose date and place are both blank is still an event, and
            the text alone cannot tell "no marriage recorded" from "a marriage
            recorded with neither field filled in". Without them, a save that
            only created or removed such an event would change hasMarriage /
            hasDivorce without changing the key, and the form would go on
            rendering the previous section visibility. */}
        <UnionForm
          slug={slug}
          key={[
            union.type, union.isCurrent,
            marriage !== null, marriage?.dateText ?? '', marriage?.placeText ?? '',
            divorce !== null, divorce?.dateText ?? '', divorce?.placeText ?? '',
          ].join('|')}
          unionId={union.id}
          // Task 8b (R3): the raw union.partnerAId/partnerBId are NOT what
          // cardFor filters — that only hides partnerA/partnerB above, the
          // display cards. Passing the raw ids here put a taken-down
          // partner's UUID into a hidden <input>, in the page's own HTML, for
          // any member who opened view-source on a stale union URL. The
          // already-filtered card ids are what this form actually needs:
          // submitUnionEdit only reads them back to know which person pages
          // to revalidate (_components/actions.ts), and a null there simply
          // skips revalidating a page that no longer names this person.
          partnerAId={partnerA?.id ?? null}
          partnerBId={partnerB?.id ?? null}
          type={union.type}
          isCurrent={union.isCurrent}
          marriageDate={marriage?.dateText ?? ''}
          marriagePlace={marriage?.placeText ?? ''}
          divorceDate={divorce?.dateText ?? ''}
          divorcePlace={divorce?.placeText ?? ''}
          hasMarriage={marriage !== null}
          hasDivorce={divorce !== null}
        />
      </section>
    </div>
  )
}
