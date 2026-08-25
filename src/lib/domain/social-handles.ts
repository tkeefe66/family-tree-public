/** A contact value that cannot be turned into a canonical profile. The message is
 *  user-facing: it says what failed and what to type instead. */
export class SocialHandleError extends Error {}

export type SocialPlatform = 'LINKEDIN' | 'FACEBOOK' | 'INSTAGRAM'

// `host` is what we canonicalize to and render; `pathPrefix` is LinkedIn's `in/`.
//
// `handleChars` differs per platform because the platforms genuinely differ:
// LinkedIn allows hyphens, Instagram dots and underscores, Facebook dots. Length
// is deliberately permissive (1-100) rather than each platform's real minimum.
// Facebook's real minimum is 5 characters, but this function exists to
// canonicalize for deduplication, not to adjudicate whether a remote profile
// exists — and wrongly rejecting a handle someone copied off a live profile is a
// worse failure than storing a short one.
const PLATFORMS: Record<SocialPlatform, {
  label: string; host: string; pathPrefix: string; handleChars: RegExp
}> = {
  LINKEDIN: {
    label: 'LinkedIn', host: 'www.linkedin.com', pathPrefix: 'in/',
    handleChars: /^[A-Za-z0-9-]{1,100}$/,
  },
  FACEBOOK: {
    label: 'Facebook', host: 'www.facebook.com', pathPrefix: '',
    handleChars: /^[A-Za-z0-9.]{1,100}$/,
  },
  INSTAGRAM: {
    label: 'Instagram', host: 'www.instagram.com', pathPrefix: '',
    handleChars: /^[A-Za-z0-9._]{1,100}$/,
  },
}

// Checked before extracting a handle, so a profile URL pasted under the wrong
// platform is refused by name instead of being stored as a handle called "in".
const HOST_TO_PLATFORM: { re: RegExp; platform: SocialPlatform }[] = [
  { re: /(^|\.)linkedin\.com$/i, platform: 'LINKEDIN' },
  { re: /(^|\.)facebook\.com$/i, platform: 'FACEBOOK' },
  { re: /(^|\.)fb\.com$/i, platform: 'FACEBOOK' },
  { re: /(^|\.)instagram\.com$/i, platform: 'INSTAGRAM' },
]

function hostOf(raw: string): { host: string; path: string } | null {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const url = new URL(withScheme)
    // A hostname with no dot is not a host — it is the first path segment of a
    // bare form like `in/ada`, which the caller handles instead.
    if (!url.hostname.includes('.')) return null
    return { host: url.hostname, path: url.pathname }
  } catch {
    return null
  }
}

/** Canonical profile URL for `raw`, which may be a bare handle, an `@handle`, the
 *  bare prefixed form (`in/ada`), or any URL form of the profile. Throws
 *  SocialHandleError otherwise.
 *
 *  This function IS the deduplication rule: `contact_method.value_hash` is
 *  derived from its output and indexed by `contact_tenant_hash_idx`, so two
 *  spellings of one profile must land on one string here or they become two rows
 *  nothing can reconcile. */
