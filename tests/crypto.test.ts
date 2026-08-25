import { describe, it, expect } from 'vitest'
import {
  encryptContactValue, decryptContactValue,
  normalizePhoneE164, hashContactValue, ContactCryptoError,
} from '@/lib/crypto/contact-crypto'

// The whole phone contract in one table: every number the app has been asked
// to store, and the exact string it must store for it. A new format is one
// line here. `stored` equal to the input (modulo trimming) means "kept
// verbatim" — the parser did not recognise it, or it carried an extension.
//
// The rows marked KEPT were REFUSED before 2026-08-13, which is what this
// table exists to stop happening again: half an Irish-American family could
// not record a phone number at all.
const PHONE_CASES: { label: string; input: string; stored: string }[] = [
  // Recognised → canonical E.164. Unchanged behaviour, and the reason the
  // switch to "store anything" is not just `return raw`.
  { label: 'US local, hyphens', input: '212-555-0142', stored: '+12125550142' },
  { label: 'US local, 10 digits', input: '2125550142', stored: '+12125550142' },
  { label: 'US local, parens', input: '(212) 555-0142', stored: '+12125550142' },
  { label: 'US local, dots', input: '212.555.0142', stored: '+12125550142' },
  { label: 'US, +1', input: '+1 212 555 0142', stored: '+12125550142' },
  { label: 'IE, +353', input: '+353 87 123 4567', stored: '+353871234567' },
  { label: 'UK, +44', input: '+44 20 7946 0958', stored: '+442079460958' },
  { label: 'AU, +61', input: '+61 412 345 678', stored: '+61412345678' },
  // KEPT: local formats outside the hard-coded 'US' default country.
  { label: 'IE local mobile', input: '087 123 4567', stored: '087 123 4567' },
  { label: 'UK local landline', input: '020 7946 0958', stored: '020 7946 0958' },
  { label: 'UK local mobile', input: '07700 900123', stored: '07700 900123' },
  // KEPT: parses as valid, but the extension would be dropped from
  // parsed.number — so the raw string is what gets stored instead.
  { label: 'extension, x123', input: '+1 212 555 0142 x123', stored: '+1 212 555 0142 x123' },
  { label: 'extension, ext.', input: '212-555-0142 ext. 123', stored: '212-555-0142 ext. 123' },
  { label: 'extension, #', input: '212-555-0142 #123', stored: '212-555-0142 #123' },
  { label: 'extension, RFC 3966', input: '+1 212 555 0142;ext=99', stored: '+1 212 555 0142;ext=99' },
  // KEPT: not numbers the parser can make anything of at all.
  { label: 'vanity', input: '1-800-FLOWERS', stored: '1-800-FLOWERS' },
  { label: 'free text', input: 'ask Nora', stored: 'ask Nora' },
  { label: 'not a NANP exchange', input: '555-123-4567', stored: '555-123-4567' },
  // KEPT, and the accepted cost stated out loud: a typo'd Irish number is
  // indistinguishable from a real unrecognised one and saves silently.
  { label: 'typo (accepted cost)', input: '08 7123 4567', stored: '08 7123 4567' },
  // Surrounding whitespace never survives, recognised or not.
  { label: 'padded, recognised', input: '  +353 87 123 4567  ', stored: '+353871234567' },
  { label: 'padded, kept', input: '  087 123 4567  ', stored: '087 123 4567' },
]

