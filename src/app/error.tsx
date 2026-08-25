'use client' // Error boundaries must be Client Components

import Link from 'next/link'
import { EmptyState } from '@/app/ui/EmptyState'
import { Button } from '@/app/ui/Button'
import styles from './error.module.css'

/**
 * The app had no error boundary at all until 2026-08-14, so any unexpected throw
 * below the root layout reached the reader as Next's built-in 500 — no header, no
 * way back, nothing to quote to whoever runs the app.
 *
 * This sits at `app/` rather than inside `(authed)` on purpose. Per the Next 16
 * reference (03-file-conventions/error.md): *"It does not wrap the layout.js or
 * template.js above it in the same segment."* An `(authed)/error.tsx` would NOT
 * catch a throw from `(authed)/layout.tsx` itself, because that throw comes from
 * the layout in its own segment. This one does.
 *
 * The motivating case was `(authed)/layout.tsx` calling the now-deleted
 * soleMembership, which threw AmbiguousTenantError for an account holding two
 * memberships. That call is gone — the /t/<slug> move stripped the layout to
 * a shell and put the membership lookup in `(authed)/t/[slug]/layout.tsx`.
 * The placement argument survives the example, and still has a live one: that
 * tenant layout does a database read (activeMembership) on every request, and
 * a dropped connection throws from a layout exactly the way soleMembership
 * used to.
 *
 * `error.message` is deliberately not rendered. The same reference: errors
 * forwarded from Server Components carry a generic message in production
 * specifically so server internals do not reach the browser. The digest is the
 * useful half — it matches a line in the Railway log.
 *
 * `retry`, not `reset`: reset() still exists in Next 16 but the reference says to
 * prefer retry(), which re-fetches and re-renders rather than only clearing the
 * error state. For the case that motivated this file neither would have helped —
 * two memberships is not transient — but for a dropped database connection,
 * which is what can now throw from the tenant layout, it does.
 *
 * MEASURED LIMIT, 2026-08-14, do not overclaim this file. A page that throws
 * during the INITIAL server render still returns Next's built-in 500 document,
 * not this component — verified in a production build against a deliberately
 * throwing route: status 500, an essentially empty body, and none of the strings
 * below present in the response. There is no flushed shell for a Client
 * Component boundary to stream into at that point.
 *
 * So this covers errors on client-side navigation, which is most of them once
 * the app is loaded, and NOT a hard server throw on first load. Closing that
 * second case needs the throw to happen somewhere the shell has already been
 * sent, which is a different change. `docs/QA-2026-08-14-review.md` carries the
 * browser check that would confirm the client-navigation half, since this repo
 * has no component-test harness to assert it.
 */
export default function AppError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  return (
    <main className={styles.main}>
      <EmptyState
        title="Something went wrong"
        body={
          error.digest
            ? `The page could not be loaded. Quote reference ${error.digest} if you report this.`
            : 'The page could not be loaded.'
        }
        action={
          <div className={styles.actions}>
            {/* Tier 2 (inline, 40px) — this sits inside the EmptyState panel's
                own action row, not as a screen's lone primary step. */}
            <Button type="button" variant="primary" size="inline" onClick={retry}>
              Try again
            </Button>
            <Link href="/tree" className={styles.link}>Back to the tree</Link>
          </div>
        }
      />
    </main>
  )
}
