import { sql } from 'drizzle-orm'
import { db } from '@/lib/db/client'

/** What a user agreed to, and when.
 *
 *  This is only the RECORD. The takedown, export and erasure workflows it will
 *  underpin are admin-panel-design.md §13.1 and are deliberately not built
 *  here. A consent row with no honoured request behind it is theatre; recording
 *  it now is what makes that later spec implementable against real history
 *  instead of against a start date.
 *
 *  Lives in src/lib rather than src/app so the routes that call it never touch
 *  @/lib/db/client themselves — see tests/import-boundary.test.ts, whose
 *  DB_CLIENT_ALLOWLIST names this file explicitly. */

export const CONSENT_DOCUMENTS = ['tos', 'privacy'] as const
export type ConsentDocument = (typeof CONSENT_DOCUMENTS)[number]

/** Bump a string here and every existing user is re-asked on next sign-in.
 *  Dates rather than integers so a row in the table says WHICH text was agreed
 *  to without a lookup table nobody will maintain. */
export const CURRENT_CONSENT_VERSIONS: Record<ConsentDocument, string> = {
  tos: '2026-08-17',
  privacy: '2026-08-17',
}

/** Records consent for any document this user is not already current on.
 *
 *  Returns the documents actually written, so a caller can log a signup
 *  distinctly from a returning sign-in. Idempotent by read-then-write rather
 *  than by a unique index: the table is append-only and a version bump must be
 *  able to add a SECOND row for the same (user, document), so there is no
 *  unique key to conflict on. A lost race writes one duplicate row into an
 *  append-only log, which is the harmless direction.
 *
 *  Throws on a database error rather than swallowing it. The alternative is a
 *  silent failure in the one table whose whole value is being a record.
 *
 *  Every caller therefore records BEFORE minting the session, so a failed
 *  record can never leave a signed-in user with no consent row. Known residue,
 *  on the invite path only: a throw in submitAccept lands after acceptInvite
 *  has consumed the invite and created both the membership and a session ROW —
 *  but the cookie is set on the next statement, which never runs, so the user
 *  is NOT signed in. That is what makes the failure recoverable rather than
 *  permanent: they sign in with the same invited address, findOrCreateUser
 *  finds the account it already made, and the magic-link route records consent
 *  before minting its session, exactly as it would for any other user.
 *
 *  The sharp edge is on the curator's side, not the user's. The obvious remedy
 *  — re-send the invite — is refused: _sendInvite rejects an address that
 *  already holds a membership in this tenant ("That person is already a member
 *  of this tree."), and acceptInvite has already created that membership. So
 *  the only route back in is the invitee signing in themselves. Accepted for
 *  now; the fix belongs with the takedown/export spec, not here. */
export async function recordConsentIfNeeded(
  userId: string, ip?: string,
): Promise<ConsentDocument[]> {
  // clientIpFromHeaders returns the literal 'noip' when X-Forwarded-For is
  // absent, and that is right for the RATE LIMITER — it needs a key, so a
  // header-less client is not exempt. It is wrong here. This row is evidence,
  // and a placeholder written into an ip column is a fabricated datum in an
  // append-only record nobody can later correct. Null is the honest value:
  // "not recorded", which is what happened. Mapped here, in one place, rather
  // than at each of the three call sites, where the next one added would
  // forget.
  const recordedIp = ip === undefined || ip === 'noip' ? null : ip

  const { rows } = await db.execute(sql`
    SELECT document, version FROM consent WHERE user_id = ${userId}`)
  const onFile = new Set(
    (rows as { document: string; version: string }[]).map((r) => `${r.document}@${r.version}`),
  )

  const written: ConsentDocument[] = []
  for (const document of CONSENT_DOCUMENTS) {
    const version = CURRENT_CONSENT_VERSIONS[document]
    if (onFile.has(`${document}@${version}`)) continue
    await db.execute(sql`
      INSERT INTO consent (user_id, document, version, ip)
      VALUES (${userId}, ${document}, ${version}, ${recordedIp})`)
    written.push(document)
  }
  return written
}
