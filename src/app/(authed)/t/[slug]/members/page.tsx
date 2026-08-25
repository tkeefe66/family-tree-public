import { notFound } from 'next/navigation'
import {
  requireUser, activeMembership, tenantMembers, linkedPersonCards,
} from '@/lib/auth/current'
import { PageHeader } from '@/app/ui/PageHeader'
import { treePath } from '@/lib/paths'
import { RemoveMemberButton } from './_components/RemoveMemberButton'
import { ChangeRoleButton } from './_components/ChangeRoleButton'
import { MEMBERSHIP_ROLE_LABEL, MEMBERSHIP_ROLE_BLURB } from './role-label'
import styles from '../../../authed.module.css'

// First letter of the first and last name — same rule as PersonCardTile's own
// initialsFor. Duplicated rather than imported: PersonCardTile's avatar is
// fixed at 60px for the tree chart, this column needs the README's 34px small
// variant, and the two are unrelated enough (different markup, different
// sizing) that sharing the component would mean threading a size prop through
// a component built for one caller.
function initialsFor(displayName: string): string {
  const parts = displayName.trim().split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (first + last).toUpperCase()
}

// Moved from the old /app (Task 8): /app is now the tree entry point, and
// this member list — unchanged data, restyled with the Task 7 primitives —
// lives at its own route so the "Tree | Members | Account" nav has
// somewhere to point.
export default async function MembersPage(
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

  const members = await tenantMembers(membership.tenantId)
  // One query for every linked person's card, not one per row. A masked
  // (taken-down) row's linkedPersonId already came back null from
  // tenantMembers, so this never even asks about that person.
  const linkedCards = await linkedPersonCards(
    membership.tenantId, members.map((m) => m.linkedPersonId),
  )

  // Curators administer the tree; a member reads it. The action re-checks the
  // role server-side, so this only decides what is worth rendering.
  const isCurator = membership.role === 'CURATOR'

  return (
    <div>
      <PageHeader title={`${membership.tenantName} members`} back={treePath(slug)} />
      <table className={styles.memberTable}>
        <thead>
          <tr>
            <th>Name</th>
            <th>Role</th>
            <th>Linked to</th>
            <th>Joined</th>
            {isCurator && <th>{''}</th>}
          </tr>
        </thead>
        <tbody>
          {members.map((m) => {
            const linkedCard = m.linkedPersonId ? linkedCards.get(m.linkedPersonId) : undefined
            return (
              <tr key={m.userId} className={m.userId === user.id ? styles.memberOwnRow : undefined}>
                <td>{m.displayName}</td>
                <td>
                  <span className={styles.roleName}>{MEMBERSHIP_ROLE_LABEL[m.role]}</span>
                  <span className={styles.roleBlurb}>{MEMBERSHIP_ROLE_BLURB[m.role]}</span>
                </td>
                <td className={styles.linkedToCell}>
                  {/* Real text node, not a hidden <th> association — below 42rem
                      <thead> disappears and this is the only thing naming the
                      value, same technique as invites/page.module.css's
                      .cellLabel. */}
                  <span className={styles.cellLabel}>Linked to</span>
                  {linkedCard ? (
                    <span className={styles.linkedPerson}>
                      <span className={styles.linkedAvatar} aria-hidden="true">
                        {initialsFor(linkedCard.displayName)}
                      </span>
                      <span>{linkedCard.displayName}</span>
                    </span>
                  ) : (
                    // No dedicated "link this member to a person" action exists
                    // yet — person/new/gate.ts's own SELF_BODY already tells a
                    // member as much when they try the one route that resembles
                    // it ("There is no way to link an account to a person from
                    // this page... ask a curator"). Plain text rather than a
                    // link to nowhere.
                    <span className={styles.linkPersonHint}>Link a person</span>
                  )}
                </td>
                <td className={styles.memberJoined}>{m.joinedAt.toLocaleDateString()}</td>
                {isCurator && (
                  <td>
                    {/* Not on your own row: removing your own access would need
                        another curator to undo, and there is no undo — a
                        membership is deleted outright, not soft-deleted. */}
                    {m.userId !== user.id && (
                      <div className={styles.rowActions}>
                        <ChangeRoleButton
                          slug={slug}
                          userId={m.userId}
                          displayName={m.displayName}
                          currentRole={m.role}
                        />
                        <RemoveMemberButton slug={slug} userId={m.userId} displayName={m.displayName} />
                      </div>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
