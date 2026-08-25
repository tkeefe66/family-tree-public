// Which pg_restore failures the restore drill may treat as non-fatal — and
// nothing else. Extracted from scripts/restore-drill.ts so it can be tested:
// the drill script runs main() at import time, so the predicate was previously
// unreachable from a test, and the bug below was found by reading rather than
// by a failing test (and only after it had been copied into another repo).

// Known, non-fatal version skew: pg_dump on PostgreSQL 17+ embeds an
// unconditional `SET transaction_timeout = 0;` preamble in custom-format
// archives. A pre-17 pg_restore/server target does not recognize that GUC and
// reports it as a single ignored error, but the statement only affects the
// restore session's config, never the restored data.
const GUC_MISMATCH_RE = /unrecognized configuration parameter "transaction_timeout"/

// The count MUST be exactly one, which is what the negative lookahead pins.
// Unanchored, `errors ignored on restore: 1` also matches ": 11", ": 137" and
// ": 1000", and a restore that failed 137 ways would then be declared benign:
// pg_restore creates each table before its COPY fails, so the tables that
// failed still EXIST, checkRowCounts therefore sees numbers rather than missing
// tables, and count mismatches are non-fatal by design. The drill would exit 0
// on a catastrophically broken restore — the worst available outcome for a
// system whose only job is to tell you the truth about whether you can recover.
const SINGLE_IGNORED_ERROR_RE = /errors ignored on restore: 1(?!\d)/

/**
 * True only for the transaction_timeout GUC skew reported as exactly one
 * ignored error. Any other stderr — including the same GUC warning alongside a
 * larger error count — must fail the drill.
 */
export function isBenignRestoreError(stderr: string): boolean {
  return GUC_MISMATCH_RE.test(stderr) && SINGLE_IGNORED_ERROR_RE.test(stderr)
}
