// src/lib/domain/slug-derivation.ts
import { randomBytes } from 'node:crypto'
import {
  assertValidSlug, RESERVED_SLUGS, SlugError, SLUG_MIN_LENGTH, SLUG_MAX_LENGTH,
} from '@/lib/domain/tenant-slug'

/** Separate file from tenant-slug.ts on purpose. That module is a pure
 *  validator with no imports, called from an ops script; this one pulls in
 *  node:crypto for the fallback token. Keeping them apart means the validator
 *  stays trivially portable and the derivation can grow without dragging the
 *  validator's callers along. */

const APOSTROPHES = /['‘’ʼ´`]/g
const COMBINING = /[̀-ͯ]/g
const NON_SLUG = /[^a-z0-9]+/g

/** Lowercase, de-accented, apostrophe-free, hyphen-separated. May be empty. */
function normalize(name: string): string {
  return name
    .normalize('NFD')          // é -> e + U+0301, so the accent can be dropped
    .replace(COMBINING, '')    // ...and is
    .toLowerCase()
    .replace(APOSTROPHES, '')  // O'Brien -> obrien, NOT o-brien
    .replace(NON_SLUG, '-')    // everything else, including emoji and CJK
    .replace(/^-+|-+$/g, '')
}

const trim = (s: string) => s.slice(0, SLUG_MAX_LENGTH).replace(/-+$/, '')

/** Fits `suffix` inside the length bound by shortening the stem, never by
 *  overflowing — and re-trims, because slicing can leave a trailing hyphen
 *  that assertValidSlug refuses. */
const withSuffix = (stem: string, n: number) => {
  const suffix = `-${n + 1}`
  return `${stem.slice(0, SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`
}

/** A readable stem for a name that leaves nothing usable behind.
 *
 *  Random rather than derived: two trees named "李" must not fight over one
 *  slug forever, and asking a stranger to rename their family to satisfy a
 *  validator is the wrong end of the problem. 15 characters, comfortably
 *  inside 3–40, and never reserved. */
export function randomSlugToken(): string {
  return `family-${randomBytes(4).toString('hex')}`
}

/** Derives the slug for `name` on the (0-based) `attempt`-th try.
 *
 *  Total: every string in, a valid slug out. `assertValidSlug` guards the exit
 *  precisely because it REJECTS rather than normalises — so a derivation that
 *  produces something invalid is a bug this function throws on in tests, not a
 *  runtime surprise on someone's signup.
 *
 *  That totality is bounded by the caller: for an astronomically large `attempt`
 *  (~10^39, where the suffix alone exceeds SLUG_MAX_LENGTH) this throws instead
 *  of returning. Unreachable today — the only caller (`src/lib/actions/tenants.ts`)
 *  bounds the loop at MAX_SLUG_ATTEMPTS = 25 and fails loud rather than emitting
 *  an invalid slug — but worth recording here since this function's own doc
 *  claims totality.
 *
 *  `token` is injectable so the fallback branch is testable; production never
 *  passes it. */
export function deriveSlug(
  name: string, attempt = 0, token: () => string = randomSlugToken,
): string {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new SlugError(`deriveSlug: attempt must be a non-negative integer; got ${attempt}`)
  }

  const base = trim(normalize(name))
  // Too short, or nothing left at all ("李", "Ó", "", "!!!"): fall back rather
  // than throw. The registrant named their family; the slug is our problem.
  const stem = base.length >= SLUG_MIN_LENGTH ? base : trim(normalize(token()))

  // A reserved stem is suffixed exactly as a collision would be, so `admin`
  // is `admin-2` on the first attempt and `admin-3` on the second — the
  // caller's retry loop needs no special case, and no attempt number ever
  // yields a reserved word.
  const n = attempt + (RESERVED_SLUGS.includes(stem) ? 1 : 0)

  return assertValidSlug(n === 0 ? stem : withSuffix(stem, n))
}