export function normalizeSocialProfile(platform: SocialPlatform, raw: string): string {
  const cfg = PLATFORMS[platform]
  const trimmed = raw.trim()
  if (trimmed === '') {
    throw new SocialHandleError(`Enter the ${cfg.label} handle or the full profile link.`)
  }

  const parsed = trimmed.includes('/') || trimmed.includes('.') ? hostOf(trimmed) : null
  let handle: string

  if (parsed) {
    const match = HOST_TO_PLATFORM.find((h) => h.re.test(parsed.host))
    if (match && match.platform !== platform) {
      throw new SocialHandleError(
        `That looks like a ${PLATFORMS[match.platform].label} link (${parsed.host}), `
        + `not ${cfg.label}. Pick ${PLATFORMS[match.platform].label} instead, `
        + `or enter the ${cfg.label} handle or the full profile link.`,
      )
    }
    if (!match) {
      throw new SocialHandleError(
        `${parsed.host} is not a ${cfg.label} address. `
        + `Enter the ${cfg.label} handle or the full profile link.`,
      )
    }
    const segments = parsed.path.split('/').filter((s) => s !== '')
    if (cfg.pathPrefix !== '') {
      const prefix = cfg.pathPrefix.replace('/', '')
      if (segments[0]?.toLowerCase() !== prefix) {
        throw new SocialHandleError(
          `A ${cfg.label} profile link looks like ${cfg.host}/${cfg.pathPrefix}your-name. `
          + `Enter the ${cfg.label} handle or the full profile link.`,
        )
      }
      segments.shift()
    }
    handle = segments[0] ?? ''
  } else {
    // Bare input. Accept the prefixed form too (`in/ada`), which reaches here
    // rather than the URL branch because `in` is not a hostname.
    handle = trimmed.replace(/^@/, '')
    if (cfg.pathPrefix !== '' && handle.toLowerCase().startsWith(cfg.pathPrefix.toLowerCase())) {
      handle = handle.slice(cfg.pathPrefix.length)
    }
  }

  handle = handle.trim()
  if (!cfg.handleChars.test(handle)) {
    throw new SocialHandleError(
      `"${trimmed}" is not a ${cfg.label} profile. `
      + `Enter the ${cfg.label} handle or the full profile link.`,
    )
  }
  return `https://${cfg.host}/${cfg.pathPrefix}${handle.toLowerCase()}`
}

/** What a page renders before a reveal. The guarantee is a bound, not an
 *  absolute: for `EMAIL` the result never keeps more than the first character
 *  of the local part plus the domain; for a social profile it never keeps
 *  more than the platform host plus the first two characters of the handle.
 *  That bound holds regardless of input length — but it is a ceiling on how
 *  much is kept, not a floor on how much is hidden. For a value short enough
 *  that the kept fragment covers most or all of it, the mask does not
 *  conceal much: `maskContactValue('INSTAGRAM', 'https://www.instagram.com/ab')`
 *  returns `'instagram.com/ab•••'` — the whole two-character handle, kept in
 *  full — and `maskContactValue('EMAIL', 'a@b.com')` returns `'a•••@b.com'`
 *  — the whole address, with nothing actually removed. This is accepted, not
 *  a bug: a two-character handle or a one-character local part is the
 *  owner's own choice and is not much of a secret to begin with. Read this
 *  function as "never returns more than a bounded prefix and the domain or
 *  host," not "never returns enough to reconstruct the value" — the two are
 *  the same claim only when the input is longer than the bound.
 *
 *  This is a whitelist, not a fallback chain: only `EMAIL` and the three social
 *  platforms (`LINKEDIN`/`FACEBOOK`/`INSTAGRAM`) get a partial mask, because those
 *  are the only shapes this function knows how to partially reveal safely. Every
 *  other type — including `PHONE_MOBILE`/`PHONE_HOME`/`ADDRESS` — returns '•••'
 *  outright, with no partial reveal of any kind. That has its own honest cost:
 *  a person with several addresses (or several phone numbers) on file sees the
 *  identical `'•••'` on every row and cannot tell them apart without revealing
 *  each one — this function does not attempt to fix that, only to make sure it
 *  never masks less safely than that. An address that happens to parse as a
 *  dotted hostname (e.g. "12.Elm.Street.Dublin") must not fall through into
 *  the social-profile branch and get rendered nearly in full; the safe
 *  default for a type this function doesn't recognize is to reveal nothing
 *  about it. */
export function maskContactValue(type: string, value: string): string {
  if (type === 'EMAIL') {
    const at = value.lastIndexOf('@')
    if (at <= 0) return '•••'
    return `${value[0]}•••${value.slice(at)}`
  }
  if (type === 'LINKEDIN' || type === 'FACEBOOK' || type === 'INSTAGRAM') {
    const parsed = hostOf(value)
    if (!parsed) return '•••'
    const host = parsed.host.replace(/^www\./, '')
    const handle = parsed.path.split('/').filter((s) => s !== '').pop() ?? ''
    return `${host}/${handle.slice(0, 2)}•••`
  }
  return '•••'
}
