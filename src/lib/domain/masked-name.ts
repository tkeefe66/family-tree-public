/** What an account's `app_user.display_name` reads as while the person behind
 *  it is under a live takedown.
 *
 *  "The person behind it" is decided by `takedown.subject_user_id` — the
 *  account the cascade recorded for that person, in its own transaction and
 *  before it deleted their membership row. It is NOT decided by
 *  `membership.linked_person_id`, which is what all three sites below first
 *  shipped with: the cascade deletes that row for every non-self target, so
 *  the mask could only ever fire for a self-takedown and never for the
 *  taken-down MEMBER it was written for (owner fix, 2026-08-18).
 *
 *  Owner decision, 2026-08-18 (Task 8c, item 2): the display name on an
 *  ACCOUNT is identifying information about the person behind it, so a live
 *  takedown masks it — the row itself stays (role, joined date, admin
 *  controls), because the account still holds real access a curator must be
 *  able to manage. Deliberately NOT "removed"/"taken down" or any word that
 *  would explain the absence: that would leak the same fact Q3 ("nothing in
 *  the tree, no tombstone") exists to keep hidden, just through a different
 *  column. It matches the house idiom for "no name to show" (displayNameFor's
 *  'Unnamed person', info-rows.ts's 'Unnamed') rather than inventing new
 *  wording.
 *
 *  It lives in this leaf module, rather than in auth/current.ts where the
 *  decision was first implemented, because three surfaces render that same
 *  string and they must not drift apart:
 *    - the member list (auth/current.ts's tenantMembers);
 *    - the invite list's "Invited by" column (invites/repo.ts), read by
 *      EVERY member (D23);
 *    - a memory's byline (db/queries/memories.ts), which shows on OTHER
 *      relatives' pages — storyRepo.listForPerson gates on the story's
 *      SUBJECT, so a story the taken-down person WROTE about someone else is
 *      untouched by it.
 *  auth/current.ts imports next/headers, so the two db-layer readers cannot
 *  import the constant from there without dragging a request-scoped module
 *  into query code and into the tests that import it. */
export const MASKED_DISPLAY_NAME = 'Unnamed member'
