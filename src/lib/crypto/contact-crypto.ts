import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { parsePhoneNumberFromString } from 'libphonenumber-js'

export class ContactCryptoError extends Error {}

// There is no PhoneNumberError any more, and nothing should reintroduce one.
// It existed (with PHONE_UNPARSEABLE_MESSAGE / PHONE_EXTENSION_MESSAGE) to
// carry a user-facing refusal out of normalizePhoneE164; as of 2026-08-13 that
// function refuses nothing, so the class had nothing left to throw it and the
// asUserFacing branch that converted it in src/lib/actions/contacts.ts is gone
// too. See normalizePhoneE164's note for why. The messages' one durable rule
// outlived them and now applies to whatever ContactCryptoError says: a message
// travels to `console.error('[wrapAction] unexpected error', e)` and therefore
// into the host's log retention — a store with a different access model and no
// contact_access row — so no error raised anywhere in this file may quote a
// contact value.

const IV_LEN = 12
const TAG_LEN = 16

function masterKey(): Buffer {
  const raw = process.env.CONTACT_ENCRYPTION_KEY
  if (!raw) throw new ContactCryptoError('CONTACT_ENCRYPTION_KEY is not set')
  const key = Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new ContactCryptoError('CONTACT_ENCRYPTION_KEY must be 32 bytes base64')
  return key
}

function deriveKey(info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey(), Buffer.alloc(0), Buffer.from(info), 32))
}

// The ENCRYPTION key carries no tenant, deliberately. encryptContactValue uses a
// random IV per value, so two trees holding the same number already produce
// unrelated ciphertexts — there is nothing to correlate. Threading a tenant
// through here would also mean threading one into decryptContactValue and into
// scripts/restore-drill.ts, which decrypts a sampled row with no tenant context
// at all, for no gain.
function encKey(): Buffer {
  return deriveKey('contact-enc')
}

// The HASH key does, because value_hash is a deterministic fingerprint of the
// plaintext and schema.ts indexes (tenant_id, value_hash). Without a tenant in
// the derivation it is one global HMAC across every family, and equal hashes
// mean equal values — a cross-tenant correlation oracle for anyone with database
// read access, and a full membership test for anyone who also has ordinary app
// write in a single tree.
//
// The tenant id goes in HKDF's `info` rather than a stored random salt. Domain
// separation needs the differentiator to be DISTINCT, not secret (RFC 5869 puts
// public context in info for exactly this), so a public UUID separates the keys
// just as completely — with no new column, no backfill, and no key material that
// can be lost or must be backed up. A stored salt would only be justified if it
// were going to be destroyed, which is the crypto-shredding design this project
// deliberately deferred.
function hashKey(tenantId: string): Buffer {
  return deriveKey(`contact-hash|${tenantId}`)
}

export function encryptContactValue(plaintext: string): Buffer {
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv('aes-256-gcm', encKey(), iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ct])
}

export function decryptContactValue(encrypted: Buffer): string {
  if (encrypted.length < IV_LEN + TAG_LEN) throw new ContactCryptoError('ciphertext too short')
  const iv = encrypted.subarray(0, IV_LEN)
  const tag = encrypted.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ct = encrypted.subarray(IV_LEN + TAG_LEN)
  try {
    const decipher = createDecipheriv('aes-256-gcm', encKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    throw new ContactCryptoError('decryption failed: wrong key or tampered ciphertext')
  }
}

/** Raw input → E.164 when we recognise it, the trimmed input verbatim when we
 *  do not. NEVER refuses: every phone number a user types gets stored.
 *
 *  `defaultCountry` stays hard-coded 'US' and is still not a tenant setting:
 *  it decides how an AMBIGUOUS local number is read, so changing it
 *  reinterprets input rather than accepting more of it. What changed on
 *  2026-08-13 is what happens when it does NOT recognise the input. It used to
 *  throw, which meant Irish (`087 123 4567`) and UK (`020 7946 0958`, `07700
 *  900123`) local numbers could not be saved at all in an Irish-American
 *  family tree — half the family locked out of a field, told to retype their
 *  own number in a form they do not use. Now the raw string is stored, exactly
 *  as ADDRESS already is (see normalize() in src/lib/db/repos/contacts.ts).
 *
 *  ACCEPTED COST, stated so nobody "fixes" it back: the parser was catching
 *  typos as a side effect, and it no longer does. `08 7123 4567` — a real
 *  Irish number with the digits grouped wrong — now saves silently, and
 *  nothing distinguishes it from a legitimately unrecognised format. That is
 *  the owner's explicit call: a genealogy app that REFUSES a real number is
 *  worse than one that stores a wrong one, because the wrong one is visible on
 *  the profile and fixable in an edit, while the refusal loses the number and
 *  the person's willingness to enter it.
 *
 *  EXTENSIONS ARE PRESERVED, in the raw value, on the same path. Verified
 *  against the pinned libphonenumber-js: `212-555-0142 x123`, `...ext. 123`,
 *  `...#123` and `+1 212 555 0142;ext=99` all parse as VALID, set `parsed.ext`
 *  and return a `parsed.number` with the extension GONE — so returning
 *  parsed.number is silent data loss, revealing back a number the user never
 *  typed. They are routed to the verbatim arm instead of refused (which is
 *  what this did before) or truncated (which it did before that).
 *
 *  Recognised numbers still canonicalise, and that is not cosmetic:
 *  value_hash is computed over this return value (contactRepo.add), so
 *  '212-555-0142' and '+1 212 555 0142' must keep landing on one string or one
 *  number becomes two rows. Verbatim storage means two spellings of an
 *  UNRECOGNISED number now hash differently — the same deferred cost ADDRESS
 *  already carries, and nothing reads value_hash today. */
export function normalizePhoneE164(raw: string, defaultCountry: 'US' | string = 'US'): string {
  const parsed = parsePhoneNumberFromString(raw, defaultCountry as never)
  if (!parsed || !parsed.isValid() || parsed.ext) return raw.trim()
  return parsed.number
}

export function hashContactValue(tenantId: string, normalized: string): string {
  return createHmac('sha256', hashKey(tenantId)).update(normalized, 'utf8').digest('hex')
}
