// tests/slug-derivation.test.ts
import { describe, it, expect } from 'vitest'
import { assertValidSlug, RESERVED_SLUGS, SlugError } from '@/lib/domain/tenant-slug'
import { deriveSlug, randomSlugToken } from '@/lib/domain/slug-derivation'

// A fixed token so the fallback cases are assertable. Production passes the
// real randomSlugToken; injecting it here is the only way to test a branch
// whose whole job is to be unpredictable.
const FIXED = () => 'family-deadbeef'

// The adversarial table the spec's §9 gate asks for, as data rather than prose.
// Every row is a real shape a stranger can type into a form on the open
// internet. `out` of null means "the fallback token, whatever it is".
const CASES: { name: string; input: string; out: string | null }[] = [
  { name: 'the worked example from the spec', input: "The O'Brien Family", out: 'the-obrien-family' },
  { name: 'a curly apostrophe, which phones insert by default', input: 'The O’Brien Family', out: 'the-obrien-family' },
  { name: 'diacritics are stripped, not hyphenated', input: 'Müller Family', out: 'muller-family' },
  { name: 'a French accent', input: 'Café Famille', out: 'cafe-famille' },
  { name: 'mixed case', input: 'KEEFE Family', out: 'keefe-family' },
  { name: 'runs of punctuation collapse to one hyphen', input: 'Smith  --  Jones', out: 'smith-jones' },
  { name: 'leading and trailing separators are trimmed', input: '  -Smith-  ', out: 'smith' },
  { name: 'digits alone are a valid slug', input: '123', out: '123' },
  { name: 'exactly the minimum length', input: 'a-b', out: 'a-b' },
  { name: 'emoji and zero-width joiners are separators', input: 'Emoji \u{1F468}‍\u{1F469}‍\u{1F467} Family', out: 'emoji-family' },
  { name: 'a reserved word is suffixed as if it collided', input: 'Admin', out: 'admin-2' },
  { name: 'another reserved word', input: 'login', out: 'login-2' },
  { name: 'a reserved route name added by this plan', input: 'Signup', out: 'signup-2' },
  { name: 'unicode-only: a single accented letter', input: 'Ó', out: null },
  { name: 'unicode-only: CJK', input: '李', out: null },
  { name: 'unicode-only: Cyrillic', input: 'АБВ', out: null },
  { name: 'empty', input: '', out: null },
  { name: 'whitespace only', input: '   \t\n ', out: null },
  { name: 'all punctuation', input: '!!!@@@###', out: null },
  { name: 'dots only, which must never become a path segment', input: '.....', out: null },
  { name: 'two characters, below the minimum', input: 'Li', out: null },
  { name: 'one character that is also reserved', input: 't', out: null },
  { name: '200 characters', input: 'a'.repeat(200), out: 'a'.repeat(40) },
  { name: '200 characters of words', input: 'The Extremely Long Family Name Of Everyone Who Ever Lived Here', out: 'the-extremely-long-family-name-of-everyo' },
  { name: 'a path traversal attempt', input: '../../etc/passwd', out: 'etc-passwd' },
  // The path-traversal row above also contains slashes and yields a real
  // slug ('etc-passwd'), not a fallback — slashes are separators, same as
  // any other punctuation. 'a/b' collapses to 'a-b': two real characters
  // joined by one separator, exactly the minimum length, a genuinely valid
  // slug. There is nothing left to fall back FROM.
  { name: 'a slash-bearing name', input: 'a/b', out: 'a-b' },
]

describe('deriveSlug — total over adversarial names', () => {
  it.each(CASES)('$name', ({ input, out }) => {
    const slug = deriveSlug(input, 0, FIXED)
    // The invariant that matters more than any individual expectation: the
    // validator REJECTS rather than normalises, so a derivation that produces
    // something invalid is a bug caught here, never a runtime surprise.
    expect(assertValidSlug(slug)).toBe(slug)
    expect(slug).toBe(out ?? 'family-deadbeef')
  })

  it('never returns a reserved slug, for any input in the table', () => {
    for (const { input } of CASES) {
      for (let attempt = 0; attempt < 5; attempt++) {
        expect(RESERVED_SLUGS).not.toContain(deriveSlug(input, attempt, FIXED))
      }
    }
  })

  it('suffixes collisions from -2 upward and stays inside the length bound', () => {
    expect(deriveSlug("The O'Brien Family", 0, FIXED)).toBe('the-obrien-family')
    expect(deriveSlug("The O'Brien Family", 1, FIXED)).toBe('the-obrien-family-2')
    expect(deriveSlug("The O'Brien Family", 2, FIXED)).toBe('the-obrien-family-3')

    // A 40-character stem must lose characters to make room for the suffix
    // rather than overflow — and must not be left ending in a hyphen when it
    // does, which assertValidSlug would refuse.
    const long = deriveSlug('a'.repeat(200), 9, FIXED)
    expect(long.length).toBeLessThanOrEqual(40)
    expect(long.endsWith('-10')).toBe(true)
    expect(assertValidSlug(long)).toBe(long)
  })

  // A reserved base is at -2 on attempt 0, so its FIRST retry has to be -3,
  // not -2 again. Getting this wrong is an infinite loop in the action's
  // retry, not a wrong string.
  it('continues past the suffix a reserved base already consumed', () => {
    expect(deriveSlug('Admin', 0, FIXED)).toBe('admin-2')
    expect(deriveSlug('Admin', 1, FIXED)).toBe('admin-3')
    expect(deriveSlug('Admin', 2, FIXED)).toBe('admin-4')
  })

  it('gives the fallback token no suffix on the first attempt, and one after', () => {
    expect(deriveSlug('李', 0, FIXED)).toBe('family-deadbeef')
    expect(deriveSlug('李', 1, FIXED)).toBe('family-deadbeef-2')
  })

  it('refuses a nonsense attempt number rather than emitting a nonsense slug', () => {
    expect(() => deriveSlug('Keefe', -1, FIXED)).toThrow(SlugError)
    expect(() => deriveSlug('Keefe', 1.5, FIXED)).toThrow(SlugError)
  })

  it('generates a real fallback token that its own validator accepts', () => {
    for (let i = 0; i < 50; i++) {
      const token = randomSlugToken()
      expect(assertValidSlug(token)).toBe(token)
    }
    expect(randomSlugToken()).not.toBe(randomSlugToken())
  })
})
