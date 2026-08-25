import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { assertValidSlug, RESERVED_SLUGS, SlugError } from '@/lib/domain/tenant-slug'

describe('assertValidSlug', () => {
  it('accepts an ordinary slug and returns it unchanged', () => {
    expect(assertValidSlug('keefe')).toBe('keefe')
    expect(assertValidSlug('o-brien-family')).toBe('o-brien-family')
  })

  // Rejected rather than lowercased. This runs in an ops script where the slug
  // becomes a permanent object key; silently returning something other than what
  // was typed is how you end up with two names for one tree.
  it('rejects anything not already lowercase kebab', () => {
    for (const bad of ['Keefe', 'keefe family', 'keefe_family', 'kééfe']) {
      expect(() => assertValidSlug(bad)).toThrow(SlugError)
    }
  })

  it('rejects lengths outside 3–40', () => {
    expect(() => assertValidSlug('ab')).toThrow(SlugError)
    expect(() => assertValidSlug('a'.repeat(41))).toThrow(SlugError)
    expect(assertValidSlug('abc')).toBe('abc')
  })

  it('rejects leading, trailing and doubled hyphens', () => {
    for (const bad of ['-keefe', 'keefe-', 'kee--fe']) {
      expect(() => assertValidSlug(bad)).toThrow(SlugError)
    }
  })

  // The weekly backup object key is `backups/weekly/<stamp>/<slug>.ged`
  // (scripts/backup-nightly.ts). An unvalidated slug is therefore a path into
  // the backup bucket, not just an ugly URL. The charset rule already refuses
  // these; asserted separately so the REASON survives someone "simplifying" it.
  it('rejects anything that could escape a storage path', () => {
    for (const bad of ['../etc', 'a/b', 'a..b', '.', '..']) {
      expect(() => assertValidSlug(bad)).toThrow(SlugError)
    }
  })

  it('rejects reserved words', () => {
    for (const bad of ['api', 'login', 'admin', 'account']) {
      expect(() => assertValidSlug(bad)).toThrow(SlugError)
    }
  })

  // Drift guard. A reserved list that is not checked against the routes goes
  // stale the first time someone adds a page, and the failure is a tree whose
  // slug shadows a real route.
  it('reserves every top-level route name that exists today', () => {
    const appDir = join(process.cwd(), 'src/app')
    const routeNames = readdirSync(appDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((n) => !n.startsWith('(') && !n.startsWith('_') && !n.startsWith('['))

    // plus the ones inside the (authed) group, which is a layout wrapper and
    // contributes its children directly to the URL space — and, since the
    // /t/<slug> move, the ones inside (authed)/t/[slug], which is where the
    // tenant routes now live.
    //
    // BOTH walks, not just the second. (authed) still holds `account`, `app`
    // and `t` itself, all real top-level segments. But walking only (authed)
    // would now find those three and nothing else: `tree`, `person`, `union`,
    // `members` and `invites` moved a level down, and the guard would have gone
    // on passing while checking a quarter of what it used to.
    const dirNames = (dir: string) => readdirSync(join(appDir, dir), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((n) => !n.startsWith('(') && !n.startsWith('_') && !n.startsWith('['))

    const authedNames = [...dirNames('(authed)'), ...dirNames('(authed)/t/[slug]')]

    // The floor that stops either walk going quiet. A path that no longer
    // resolves to route directories makes every assertion below pass on an
    // empty list, which is indistinguishable from "all reserved" — a count is
    // the only thing that tells "clean" from "did not look".
    expect(authedNames).toContain('account')
    expect(authedNames).toContain('tree')
    expect(authedNames.length).toBeGreaterThanOrEqual(9)

    for (const name of [...routeNames, ...authedNames]) {
      expect(RESERVED_SLUGS, `route /${name} is not a reserved slug`).toContain(name)
    }
  })
})
