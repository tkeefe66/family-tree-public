// Which tables must remain append-only for app_rw, and what "append-only" means
// as a grant. Extracted from scripts/restore-drill.ts for the same reason
// restore-errors.ts was: the drill script runs main() at import time, so a
// predicate defined inside it cannot be reached by a test.
//
// Each REVOKE here is a one-shot statement in a migration, so every path that
// rebuilds a database from something other than that migration -- pg_restore, a
// bootstrap re-run, a hand-built environment -- silently re-opens it.

export const APPEND_ONLY_TABLES = ['revision', 'contact_access', 'consent'] as const

/** What app_rw must hold on an append-only table, sorted. */
export const EXPECTED_APPEND_ONLY_GRANTS = ['INSERT', 'SELECT'] as const

/**
 * The problem with `privileges`, or null if there is none.
 *
 * Compares the EXACT set rather than merely asserting UPDATE is absent. A
 * missing table, a dropped role, or a query that silently matched nothing all
 * yield an empty list, and an empty list passes any not-contains check
 * vacuously -- the same shape of false pass that 61af11f fixed in the restore
 * itself, where a catastrophically broken restore still exited 0.
 */
export function appendOnlyGrantProblem(
  table: string, privileges: string[],
): string | null {
  const actual = [...new Set(privileges)].sort()
  const expected = [...EXPECTED_APPEND_ONLY_GRANTS]
  if (JSON.stringify(actual) === JSON.stringify(expected)) return null
  if (actual.length === 0) {
    return `app_rw holds NO grants on ${table} -- the table or the role is missing from `
      + `the restore. This is not "no UPDATE, therefore safe": it is the check having `
      + `nothing to check.`
  }
  return `app_rw grants on ${table} are [${actual.join(', ')}], expected `
    + `[${expected.join(', ')}]. A restored database where app_rw can UPDATE ${table} `
    + `has no append-only guarantee left except the trigger -- run the post-restore `
    + `revoke step in docs/runbooks/restore-drill.md.`
}
