/**
 * The identity an ops script records as the author of everything it writes.
 *
 * ## Why this file exists
 *
 * On 2026-08-18 two scripts wrote twenty `revision` rows with `changed_by
 * NULL`. The Activity page renders them "Unknown", permanently — `revision`
 * is append-only by trigger and by grant, so they can never be annotated.
 * docs/OPS-unattributed-revisions-2026-08-18.md is the only record of who
 * made those edits and why.
 *
 * `Actor` in src/lib/db/repos/actor.ts made omitting the author a compile
 * error. This function is the other half: it decides what a SCRIPT should
 * put there, and it refuses to guess.
 *
 * ## What it records, decided by the owner 2026-08-18
 *
 *   changed_by = the real app_user id of the operator running the script
 *   reason     = 'script:<name>'
 *
 * Both halves are load-bearing and neither works alone:
 *
 * - `changed_by` alone would show the owner apparently hand-editing forty
 *   names inside one millisecond. True author, false story.
 * - `reason` alone leaves `changed_by` NULL, which is the bug.
 * - A synthetic "a script" `app_user` row was considered and rejected: it
 *   puts an account in the table that nobody can sign in as, and it discards
 *   the one fact worth keeping — WHICH human ran it.
 *
 * ## Why there is no default
 *
 * A default is how this happened the first time. `OPS_ACTOR_EMAIL` is
 * required, is looked up against `app_user`, and an address with no account
 * is an error rather than a NULL. The failure is loud and BEFORE any write,
 * which is the only moment it can still be fixed: afterwards the row is
 * append-only and the answer is "Unknown" forever.
 *
 *   OPS_ACTOR_EMAIL=you@example.com railway run --service web \
 *     npx tsx scripts/whatever.ts --apply
 *
 * ## Usage
 *
 *   const actor = await requireScriptActor('merge-keefe-prod')
 *   await nameRepo.setPreferred(tx, id, actor)
 *
 * `actor` is an `Actor`, so it is accepted anywhere `ctx.user.id` is, and
 * every revision it produces carries the reason as well as the author.
 */
import type { Actor } from '../src/lib/db/repos/actor'

/** Resolves the operator, or throws. Never returns a fallback.
 *
 *  The db client is imported dynamically because it builds its pool from
 *  `process.env.DATABASE_URL` at import time, and every ops script here
 *  rewrites that env var (internal host -> TCP proxy) before connecting. A
 *  static import at the top of this file would capture the unreachable
 *  internal host for any script that imports it. */
export async function requireScriptActor(
  scriptName: string,
): Promise<Actor & { id: string; email: string }> {
  const email = process.env.OPS_ACTOR_EMAIL?.trim().toLowerCase()
  if (!email) {
    throw new Error(
      'script-actor: OPS_ACTOR_EMAIL is not set. An ops script must record who ran it — ' +
      'revision.changed_by is append-only, so an unattributed write reads "Unknown" forever. ' +
      'Re-run with OPS_ACTOR_EMAIL=<the operator\'s account email>.',
    )
  }

  const { eq } = await import('drizzle-orm')
  const { db } = await import('../src/lib/db/client')
  const { appUser } = await import('../src/lib/db/schema')

  const [row] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.email, email))
  if (!row) {
    throw new Error(
      `script-actor: no app_user with email ${email} on this database. ` +
      'Check OPS_ACTOR_EMAIL, and check you are connected to the right database — ' +
      'production is `familytree`, not `railway` (which is empty). ' +
      'Writing an id that resolves to no account is the same "Unknown" as writing none.',
    )
  }

  return { id: row.id, email, reason: `script:${scriptName}` }
}
