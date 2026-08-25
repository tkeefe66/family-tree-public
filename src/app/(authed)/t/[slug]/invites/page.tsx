import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { listInvitesFor } from '@/lib/actions/invites'
import type { MemberCtx } from '@/lib/actions/context'
import type { InviteStatus } from '@/lib/invites/status'
import { PageHeader } from '@/app/ui/PageHeader'
import { treePath } from '@/lib/paths'
import { EmptyState } from '@/app/ui/EmptyState'
import { RevokeButton } from './_components/RevokeButton'
import { NewLinkButton } from './_components/NewLinkButton'
import { INVITE_STATUS_LABEL, INVITE_STATUS_TONE, isRevocable } from './status-label'
import styles from './page.module.css'

/** The projection this page renders — deliberately NOT ListedInvite.
 *
 * ListedInvite is `Invite & {...}`, so it carries tokenHash (the sha256 an
 * accept link is looked up by) and revokedBy. Nothing on this screen needs
 * either, and anything reachable from the rendered tree is serialized into the
 * RSC payload the browser downloads. Narrowing here, once, is what keeps a
 * token hash out of the page — the RevokeButton island below then only ever
 * receives a bare id. */
type InviteRowView = {
  id: string
  /** null for an open invite — a link that names no recipient. The column
   *  says so rather than showing a blank, which would read as missing data. */
  email: string | null
  personName: string | null
  inviterName: string | null
  status: InviteStatus
  createdAt: Date
  /** Whether THIS viewer may cancel or replace THIS invite — the same rule
   *  _revokeInvite and _reissueInvite enforce (sender, or any curator),
   *  evaluated once here rather than re-derived in the markup.
   *
   *  Load-bearing since the list stopped being role-split: every member now
   *  sees every invite, so most rows a member reads are rows they may not
   *  touch. Rendering the buttons off `isRevocable` alone would put a Cancel
   *  on all of them, and the server would refuse — the appears-then-refuses
   *  drift contact-permissions.ts exists to prevent. `invitedBy` stays out of
   *  InviteRowView on purpose: the answer crosses to the browser, not the
   *  user id it was computed from. */
  canManage: boolean
}

