/** A stand-in author for tests whose subject is not authorship.
 *
 *  Every mutating repo method now REQUIRES an actor (src/lib/db/repos/actor.ts
 *  explains why), so a test that just needs a person in the tree has to name
 *  someone. This is that someone.
 *
 *  A fixed uuid rather than a real `app_user` row: `created_by`, `deleted_by`
 *  and `revision.changed_by` carry no foreign key, and inserting an account
 *  would perturb every test that counts users or members. It resolves to no
 *  display name on purpose — a test that cares what the Activity feed SHOWS
 *  must create a real app_user and pass its id, the way tests/undo.test.ts
 *  and tests/actions-person.test.ts already do.
 *
 *  So: seeing TEST_ACTOR at a call site means "this test does not care who".
 *  Seeing a real user id means it does. Do not collapse the two. */
export const TEST_ACTOR = 'aaaa0000-0000-4000-8000-000000000001'
