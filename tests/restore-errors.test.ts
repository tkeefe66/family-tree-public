import { describe, it, expect } from 'vitest'
import { isBenignRestoreError } from '@/lib/backup/restore-errors'

// The drill's benign-error carve-out is the one place where a failed restore can
// still exit 0, so it gets pinned here. The regression these tests exist for:
// the error-count pattern was unanchored, so ": 11", ": 137" and ": 1000" all
// read as "exactly one ignored error" and a catastrophically broken restore
// reported success. See src/lib/backup/restore-errors.ts for why that is the
// worst available outcome for this script.

const GUC_ERROR = [
  'pg_restore: while PROCESSING TOC:',
  'pg_restore: from TOC entry 3; 0 0 ENCODING ENCODING (no owner)',
  'pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"',
  'Command was: SET transaction_timeout = 0;',
].join('\n')

const withCount = (n: number) => `${GUC_ERROR}\npg_restore: warning: errors ignored on restore: ${n}\n`

describe('isBenignRestoreError', () => {
  it('accepts the transaction_timeout GUC skew reported as one ignored error', () => {
    expect(isBenignRestoreError(withCount(1))).toBe(true)
  })

  it('rejects multi-digit counts that begin with 1 — the actual regression', () => {
    for (const n of [11, 137, 1000, 19, 100]) {
      expect(isBenignRestoreError(withCount(n)), `count ${n} must fail the drill`).toBe(false)
    }
  })

  it('rejects every other count', () => {
    for (const n of [0, 2, 7, 42]) {
      expect(isBenignRestoreError(withCount(n)), `count ${n} must fail the drill`).toBe(false)
    }
  })

  it('rejects one ignored error that is not the GUC skew', () => {
    const other = [
      'pg_restore: error: could not execute query: ERROR:  relation "person" already exists',
      'pg_restore: warning: errors ignored on restore: 1',
    ].join('\n')
    expect(isBenignRestoreError(other)).toBe(false)
  })

  it('rejects the GUC warning with no error count at all', () => {
    expect(isBenignRestoreError(GUC_ERROR)).toBe(false)
  })

  it('rejects empty stderr', () => {
    expect(isBenignRestoreError('')).toBe(false)
  })

  // Mutation check: proves the negative lookahead is what does the work, so this
  // suite cannot silently degrade into a tautology if it is dropped.
  it('sanity check: the pre-fix unanchored pattern would have accepted the bad counts', () => {
    const preFix = (stderr: string) =>
      /unrecognized configuration parameter "transaction_timeout"/.test(stderr)
      && /errors ignored on restore: 1/.test(stderr)

    for (const n of [11, 137, 1000]) {
      expect(preFix(withCount(n)), `pre-fix pattern should have matched ${n}`).toBe(true)
      expect(isBenignRestoreError(withCount(n))).toBe(false)
    }
  })
})
