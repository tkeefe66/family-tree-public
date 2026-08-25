import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { decryptContactValue } from '@/lib/crypto/contact-crypto'
import { adminQuery, resetDomainTables } from './helpers/db'

function pgDumpAvailable(): boolean {
  try { execFileSync('pg_dump', ['--version']); return true } catch { return false }
}

// The ADDRESS seeded on Emma by the Sullivan fixture, repeated here rather
// than imported so the assertion is a literal a reader can check against the
// fixture by eye. Pure ASCII on purpose: `dump` is decoded as latin1 (below),
// so a needle containing non-ASCII would be compared against the latin1
// reading of the dump's UTF-8 bytes and could never match — the assertion
// would pass whether or not the address leaked. Keep both sides ASCII, or
// switch to Buffer.from(SULLIVAN_ADDRESS, 'utf8').toString('latin1'). The
// fixture carries the same warning at the seed site.
const SULLIVAN_ADDRESS = '47 Harbour Road, Skibbereen, Co. Cork, P81 XY42'

describe.skipIf(!pgDumpAvailable())('database dump redaction', () => {
  let dump: string

  beforeAll(async () => {
    await resetDomainTables()
    await seedSullivanFixture()
    dump = execFileSync('pg_dump', [
      '--dbname', process.env.MIGRATIONS_DATABASE_URL!, '--format', 'plain',
    ], { maxBuffer: 256 * 1024 * 1024 }).toString('latin1')
  })

  it('contains no plaintext phone or email', () => {
    expect(dump).not.toContain('2125550142')
    expect(dump).not.toContain('emma@example.com')
  })

  it('contains no hex-encoded plaintext phone or email (pg_dump plain format hex-encodes bytea)', () => {
    // pg_dump --format plain emits bytea columns as hex (bytea_output = hex), so
    // a plaintext value hiding in value_encrypted would surface as its hex
    // encoding, not as the literal substring checked above. Assert against both
    // forms, case-insensitively, since hex digits a-f can appear either case.
    const dumpLower = dump.toLowerCase()
    const phoneHex = Buffer.from('+12125550142', 'utf8').toString('hex')
    const emailHex = Buffer.from('emma@example.com', 'utf8').toString('hex')
    expect(dumpLower).not.toContain(phoneHex)
    expect(dumpLower).not.toContain(emailHex)
  })

  it('contains no plaintext social handle', () => {
    expect(dump).not.toContain('sullivan.emma')
  })

  it('contains no hex-encoded plaintext social handle (pg_dump plain format hex-encodes bytea)', () => {
    // Same reasoning as the phone/email hex test above: pg_dump --format plain
    // hex-encodes bytea columns, so a plaintext handle hiding in value_encrypted
    // would surface as its hex encoding, not the literal substring checked above.
    const dumpLower = dump.toLowerCase()
    const handleHex = Buffer.from('sullivan.emma', 'utf8').toString('hex')
    expect(dumpLower).not.toContain(handleHex)
  })

  // Catches an ADDRESS written to any TEXT column of the dump in the clear —
  // a value_hash accidentally set to the plaintext, a debug/notes column
  // carrying it, an unencrypted column added later. Would NOT catch a
  // plaintext address sitting in the bytea value_encrypted, because pg_dump
  // hex-encodes bytea; that is the next test's job, and the two are separate
  // so a failure names which encoding leaked.
  // Positive control on the needle, before any not.toContain uses it: the
  // fixture must actually have stored THIS string, encrypted, in the database
  // the dump was taken from. Without this, a fixture edit or a typo in
  // SULLIVAN_ADDRESS silently turns both assertions below into checks that an
  // address nobody stored is absent — the vacuous pass this whole test exists
  // to rule out, and the defect family GATE-contacts.md has now catalogued six
  // instances of.
  // The latin1 trap, enforced instead of merely documented. `dump` is decoded
  // as latin1, so a needle containing 'é' or 'Á' would be compared against the
  // latin1 reading of its UTF-8 bytes and could never match — every
  // not.toContain below would pass whether or not the address leaked. A
  // comment at both sites asks a future editor not to do that; this makes the
  // request enforceable. Catches exactly one wrong implementation, and it is
  // the likely one: someone making the fixture more realistically Irish
  // ('Béal Átha', 'Ó Súilleabháin') and turning three green tests decorative.
  // The alternative fix, comparing against
  // Buffer.from(SULLIVAN_ADDRESS, 'utf8').toString('latin1'), would also be
  // correct — if you take it, this assertion is what you replace.
  it('the address needle is pure ASCII, or the latin1 comparison below is vacuous', () => {
    expect(SULLIVAN_ADDRESS).toMatch(/^[\x20-\x7e]+$/)
  })

  it('the fixture really did store this address, encrypted (positive control)', async () => {
    const rows = await adminQuery(
      `SELECT value_encrypted FROM contact_method WHERE type = 'ADDRESS'`)
    expect(rows.rowCount).toBe(1)
    expect(decryptContactValue(Buffer.from(rows.rows[0].value_encrypted)))
      .toBe(SULLIVAN_ADDRESS)
  })

  it('contains no plaintext address', () => {
    expect(dump).not.toContain(SULLIVAN_ADDRESS)
  })

  it('contains no hex-encoded plaintext address (pg_dump plain format hex-encodes bytea)', () => {
    // Same reasoning as the phone/email and social hex tests above, and the
    // load-bearing one for this type: contact_method.value_encrypted is
    // bytea, so an address that failed to be encrypted would appear in the
    // dump as the hex of its UTF-8 bytes and NOT as the literal substring the
    // previous test looks for.
    const dumpLower = dump.toLowerCase()
    const addressHex = Buffer.from(SULLIVAN_ADDRESS, 'utf8').toString('hex')
    expect(dumpLower).not.toContain(addressHex)
  })

  it('does contain genealogical data (sanity: dump is real)', () => {
    expect(dump).toContain('Sullivan')
    expect(dump).toContain('Ballydehob')
  })
})
