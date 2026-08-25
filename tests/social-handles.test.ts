import { describe, it, expect } from 'vitest'
import {
  normalizeSocialProfile, maskContactValue, SocialHandleError,
} from '@/lib/domain/social-handles'
import { contactTypeEnum } from '@/lib/db/schema'

describe('normalizeSocialProfile', () => {
  it('canonicalizes every spelling of one LinkedIn profile to the same URL', () => {
    const forms = [
      'ada-lovelace',
      '@ada-lovelace',
      'in/ada-lovelace',
      'linkedin.com/in/ada-lovelace',
      'www.linkedin.com/in/ada-lovelace/',
      'https://www.linkedin.com/in/ada-lovelace/',
      'HTTPS://LinkedIn.com/In/Ada-Lovelace',
    ]
    const out = forms.map((f) => normalizeSocialProfile('LINKEDIN', f))
    expect(new Set(out).size).toBe(1)
    expect(out[0]).toBe('https://www.linkedin.com/in/ada-lovelace')
  })

  it('canonicalizes Instagram and Facebook, dropping query strings and fragments', () => {
    expect(normalizeSocialProfile('INSTAGRAM', '@ada')).toBe('https://www.instagram.com/ada')
    expect(normalizeSocialProfile('INSTAGRAM', 'instagram.com/ada?hl=en')).toBe('https://www.instagram.com/ada')
    expect(normalizeSocialProfile('FACEBOOK', 'facebook.com/ada.lovelace#about'))
      .toBe('https://www.facebook.com/ada.lovelace')
  })

  it('keeps distinct handles distinct, and does not confuse platforms', () => {
    expect(normalizeSocialProfile('INSTAGRAM', 'ada')).not.toBe(normalizeSocialProfile('FACEBOOK', 'ada'))
    expect(normalizeSocialProfile('INSTAGRAM', 'ada')).not.toBe(normalizeSocialProfile('INSTAGRAM', 'adam'))
  })

  it('rejects a URL for the wrong platform, naming both platforms', () => {
    expect(() => normalizeSocialProfile('INSTAGRAM', 'https://www.linkedin.com/in/ada'))
      .toThrow(/Instagram.*linkedin\.com|linkedin\.com.*Instagram/i)
  })

  it('rejects input with no extractable handle, saying what to type instead', () => {
    for (const bad of ['', '   ', 'https://', 'https://www.instagram.com/', '@', '???']) {
      expect(() => normalizeSocialProfile('INSTAGRAM', bad), `input ${JSON.stringify(bad)}`)
        .toThrow(SocialHandleError)
    }
    expect(() => normalizeSocialProfile('INSTAGRAM', '@')).toThrow(/handle or the full profile link/i)
  })
})

describe('maskContactValue', () => {
  it('masks an email to first character, dots, and domain', () => {
    expect(maskContactValue('EMAIL', 'ada@example.com')).toBe('a•••@example.com')
  })

  it('masks a social profile to platform host and a truncated handle', () => {
    expect(maskContactValue('INSTAGRAM', 'https://www.instagram.com/ada-lovelace'))
      .toBe('instagram.com/ad•••')
  })

  // The bound maskContactValue actually promises is "never more than a
  // fixed prefix plus the domain/host" — not "never enough to reconstruct
  // the value" (see the doc comment on the function). For a value shorter
  // than the kept fragment, the two claims diverge: the whole value survives.
  // Pinned here, with the exact output, so a future change to this edge is a
  // conscious edit rather than a silent regression either direction.
  it('keeps the whole handle when it is no longer than the truncation length (documented limit, not a bug)', () => {
    expect(maskContactValue('INSTAGRAM', 'https://www.instagram.com/ab'))
      .toBe('instagram.com/ab•••')
  })

  it('keeps the whole local-part when it is a single character (documented limit, not a bug)', () => {
    expect(maskContactValue('EMAIL', 'a@b.com')).toBe('a•••@b.com')
  })

  // A representative value and its "secret" per contact_type — the substring
  // that must never survive into the mask. For EMAIL and the three socials,
  // the secret is narrower than the whole value because the mask legitimately
  // keeps a fragment (the email domain; the platform host and two handle
  // characters). For every other type — including ADDRESS, which is the type
  // Fix 1 found leaking whole via the hostOf() fall-through, since a dotted
  // address like "12.Elm.Street.Dublin" parses as a hostname — the secret is
  // the entire value, because maskContactValue has no partial-mask branch for
  // it and must return '•••' outright.
  //
  // Driven off contactTypeEnum.enumValues (not a hand-copied list) so a type
  // added to the schema without a case here fails loudly via the coverage
  // check below, rather than silently going untested the way ADDRESS did.
  const CASES: Record<string, { value: string; secret: string }> = {
    EMAIL: { value: 'ada.lovelace@example.com', secret: 'da.lovelace' },
    PHONE_MOBILE: { value: '+15551234567', secret: '15551234567' },
    PHONE_HOME: { value: '+15559876543', secret: '15559876543' },
    ADDRESS: { value: '12.Elm.Street.Dublin', secret: '12.elm.street.dublin' },
    LINKEDIN: { value: 'https://www.linkedin.com/in/ada-lovelace', secret: 'ada-lovelace' },
    FACEBOOK: { value: 'https://www.facebook.com/ada.lovelace', secret: 'ada.lovelace' },
    INSTAGRAM: { value: 'https://www.instagram.com/ada-lovelace', secret: 'ada-lovelace' },
  }

  it('has a case for every contact_type enum value', () => {
    expect(Object.keys(CASES).sort()).toEqual([...contactTypeEnum.enumValues].sort())
  })

  it.each(contactTypeEnum.enumValues)(
    'never returns the secret part of a %s value',
    (type) => {
      const { value, secret } = CASES[type]
      const masked = maskContactValue(type, value)
      expect(masked).not.toBe(value)
      expect(masked.toLowerCase()).not.toContain(secret.toLowerCase())
    },
  )
})
