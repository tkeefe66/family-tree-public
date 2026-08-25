// Deliberately NOT a 'use client' file. `page.tsx` (a Server Component)
// and `RelativeForm.tsx` (a Client Component) both need the same
// `Relation` type and `RELATION_NOUN` label map — the DRY fix that
// prevents the page title and the form's own "Who is this X?" legend from
// drifting apart. That map used to live inside `RelativeForm.tsx`
// (exported alongside the component), which type-checked and built fine
// but broke at runtime: a Server Component importing a real VALUE (not a
// type) from a 'use client' module doesn't get the actual object across
// the RSC boundary the way a plain shared module does — `page.tsx` was
// rendering "Add a undefined for <name>" because `RELATION_NOUN[relation]`
// silently evaluated to `undefined` server-side, even though `unions`,
// `RelativeForm`, and every type-only import from the same file worked
// correctly (type imports are erased at compile time, so they never hit
// this boundary). Caught live in the Task 10 review's fix round, not by
// tsc/build/test — none of those execute the page. This tiny file with no
// 'use client'/'use server' directive is the fix: both sides import the
// exact same runtime object from a module that was never a client
// boundary in the first place.
import { personPath, addRelativePath } from '@/lib/paths'

export type Relation = 'parent' | 'spouse' | 'partner' | 'child' | 'sibling'

export const RELATION_NOUN: Record<Relation, string> = {
  parent: 'parent', spouse: 'spouse', partner: 'partner',
  child: 'child', sibling: 'sibling',
}

/** The kind of union each relation creates.
 *
 * The relation IS the answer, which is why the form no longer asks. "Add
 * spouse" and "Add partner" are two words apart and unambiguous, whereas a
 * "Relationship type" select below the name fields was a question people
 * reasonably skipped — leaving a marriage recorded as UNKNOWN, which the
 * profile then reads as no marriage at all.
 *
 * UNKNOWN is consequently no longer reachable from these forms. Unions already
 * holding it are untouched and the union page can still set it. */
export const RELATION_UNION_TYPE = {
  spouse: 'MARRIAGE',
  partner: 'PARTNERSHIP',
} as const

/** What happens after a successful save.
 *
 * '' finishes: back to the person you started from, where the "was added"
 * banner offers the same follow-ups. Everything else skips that hop.
 *
 * The distinction that matters is the TARGET, and getting it wrong would be a
 * real defect rather than a cosmetic one:
 *
 *   'same'  repeats this form against the SAME person — a second sibling joins
 *           the same family, not a sibling of the sibling.
 *   others  move to the person just CREATED — their spouse, their child.
 *
 * Kept in this directive-free module for the same reason RELATION_NOUN is: the
 * server page and the client form both need it, and a value crossing the
 * 'use client' boundary from a client module arrives undefined. */
export type NextStep = '' | 'same' | 'spouse' | 'partner' | 'child' | 'parent'

export const NEXT_STEPS: readonly NextStep[] = ['', 'same', 'spouse', 'partner', 'child', 'parent']

/** Where a save should land, given what the reader asked for next.
 *
 * `slug` leads the signature rather than being inferred, because every branch
 * below used to hand back a tenant-less `/person/...` literal — this function
 * was a second, private path module that the route-literal guard could not
 * see (it greps for quoted literals, and a caller passing `nextStepPath(...)`
 * shows it none). The three branches now compose paths.ts helpers, which also
 * means the ids are percent-encoded exactly once, by `seg()`, instead of not
 * at all; `?added=` is encoded here since no helper owns that query. */
export function nextStepPath(
  slug: string, next: NextStep, relation: Relation,
  fromPersonId: string, addedPersonId: string,
): string {
  const added = `?added=${encodeURIComponent(addedPersonId)}`
  if (next === 'same') return `${addRelativePath(slug, fromPersonId, relation)}${added}`
  if (next !== '') return `${addRelativePath(slug, addedPersonId, next)}${added}`
  return `${personPath(slug, fromPersonId)}${added}`
}