describe('contact crypto', () => {
  it('round-trips a value', () => {
    const buf = encryptContactValue('+12125550142')
    expect(decryptContactValue(buf)).toBe('+12125550142')
  })

  it('produces different ciphertext for same plaintext (random IV)', () => {
    expect(encryptContactValue('x').equals(encryptContactValue('x'))).toBe(false)
  })

  it('ciphertext does not contain plaintext', () => {
    const buf = encryptContactValue('+12125550142')
    expect(buf.toString('latin1')).not.toContain('2125550142')
  })

  it('throws on tampered ciphertext', () => {
    const buf = encryptContactValue('secret')
    buf[buf.length - 1] ^= 0xff
    expect(() => decryptContactValue(buf)).toThrow(ContactCryptoError)
  })

  // The contract, case by case. Catches BOTH failure directions of the
  // 2026-08-13 change: an implementation that still refuses anything (it
  // throws, and the case fails) and a lazy `return raw.trim()` that stopped
  // canonicalising (the eight recognised rows fail — and value_hash is
  // computed over this string, so losing canonicalisation makes
  // '212-555-0142' and '+1 212 555 0142' two rows for one number).
  it.each(PHONE_CASES)('stores $label as typed or as E.164: $input', ({ input, stored }) => {
    expect(normalizePhoneE164(input)).toBe(stored)
  })

  // The requirement in one assertion: no input refuses. Separate from the
  // table because the table pins WHAT is stored and this pins THAT something
  // is — a future "just one small validation" branch (empty, too long, no
  // digits) fails here even if it never touches a row above.
  it('never refuses any input, however unlike a phone number', () => {
    const junk = ['', '   ', 'not a phone', '???', '+', '00000', 'x'.repeat(300), '☎️']
    for (const input of [...junk, ...PHONE_CASES.map((c) => c.input)]) {
      expect(() => normalizePhoneE164(input), JSON.stringify(input)).not.toThrow()
    }
  })

  // The leak-prevention test from the address review, rewritten for the
  // contract that replaced it. The old one asserted a refusal message never
  // echoed the number, because the message travelled to wrapAction's
  // console.error and therefore into the host's log retention — a store with
  // no contact_access row and a different access model. There are no refusals
  // now, so the property is stronger and checked at its source: an
  // unrecognised number produces NO Error at all, so no unencrypted phone
  // number can reach a log by that path. Would fail the moment any refusal
  // branch (with or without a "sanitized" message) came back.
  it('an unrecognised number produces no Error, so nothing can carry it into the logs', () => {
    for (const input of ['087 990 1234', '020 7946 0958', '1-800-FLOWERS', 'not a phone']) {
      let caught: unknown
      try { normalizePhoneE164(input) } catch (e) { caught = e }
      expect(caught, `expected ${input} to be stored, not thrown`).toBeUndefined()
    }
  })

  // The extension digits must survive INSIDE the stored string. The table
  // above pins the exact value, but this states the intent the table's
  // equality would satisfy by accident if someone made `stored` match a
  // truncated implementation: whatever we keep, the extension is in it.
  // Fails against returning parsed.number ('+12125550142' — the extension
  // gone with no trace, revealed later as a number the user never typed).
  it('keeps the extension digits rather than silently dropping them', () => {
    const withExt: [string, string][] = [
      ['+1 212 555 0142 x123', '123'], ['212-555-0142 ext. 123', '123'],
      ['212-555-0142 #123', '123'], ['+1 212 555 0142;ext=99', '99'],
    ]
    for (const [input, ext] of withExt) {
      const stored = normalizePhoneE164(input)
      expect(stored, input).toContain(ext)
      expect(stored, input).not.toBe('+12125550142')
    }
    // Control: the same number WITHOUT an extension still canonicalises, so
    // the branch keys on the extension and not on the number.
    expect(normalizePhoneE164('212-555-0142')).toBe('+12125550142')
  })

  // The crypto failures still throw, and still on ContactCryptoError. This
  // used to also pin PhoneNumberError as a distinguishable subclass, because
  // asUserFacing had to surface phone messages while keeping
  // 'CONTACT_ENCRYPTION_KEY is not set' behind wrapAction's generic error.
  // Nothing throws phone errors any more and the subclass is gone; what still
  // matters is the half that was never about phones — operational crypto
  // failures must keep throwing, or a wrong key would silently write
  // unreadable rows. Would fail if decryptContactValue started returning
  // something for a too-short buffer.
  it('crypto failures still throw ContactCryptoError', () => {
    let cryptoErr: unknown
    try { decryptContactValue(Buffer.alloc(4)) } catch (e) { cryptoErr = e }
    expect(cryptoErr).toBeInstanceOf(ContactCryptoError)
  })

  const TENANT_A = '11111111-1111-4111-8111-111111111111'
  const TENANT_B = '22222222-2222-4222-8222-222222222222'

  it('hash is deterministic within a tenant, and not the plaintext', () => {
    const h = hashContactValue(TENANT_A, '+12125550142')
    expect(h).toBe(hashContactValue(TENANT_A, '+12125550142'))
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).not.toContain('212')
  })

  // The hash used to be a GLOBAL HMAC — no tenant anywhere in the derivation —
  // so the same phone number stored in two different trees produced byte-identical
  // value_hash, and schema.ts indexes (tenant_id, value_hash).
  //
  // That is a cross-tenant correlation oracle. Read access alone gives set
  // intersection: which contacts two families share. Read access PLUS ordinary
  // app write in any one tree gives a full membership test — add the number
  // through the UI, read its hash, grep every other tenant for it. No key needed.
  //
  // Domain separation needs the differentiator to be DISTINCT, not secret, so the
  // tenant id belongs in HKDF's info parameter. That is why this needs no column,
  // no backfill, and no key material anyone can lose.
  it('the same value in two trees does not produce the same hash', () => {
    expect(hashContactValue(TENANT_A, '+12125550142'))
      .not.toBe(hashContactValue(TENANT_B, '+12125550142'))
  })

  it('different values within one tree still differ', () => {
    expect(hashContactValue(TENANT_A, '+12125550142'))
      .not.toBe(hashContactValue(TENANT_A, '+12125550143'))
  })
})
