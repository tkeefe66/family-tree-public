// Two guards on the nightly backup, extracted so they can be tested: like the
// restore drill, scripts/backup-nightly.ts runs main() at import time, so
// anything defined inside it is unreachable from a test.

// Matches a Postgres connection URI up to the next whitespace. Greedy to the end
// of the token on purpose: percent-encoding inside the password must not let a
// fragment escape the redaction.
const CONNECTION_URL_RE = /postgres(?:ql)?:\/\/\S*/g

/**
 * Remove Postgres connection URLs from text bound for a log or an error.
 *
 * The failure this exists for: `execFileSync('pg_dump', ['--dbname', url, ...])`
 * embeds the ENTIRE argv in the message of the error it throws, so the raw error
 * carries `postgresql://user:PASSWORD@host/db`. backup-nightly.ts ends with
 * `main().catch((e) => console.error('backup failed:', e))`, which would print
 * that straight into the service log where it persists. Verified against Node,
 * not assumed: `error.message`, `String(e)` and the `console.error` call all
 * contain the password.
 */
export function scrubConnectionUrls(text: string): string {
  return text.replace(CONNECTION_URL_RE, '[redacted-connection-url]')
}

// Custom-format pg_dump archives begin with this magic. A plain-SQL dump, an
// error page, or an empty buffer will not.
const CUSTOM_FORMAT_MAGIC = 'PGDMP'

// Any real dump of this schema is far larger; the check only needs to be big
// enough to reject "empty" and "a stray line of text".
const MIN_PLAUSIBLE_DUMP_BYTES = 1024

/**
 * Throw unless `dump` looks like a real custom-format archive.
 *
 * The failure this exists for is silent and destructive: pg_dump can exit 0 and
 * still produce nothing useful. Because the object key is date-stamped, that
 * empty result is encrypted and uploaded OVER the day's good backup, and the job
 * reports success. A non-zero exit is already caught by execFileSync; this
 * covers the case where the exit code lies.
 */
export function assertUsableDump(dump: Buffer): void {
  if (dump.length < MIN_PLAUSIBLE_DUMP_BYTES) {
    throw new Error(
      `pg_dump produced ${dump.length} bytes, below the ${MIN_PLAUSIBLE_DUMP_BYTES}-byte floor `
      + '— refusing to overwrite the day\'s backup with it',
    )
  }
  if (dump.subarray(0, CUSTOM_FORMAT_MAGIC.length).toString('latin1') !== CUSTOM_FORMAT_MAGIC) {
    throw new Error(
      `pg_dump output does not begin with "${CUSTOM_FORMAT_MAGIC}", so it is not a custom-format `
      + 'archive — refusing to overwrite the day\'s backup with it',
    )
  }
}
