import type { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { previewInvite, type InvitePreview } from '@/lib/actions/invites'
import { ActionError } from '@/lib/actions/context'
import { clientIpFromHeaders } from '@/lib/auth/client-ip'
import { RateLimitError } from '@/lib/rate-limit'
import { AcceptForm } from './_components/AcceptForm'
import { OpenAcceptForm } from './_components/OpenAcceptForm'
import { getCurrentUser } from '@/lib/auth/current'
import styles from './page.module.css'

// The URL that reaches this page carries the invite token in its query string,
// and that token is a full identity grant — POSTing it mints a session for the
// invited address. Nothing should ever be able to look it up later. The repo
// has no robots.txt, so this page states the rule itself; per the Next 16
// metadata reference (03-api-reference/04-functions/generate-metadata.md,
// "robots"), `{ index: false, follow: false }` emits
// <meta name="robots" content="noindex, nofollow">.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

/**
 * The recipient's landing page. It lives OUTSIDE the (authed) group on
 * purpose: whoever opens this link has no session yet, and requiring one would
 * make the invite unusable by exactly the person it was written for.
 *
 * This GET only PREVIEWS. Consuming the invite happens in submitAccept, which
 * is a Server Action and therefore only reachable by POST. The token sits in
 * the query string where a prefetch, a mail client's link-preview fetch, or a
 * security scanner will all eventually hit it — any of which would silently
 * burn the invite and create a session for nobody if a GET were enough.
 */
export default async function AcceptInvitePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const { token: raw } = await searchParams
  // ?token=a&token=b arrives as an array. Take the first rather than
  // stringifying the array into "a,b", which would fail with the generic dead-
  // link message and look like a broken invite rather than a malformed URL.
  const token = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '')

  // Read before the preview so both branches below can use it. Null is the
  // ordinary case — this page exists for people with no session — and is not
  // an error: it selects which control an open invite shows.
  const viewer = await getCurrentUser()

  let preview: InvitePreview | null = null
  let error: string | null = null
  try {
    // Called even for an empty token, rather than short-circuiting with a
    // message written here: previewInvite owns the single "that link is no
    // longer valid" wording for every unusable token, and a second copy of it
    // in this file is a second thing to drift. Unusable is one situation to
    // the visitor whatever the cause — see DEAD_TOKEN in actions/invites.ts.
    preview = await previewInvite(token, clientIpFromHeaders(await headers()))
  } catch (e) {
    // Rendered, not rethrown: this page is public and unauthenticated, so the
    // limiter refusing is a thing an ordinary visitor can hit — and there is no
    // error.tsx anywhere in src/app, so rethrowing would show a real invitee
    // Next's generic 500 with no way to understand it. Deliberately NOT the
    // DEAD_TOKEN wording: the link is fine, the request was too frequent, and
    // telling someone their invite is invalid when it is not would send them
    // back to the inviter for a replacement they do not need.
    if (e instanceof RateLimitError) {
      error = 'Too many attempts from your connection — please wait a few minutes and reload.'
    } else {
      // Only expected, user-facing failures are rendered. Anything else is a
      // real fault and belongs to the error boundary, not to a reassuring page.
      if (!(e instanceof ActionError)) throw e
      error = e.message
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        {preview === null ? (
          <p className={styles.deadLink}>{error}</p>
        ) : (
          <>
            <h1 className={styles.title}>
              <span className={styles.emphasis}>{preview.inviterName}</span> invited you to{' '}
              <span className={styles.emphasis}>{preview.tenantName}</span> as{' '}
              <span className={styles.emphasis}>{preview.personName}</span>
            </h1>
            {/* An OPEN invite names no recipient, so there is no "Sent to" to
                show and no address to bind to — the visitor signs in and
                brings their own. The session is read HERE, in the server
                component, because the session cookie is httpOnly and the
                client component cannot see it. */}
            {preview.email === null ? (
              <OpenAcceptForm
                token={token}
                personName={preview.personName}
                signedIn={viewer !== null}
                userLabel={viewer?.displayName ?? viewer?.email ?? null}
              />
            ) : (
              <>
                <p className={styles.sentTo}>Sent to {preview.email}</p>
                <AcceptForm token={token} />
              </>
            )}
            <Link href="/" className={styles.notMe}>
              That&rsquo;s not me
            </Link>
          </>
        )}
      </div>
    </main>
  )
}
