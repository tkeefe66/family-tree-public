'use server'

import { revalidatePath } from 'next/cache'
import { undoRevisionAction } from '@/lib/actions/undo'
import { treePath } from '@/lib/paths'

// Shared by the person-details removal banner and /t/<slug>/activity — both
// render a revision row with an Undo button, differing only in which route
// needs to be revalidated afterward (see server-actions.md's "single
// response carries data and UI": without an explicit revalidatePath, the
// mutation would succeed but the page wouldn't show it until a manual
// navigation). `returnPath` is a hidden field set by the caller rather than
// this module guessing a route from the revision's table/record.
//
// That makes this the one revalidatePath in the app whose target this file
// cannot make correct on its own: it revalidates whatever string arrived.
// The contract, therefore, is on the CALLER — the path it puts in that hidden
// field must be built from src/lib/paths.ts, so it carries the /t/<slug>
// prefix. A tenant-less one is not an error here; revalidatePath accepts any
// string, matches no route, and the undo lands in the database while the page
// keeps rendering the pre-undo row. Both callers pass the string through
// UndoButton's `returnPath` prop, and both are held to the route-literal guard
// (tests/route-literals.test.ts) in their own files, which is what stops a
// bare literal being reintroduced there.

export type UndoFormState = { error: string | null }
const OK: UndoFormState = { error: null }

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitUndo(
  slug: string,
  _prevState: UndoFormState,
  formData: FormData,
): Promise<UndoFormState> {
  const revisionId = String(formData.get('revisionId') ?? '')
  // The fallback is tenant-scoped for the same reason the contract above is:
  // a missing hidden field must still revalidate something inside THIS tree.
  // '/app' is the chooser and knows nothing about revisions.
  const returnPath = String(formData.get('returnPath') ?? treePath(slug))

  const result = await undoRevisionAction(slug, { revisionId })
  if (!result.ok) return { error: result.error }
  revalidatePath(returnPath)
  return OK
}
