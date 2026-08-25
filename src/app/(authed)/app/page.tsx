import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { requireUser, membershipsFor } from '@/lib/auth/current'
import { previewInvite, type InvitePreview } from '@/lib/actions/invites'
import { PENDING_INVITE_COOKIE } from '@/lib/invites/pending-cookie'
import { OpenAcceptForm } from '@/app/invite/accept/_components/OpenAcceptForm'
import { clientIpFromHeaders } from '@/lib/auth/client-ip'
import { headers } from 'next/headers'
import { PageHeader } from '@/app/ui/PageHeader'
import { EmptyState } from '@/app/ui/EmptyState'
import { treePath, membersPath, invitesPath } from '@/lib/paths'
import styles from '../authed.module.css'
import pageStyles from './page.module.css'

// This page renders its own <main className={styles.main}>. The (authed)
// layout is a bare shell — it cannot wrap {children} in `.main` without also
// wrapping the tenant header that arrives inside {children} from
// t/[slug]/layout.tsx, which would clamp a full-bleed header to 42rem. Tenant
// pages get their <main> from t/[slug]/layout.tsx; this route is outside that
// layout (a user with several memberships has no single tenant header to
// wrap), so it supplies its own in every branch below.
//
// Where every sign-in path lands, and therefore where "what does the app open
// on?" is decided. It is now a three-way fork on how many trees this account
// belongs to: exactly one skips the question entirely and goes straight
// there; zero is the deliberate cold-start empty state (or the open-invite
// prompt, if one is pending); two or more is the chooser.
//
// `next` names one of the routes resolveBareRoute() sends a multi-membership
// user here with (see src/lib/bare-routes.ts's header comment) — e.g. someone
// with two trees follows an old /members link, can't be routed straight
// there because "which tree?" has no answer yet, and lands here with
// `?next=members` so picking a tree also finishes the trip they started.
//
// That hint is caller-influenced — the /person/[id] and /union/[id] bare
// stubs are built, and the id inside `next` comes straight from the requested
// URL, percent-encoded but neither stripped nor validated by bare-routes.ts.
// This page is that value's only consumer. ROUTE_FOR below is checked by
// EXACT match against a fixed, hardcoded set of keys, never a prefix or a
// decode-and-reassemble: an unrecognised value — including a crafted one
// designed to look like a nested path — falls through to `tree`, the one
// route every membership of either role can always reach. This is also just
// correct on the merits, not merely safe: a person/union id belongs to a
// specific tree, and a value carried over from whichever tree sent someone to
// the bare route has no guaranteed meaning in the tree they're about to pick
// here.
const ROUTE_FOR = { tree: treePath, members: membersPath, invites: invitesPath } as const

export default async function AppHomePage(
  { searchParams }: { searchParams: Promise<{ next?: string }> },
) {
  const { next } = await searchParams
  const user = await requireUser()
  const memberships = await membershipsFor(user.id)

  // Exactly one tree: no choice to make, go straight there. /tree handles the
  // cold-start empty state itself, same as before this page took on the
  // multi-membership cases.
  if (memberships.length === 1) redirect(treePath(memberships[0].slug))

  if (memberships.length === 0) {
    // The return leg of an OPEN invite. They opened a link with no address,
    // were sent to sign in, and have landed back here — which is where both
    // sign-in routes end. The token was carried in a cookie rather than a
    // `next` parameter so neither auth route needed a redirect target; see
    // lib/invites/pending-cookie.ts.
    //
    // Nothing is consumed by rendering this. The prompt POSTs, exactly as the
    // accept page does, so arriving here cannot burn the invite.
    const pendingToken = (await cookies()).get(PENDING_INVITE_COOKIE)?.value ?? ''
    let pending: InvitePreview | null = null
    if (pendingToken !== '') {
      try {
        pending = await previewInvite(pendingToken, clientIpFromHeaders(await headers()))
      } catch {
        // A dead, rate-limited or already-used token just means no prompt. The
        // stale cookie is harmless and expires on its own; swallowing here
        // keeps a bad cookie from turning the home page into an error.
        pending = null
      }
    }

    if (pending !== null && pending.email === null) {
      return (
        <main className={styles.main}>
          <PageHeader title="Finish joining" />
          <div className={pageStyles.panel}>
            <p className={pageStyles.inviteText}>
              <strong>{pending.inviterName}</strong> invited you to{' '}
              <strong>{pending.tenantName}</strong> as <strong>{pending.personName}</strong>.
            </p>
            <OpenAcceptForm
              token={pendingToken}
              personName={pending.personName}
              signedIn
              userLabel={user.displayName ?? user.email}
            />
          </div>
        </main>
      )
    }

    return (
      <main className={styles.main}>
        <PageHeader title="Family Tree" />
        <EmptyState
          title="You're not part of a family tree yet"
          body="Ask whoever set up your family's tree to add you, or check back once an invite arrives."
        />
      </main>
    )
  }

  // Two or more: the chooser. `next` is a route NAME, checked by exact match
  // against ROUTE_FOR's fixed key set above — see that constant's comment for
  // why this must stay an exact match rather than a pattern.
  const target = next === 'members' || next === 'invites' ? next : 'tree'
  const pathFor = ROUTE_FOR[target]

  return (
    <main className={styles.main}>
      <PageHeader title="Choose a family tree" />
      <div className={pageStyles.panel}>
        <ul className={pageStyles.list}>
          {memberships.map((m) => (
            <li key={m.tenantId}>
              <Link href={pathFor(m.slug)} className={pageStyles.listItem}>
                {m.tenantName}
                <svg
                  className={pageStyles.chevron}
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    d="M9 6l6 6-6 6"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </svg>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </main>
  )
}
