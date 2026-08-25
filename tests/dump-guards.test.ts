import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { assertUsableDump, scrubConnectionUrls } from '@/lib/backup/dump-guards'

// Two silent failure modes of the nightly backup, pinned here because
// scripts/backup-nightly.ts runs main() at import time and cannot be tested
// directly. See src/lib/backup/dump-guards.ts for why each one matters.

const SECRET = 'hunter2SUPERSECRET'
const URL = `postgresql://app_rw:${SECRET}@ft-db.internal:5432/family_tree`

describe('scrubConnectionUrls', () => {
  it('removes the password along with the whole connection URL', () => {
    const out = scrubConnectionUrls(`Command failed: pg_dump --dbname ${URL} --format custom`)
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain('postgresql://')
    expect(out).toContain('[redacted-connection-url]')
  })

  it('handles the postgres:// scheme as well as postgresql://', () => {
    expect(scrubConnectionUrls(`x postgres://u:${SECRET}@h/db y`)).not.toContain(SECRET)
  })

  it('redacts every occurrence, not just the first', () => {
    const out = scrubConnectionUrls(`${URL} and again ${URL}`)
    expect(out).not.toContain(SECRET)
    expect(out.match(/\[redacted-connection-url\]/g)).toHaveLength(2)
  })

  it('does not swallow surrounding diagnostic text', () => {
    const out = scrubConnectionUrls(`pg_dump: error: connection to ${URL} failed: timeout`)
    expect(out).toContain('pg_dump: error: connection to')
    expect(out).toContain('failed: timeout')
  })

  it('leaves text with no connection URL untouched', () => {
    const plain = 'pg_dump: error: too many clients already'
    expect(scrubConnectionUrls(plain)).toBe(plain)
  })

  // The regression this exists for, demonstrated against Node itself rather than
  // asserted: execFileSync puts the entire argv in the error it throws, so the
  // unscrubbed error — which is what `main().catch(e => console.error(..., e))`
  // prints — carries the password into the service log.
  it('sanity check: the raw Node error really does leak the password', () => {
    let raw = ''
    try {
      execFileSync('false', ['--dbname', URL, '--format', 'custom'])
    } catch (e) {
      raw = String((e as Error).message)
    }
    expect(raw, 'expected execFileSync to embed argv in its error').toContain(SECRET)
    expect(scrubConnectionUrls(raw)).not.toContain(SECRET)
  })
})

function archive(bytes: number, magic = 'PGDMP'): Buffer {
  return Buffer.concat([Buffer.from(magic, 'latin1'), Buffer.alloc(Math.max(0, bytes - magic.length), 0x41)])
}

describe('assertUsableDump', () => {
  it('accepts a plausible custom-format archive', () => {
    expect(() => assertUsableDump(archive(4096))).not.toThrow()
  })

  it('rejects an empty buffer — the zero-exit empty dump', () => {
    expect(() => assertUsableDump(Buffer.alloc(0))).toThrow(/0 bytes/)
  })

  it('rejects a short buffer even when it starts with the magic', () => {
    expect(() => assertUsableDump(archive(64))).toThrow(/below the 1024-byte floor/)
  })

  it('rejects a large buffer that is not a custom-format archive', () => {
    // e.g. a plain-SQL dump, or an error page captured on stdout.
    expect(() => assertUsableDump(archive(4096, '-- Post'))).toThrow(/custom-format/)
  })

  it('names the observed size, so a failure says what it actually got', () => {
    expect(() => assertUsableDump(Buffer.alloc(12))).toThrow(/12 bytes/)
  })
})
