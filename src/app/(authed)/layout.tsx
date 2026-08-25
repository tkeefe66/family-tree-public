import type { ReactNode } from 'react'
import { requireUser } from '@/lib/auth/current'
import styles from './authed.module.css'

// A shell, and deliberately nothing more. This group now wraps BOTH the
// tenant-less chooser at /app and every tenant route under /t/<slug>, so it
// has no slug to resolve and cannot name a tree. The header that does name
// one — with its Tree/Activity/Members/Invites nav — lives in
// t/[slug]/layout.tsx, the outermost layout that actually receives the slug.
//
// requireUser stays here because it is the one thing every authed route
// shares: sign-in is a property of the group, membership is a property of the
// tree.
//
// NO <main> HERE, and that is load-bearing rather than an omission. `.header`
// is full-bleed with a `border-bottom` that must run the whole window, while
// `.main` is `max-width: 42rem; margin: 0 auto` (authed.module.css). The two
// have to be SIBLINGS inside `.shell`, exactly as they were before the
// /t/<slug> move. Wrapping {children} in `.main` here would put the header —
// which arrives from t/[slug]/layout.tsx as part of {children} — INSIDE the
// 42rem column, clamping it and cutting its rule short on every tenant page.
// So each child layout owns its own <main>: t/[slug]/layout.tsx renders one
// after its header, and the two tenant-less pages in this group (app/page.tsx,
// account/page.tsx) render their own.
export default async function AuthedLayout({ children }: { children: ReactNode }) {
  await requireUser()

  return <div className={styles.shell}>{children}</div>
}
