/** Who is asking. `personId` is the viewer's own linked person, or null for a
 *  member whose account is not tied to anyone in the tree. */
export type ContactViewer = {
  userId: string
  role: 'CURATOR' | 'MEMBER'
  personId: string | null
}

type ReadableRow = { visibility: 'MEMBERS' | 'CURATORS' | 'SELF'; personId: string }

/** A predicate as well as a filter, because the page decides whether to RENDER
 *  a reveal control using exactly the rule the server ENFORCES. Two copies of
 *  this rule would drift, and the drift shows up as a control that appears and
 *  then refuses.
 *
 *  A curator does NOT read SELF. Three levels where the top one reads
 *  everything is two levels, and SELF exists so a relative can record a detail
 *  the curators do not get to read.
 *
 *  That guarantee is only as strong as every path that can WIDEN a row, which
 *  is why _updateContact calls this predicate before changing `visibility`:
 *  mayWriteContactsOn is true for any curator on anyone, so a write check
 *  alone let a curator promote a SELF row to MEMBERS and then reveal it —
 *  live in fb739fd, closed before merge (GATE-contacts.md, defect instance 7).
 *  Read-before-widen is the rule; this function is the only statement of it.
 *
 *  The cost is real and deliberate, and survives that fix unchanged: a curator
 *  may still SUPPRESS a row they cannot see. Suppressing is destructive and
 *  gains the curator nothing, so it stays governed by the write check alone;
 *  widening is acquisitive and does not. Do not "tidy up" the asymmetry —
 *  tests/actions-contacts.test.ts pins both halves for this reason.
 *
 *  Lives under db/queries, not beside the action that throws, because
 *  tests/import-boundary.test.ts forbids src/lib/db/** importing
 *  src/lib/actions/** — the same split made for graph-guard and story
 *  permissions. */
export function mayReadContact(row: ReadableRow, viewer: ContactViewer): boolean {
  const isOwner = viewer.personId !== null && viewer.personId === row.personId
  if (isOwner) return true
  if (row.visibility === 'MEMBERS') return true
  if (row.visibility === 'CURATORS') return viewer.role === 'CURATOR'
  return false
}

/** Curators on anyone; a member on their own linked person only. */
export function mayWriteContactsOn(personId: string, viewer: ContactViewer): boolean {
  if (viewer.role === 'CURATOR') return true
  return viewer.personId !== null && viewer.personId === personId
}