// Every member sees every invite in the tenant, so "Invited by" is now a
// column for everyone rather than a curator extra — it used to be hidden from
// members precisely because their list was their own sends and the column
// would repeat one name.
//
// Role still decides one thing here, and it moved: not WHICH ROWS are listed
// but which of them carry Cancel / New link. See InviteRowView.canManage —
// the read widened, the writes did not.
//
// requireUser + activeMembership rather than requireMemberAction(), matching
// members, activity and every other page under t/[slug]. The difference
// matters: requireMemberAction THROWS ActionError for a signed-in user with no
// membership in the named tree, and asking for a tree you are not in is a state
// a real person reaches — a stale bookmark, a mistyped slug, a membership since
// removed. It deserves a 404, not a throw.
//
// This comment used to justify that by claiming "there is no error.tsx anywhere
// in src/app". That was true when it was written and stopped being true on
// 2026-08-14, when src/app/error.tsx landed. Corrected rather than deleted,
// because the conclusion still holds for two better reasons:
//
//  1. A 500 is the wrong ANSWER, not merely an ugly one. "You are not in this
//     tree" is not a server fault, and an error boundary — however pretty —
//     tells the reader something went wrong with the app rather than with the
//     URL they asked for.
//  2. error.tsx would not even catch it here. Its own header records the
//     measured limit (2026-08-14, verified against a production build): a throw
//     during the INITIAL server render still returns Next's built-in 500
//     document, because there is no flushed shell for a Client Component
//     boundary to stream into. A first-load throw on this page is exactly that
//     case.
//
// Wrapping the call in a try was not an option either: requireMemberAction also
// redirects to /login when the cookie is missing, and catching that would
// swallow the navigation.
export default async function InvitesPage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const user = await requireUser()
  const membership = await activeMembership(user.id, slug)

  // notFound(), not an empty state: with the tree named in the URL, "you are
  // not in this one" is indistinguishable to the reader from "this one does
  // not exist", and that is the honest answer to give. The zero-membership
  // case has its own screen at the chooser (/app), which is where a member
  // with no tree is sent — this route was asked about ONE tree by name.
  if (!membership) notFound()

  // The same object _requireMemberForToken builds, from the same call to
  // activeMembership on the same slug — so the page and the action layer cannot
  // disagree about which tree this is. It used to be `memberships[0]` in both
  // places, and "both places pick the oldest" is not the same guarantee as
  // "both were told which one". Typed as MemberCtx so a new required field on
  // it fails compilation here rather than silently drifting.
  const ctx: MemberCtx = {
    user,
    tenantId: membership.tenantId,
    role: membership.role,
    linkedPersonId: membership.linkedPersonId,
  }

  const listed = await listInvitesFor(ctx)
  const isCurator = ctx.role === 'CURATOR'

  const rows: InviteRowView[] = listed.map((r) => ({
    id: r.id,
    email: r.email,
    personName: r.personName,
    inviterName: r.inviterName,
    status: r.status,
    createdAt: r.createdAt,
    canManage: isCurator || r.invitedBy === user.id,
  }))

  return (
    <div>
      <PageHeader title="Invites" back={treePath(slug)} />

      {rows.length === 0 ? (
        <EmptyState
          title="No invites yet"
          body="Invites start from a person — choose the relative you want to invite in the tree, then “Invite them to the tree”."
        />
      ) : (
        <div className={`${styles.wide} ${styles.scroller}`}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Sent to</th>
                <th scope="col">As</th>
                <th scope="col">Status</th>
                <th scope="col">Sent</th>
                <th scope="col">Invited by</th>
                <th scope="col">
                  <span className={styles.srOnly}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  {/* Every value carries its own header as real text. Below
                      900px this table becomes one card per invite and <thead>
                      is hidden, so these are the only thing naming what a
                      value is. Real nodes rather than `content: attr(...)`:
                      changing `display` on table elements drops the table's
                      semantics from the accessibility tree, and generated
                      content is announced inconsistently — a hidden <th>
                      association cannot be relied on to survive either.
                      See .cellLabel in page.module.css. */}
                  <td className={styles.email}>
                    <span className={styles.cellLabel}>Sent to</span>
                    {r.email ?? <span className={styles.muted}>Link — anyone who opens it</span>}
                  </td>
                  <td>
                    <span className={styles.cellLabel}>As</span>
                    {r.personName ?? <span className={styles.muted}>Unnamed</span>}
                  </td>
                  <td>
                    <span className={styles.cellLabel}>Status</span>
                    <span className={`${styles.badge} ${styles[INVITE_STATUS_TONE[r.status]]}`}>
                      {INVITE_STATUS_LABEL[r.status]}
                    </span>
                  </td>
                  <td className={styles.muted}>
                    <span className={styles.cellLabel}>Sent</span>
                    {r.createdAt.toLocaleDateString()}
                  </td>
                  <td className={styles.muted}>
                    <span className={styles.cellLabel}>Invited by</span>
                    {r.inviterName ?? 'Unknown'}
                  </td>
                  <td>
                    {isRevocable(r.status) && r.canManage && (
                      <div className={styles.rowActions}>
                        {/* Same condition as Cancel, and necessarily so: a
                            reissue revokes before it re-sends, so anything
                            not revocable is not replaceable either. */}
                        <NewLinkButton
                          slug={slug}
                          inviteId={r.id}
                          personName={r.personName ?? 'this relative'}
                          tenantName={membership.tenantName}
                          inviterName={user.displayName ?? 'A relative'}
                        />
                        <RevokeButton slug={slug} inviteId={r.id} />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
