import type { FamilyUnion } from '@/lib/db/repos'

// Every string a reader sees for the union type, plus the page heading.
// Shared by the server component (union/[id]/page.tsx), the 'use server'
// action module (_components/actions.ts, which reads UNION_TYPE_OPTIONS to
// validate the posted <select>) and the client form island
// (_components/UnionForm.tsx, which renders the same list) — which is exactly
// why it is a plain module with no 'use server' directive: value exports out
// of a server module cross the 'use client' boundary as `undefined` at
// runtime, with no compile error. Same shape and reasoning as
// (authed)/person/labels.ts and (authed)/invites/status-label.ts.
//
// UNION_TYPE_LABEL is a total `Record` rather than a switch: widening the
// union type enum then fails at `tsc` here instead of rendering `undefined`
// in a dropdown.

export const UNION_TYPE_OPTIONS: readonly FamilyUnion['type'][] = [
  'MARRIAGE', 'PARTNERSHIP', 'UNKNOWN',
] as const

export const UNION_TYPE_LABEL: Record<FamilyUnion['type'], string> = {
  MARRIAGE: 'Married',
  PARTNERSHIP: 'Partners',
  UNKNOWN: 'Not recorded',
}

/** The page heading. Every branch has to stand without a name to put in it: a
 * union scaffolded by adding a child has an empty partner slot, and a
 * soft-deleted partner leaves a live union with no card. */
export function unionTitle(a: string | null, b: string | null): string {
  if (a && b) return `${a} and ${b}`
  if (a || b) return `${a ?? b} and an unrecorded partner`
  return 'This family'
}
