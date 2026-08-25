export type StoryViewer = { userId: string; role: 'CURATOR' | 'MEMBER' }

/** The author may edit their own; a curator may edit any; nobody else may.
 *  An entry with no recorded author is curator-only — there is no author to
 *  match, and treating "unknown" as "yours" would let anyone claim it.
 *
 *  A predicate as well as an assertion, because the page needs to decide
 *  whether to RENDER an edit control using exactly the rule the server
 *  ENFORCES. Two copies of this rule would drift, and the drift would show up
 *  as a control that appears and then refuses.
 *
 *  Lives under db/queries rather than beside the action that throws, because
 *  tests/import-boundary.test.ts forbids src/lib/db/** importing
 *  src/lib/actions/** — the same split the codebase already made for
 *  graph-guard (pure predicate in db/queries, throwing wrapper in actions). */
export function mayEditStory(story: { authorUserId: string | null }, viewer: StoryViewer): boolean {
  if (viewer.role === 'CURATOR') return true
  return story.authorUserId !== null && story.authorUserId === viewer.userId
}
