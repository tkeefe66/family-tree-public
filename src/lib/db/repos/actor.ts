/** Who made a change, and — when it was not a click — why.
 *
 *  ## The required half
 *
 *  Every mutating repo method takes an `Actor`, and it is REQUIRED. It used
 *  to be `actor?: string`, which made omitting it legal TypeScript, legal
 *  SQL, and silently anonymous: twenty production `revision` rows carry
 *  `changed_by NULL` because two ops scripts never passed one, and the
 *  Activity page renders them "Unknown" permanently
 *  (docs/OPS-unattributed-revisions-2026-08-18.md).
 *
 *  The enforcement is here in TypeScript and NOT a `NOT NULL` on the column,
 *  permanently. `ALTER TABLE revision ALTER COLUMN changed_by SET NOT NULL`
 *  validates the rows already present; twenty of them are NULL; and
 *  `revision` is append-only by trigger (`revision_no_update`) AND by grant
 *  (`app_rw` holds INSERT, SELECT only), so they cannot be repaired first.
 *  That door is closed. This type is the door that is open.
 *
 *  ## The reason half
 *
 *  A bare `string` is the id of the human who did it, and covers every
 *  request served by the app — `ctx.user.id`, at every call site in
 *  src/lib/actions/.
 *
 *  The object form exists for ops scripts. A script is run BY a person, so
 *  `id` is that person's real `app_user` id — inventing a synthetic "a
 *  script" account would put a row in `app_user` that nobody can sign in as,
 *  and writing nothing at all is the bug this file exists to close. But the
 *  operator did not sit and retype forty names, so the revision also carries
 *  `reason: 'script:<name>'`. Without it the Activity feed shows the owner
 *  apparently hand-editing twenty rows in the same millisecond, which is a
 *  truer author and a falser story.
 *
 *  `revision.reason` already carries exactly this kind of machine-readable
 *  provenance for undo (`undo:<revisionId>`, src/lib/actions/undo.ts).
 *
 *  Scripts should not build the object by hand — see requireScriptActor() in
 *  scripts/script-actor.ts, which refuses to guess an operator. */
export type Actor = string | { id: string; reason: string }

/** The `app_user` id, for a column that stores only an id
 *  (`created_by`, `deleted_by`, `suppressed_by`, `added_by`). */
export function actorId(actor: Actor): string {
  return typeof actor === 'string' ? actor : actor.id
}

/** Spread into a recordRevisions() call: `{ ...attribution(actor) }`.
 *
 *  Returns both halves together so a caller cannot record the author and
 *  forget the provenance — the two are one fact about one write. */
export function attribution(actor: Actor): { changedBy: string; reason?: string } {
  return typeof actor === 'string'
    ? { changedBy: actor }
    : { changedBy: actor.id, reason: actor.reason }
}

/** Every create input names its author, and the type is what enforces it.
 *
 *  `createdBy` is `uuid('created_by')` with no `.notNull()` in schema.ts, so
 *  `$inferInsert` makes it optional AND nullable, and a `Pick<…,
 *  'createdBy'>` inherits "may be omitted". Two of the creates are not merely
 *  cosmetic: nameRepo.add and eventRepo.create pass this straight into
 *  clearPreferredNames / clearPreferredEvents, which write a revision per
 *  demoted sibling — so an omitted author there produced unattributed rows,
 *  not just an anonymous insert. That is half of the twenty.
 *
 *  So every Create type omits 'createdBy' from its Pick and intersects this
 *  instead: required, and an `Actor` rather than `string | null`, because
 *  `Required<Pick<…>>` would still admit an explicit null and because the
 *  demotion revisions deserve the same `reason` as everything else a script
 *  writes. */
export type CreatedBy = { createdBy: Actor }
