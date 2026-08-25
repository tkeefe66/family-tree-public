import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'

// Global Constraint: `@/lib/db/client` (the raw, non-tenant-scoped drizzle
// handle) may only be imported from src/lib/auth/*, src/lib/rate-limit.ts,
// src/lib/db/tenant.ts, scripts, tests, and fixtures — never from src/app/.
// Domain tables are RLS-scoped only through withTenant(); a page or route
// that imports `db` directly bypasses that guarantee silently. This test is
// the permanent guard called for in the phase-1a final review (I1) — there
// is otherwise no automated check on this boundary.
const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.resolve(ROOT, 'src')
const APP_DIR = path.resolve(ROOT, 'src/app')
const FORBIDDEN_IMPORT_RE = /from\s+['"]@\/lib\/db\/client['"]/

function listFilesRecursive(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(full))
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files
}

describe('import boundary: src/app/ must never import @/lib/db/client directly', () => {
  it('finds no forbidden import across src/app', () => {
    const files = listFilesRecursive(APP_DIR).filter((f) => /\.(ts|tsx)$/.test(f))
    expect(files.length).toBeGreaterThan(0) // sanity: the walk actually found files

    const offenders = files.filter((f) => FORBIDDEN_IMPORT_RE.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => path.relative(APP_DIR, f))).toEqual([])
  })

  it('sanity check: the guard regex actually matches the forbidden pattern', () => {
    expect(FORBIDDEN_IMPORT_RE.test(`import { db } from '@/lib/db/client'`)).toBe(true)
    expect(FORBIDDEN_IMPORT_RE.test(`import { db } from "@/lib/db/client"`)).toBe(true)
    expect(FORBIDDEN_IMPORT_RE.test(`import { tenantMembers } from '@/lib/auth/current'`)).toBe(false)
  })
})

describe('import boundary: src/app/(admin)/ may only import @/lib/admin/*, @/lib/auth/*, or UI', () => {
  it('finds no forbidden import across src/app/(admin)', () => {
    const ADMIN_DIR = path.resolve(ROOT, 'src/app/(admin)')
    if (!existsSync(ADMIN_DIR)) return // nothing built yet; this task creates the first files
    const files = listFilesRecursive(ADMIN_DIR).filter((f) => /\.(ts|tsx)$/.test(f))
    const FORBIDDEN = /from\s+['"]@\/lib\/db\//
    const offenders = files.filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => path.relative(ADMIN_DIR, f))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Import-graph infrastructure: the literal-string check above only sees a
// direct `from '@/lib/db/client'` written inside a src/app file. It misses:
//   1. a transitive path — an app file imports a src/lib helper that itself
//      (possibly several hops down) imports the db client;
//   2. a dynamic `import('@/lib/db/client')`, which never matches a static
//      `from '...'` regex;
//   3. any NEW direct importer anywhere under src/ that nobody added to the
//      allowlist, since the old allowlist was prose, not data.
// Everything below builds a real (if minimal) import graph over src/ using
// Node's fs + a specifier regex, resolving both `@/`-aliased and relative
// specifiers the way tsconfig's `@/*` -> `./src/*` path mapping does.
// ---------------------------------------------------------------------------

function isSourceFile(f: string): boolean {
  return /\.(ts|tsx)$/.test(f)
}

function relFromRoot(f: string): string {
  return path.relative(ROOT, f).split(path.sep).join('/')
}

// Resolves an extension-less module base path the way tsconfig paths do:
// try the bare path, then .ts, then .tsx, then /index.ts, then /index.tsx.
function resolveModulePath(base: string): string | null {
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

// Resolves one import specifier found inside `fromFile`. Relative
// specifiers resolve against fromFile's directory; `@/` resolves to
// src/. Anything else (a bare package specifier like 'next/headers' or
// 'drizzle-orm') is untracked — it can never lead back to a src/ file, so
// it returns null and the traversal simply doesn't follow it.
function resolveFromFile(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith('.')) {
    return resolveModulePath(path.resolve(path.dirname(fromFile), specifier))
  }
  if (specifier.startsWith('@/')) {
    return resolveModulePath(path.resolve(SRC_DIR, specifier.slice(2)))
  }
  return null
}

// Resolves a standalone `@/`-aliased specifier (used as the *target* of a
// search, not found inside a particular file) straight off of src/.
function resolveAlias(specifier: string): string {
  if (!specifier.startsWith('@/')) {
    throw new Error(`resolveAlias expects an '@/'-aliased specifier, got: ${specifier}`)
  }
  const resolved = resolveModulePath(path.resolve(SRC_DIR, specifier.slice(2)))
  if (!resolved) throw new Error(`Could not resolve '${specifier}' to a file on disk`)
  return resolved
}

// Pulls every specifier a file imports: static `from '...'`, bare
// side-effect `import '...'`, and dynamic `import('...')`.
function extractSpecifiers(content: string): string[] {
  const specifiers: string[] = []
  const fromRe = /\bfrom\s+['"]([^'"]+)['"]/g
  const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]/gm
  const dynamicRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const re of [fromRe, sideEffectRe, dynamicRe]) {
    let match: RegExpExecArray | null
    while ((match = re.exec(content))) specifiers.push(match[1])
  }
  return specifiers
}

function resolvedImportsOf(file: string): string[] {
  const specifiers = extractSpecifiers(readFileSync(file, 'utf8'))
  const resolved: string[] = []
  for (const specifier of specifiers) {
    const target = resolveFromFile(file, specifier)
    if (target) resolved.push(target)
  }
  return resolved
}

// All files under `dir` (default: all of src/) that directly import the
// module resolved from `specifier` — matched on the *resolved file path*,
// not on the literal specifier text, so `@/lib/db/client` and a relative
// `./db/client` written from a sibling file both count.
function filesImporting(specifier: string, dir: string = SRC_DIR): string[] {
  const target = resolveAlias(specifier)
  const files = listFilesRecursive(dir).filter(isSourceFile)
  return files.filter((f) => resolvedImportsOf(f).includes(target)).map(relFromRoot).sort()
}

// BFS from `start`, following edges from `getImports`, until it either
// reaches `target` or the reachable subgraph is exhausted. A visited set
// guards against import cycles hanging the walk.
//
// `boundary` makes this allowlist-aware: reaching a node in `boundary`
// still counts as reaching THAT node (so if `target` itself is a boundary
// member, e.g. querying reachability of the sanctioned db/tenant.ts
// gateway, it's still found), but the walk does not expand PAST a boundary
// node into its own imports. Modules on DB_CLIENT_ALLOWLIST are exactly
// the codebase's sanctioned, already-reviewed doorways to the raw db
// client (withTenant, the auth helpers, ...) — src/app depending on THEM
// is the architecture working as intended, not a leak. What this still
// catches is a NEW, unreviewed helper: some src/lib/whatever.ts that is
// NOT on the allowlist but itself imports the client — the walk passes
// straight through it (it's not a boundary node) and finds the target on
// the other side. See the two-sided positive control below, which proves
// both halves of this behavior against a synthetic graph.
function reachesTarget(
  start: string,
  target: string,
  getImports: (node: string) => string[],
  boundary: ReadonlySet<string>,
): boolean {
  const visited = new Set<string>([start])
  const queue: string[] = [start]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === target) return true
    if (boundary.has(current)) continue // sanctioned gateway: don't expand past it
    for (const imported of getImports(current)) {
      if (!visited.has(imported)) {
        visited.add(imported)
        queue.push(imported)
      }
    }
  }
  return false
}

// Boundary-aware: stops expanding at any file on DB_CLIENT_ALLOWLIST
// (defined below — referenced here only inside the function body, so
// declaration order doesn't matter; by the time this runs inside an `it`,
// the whole module has finished evaluating).
function appFilesReaching(specifier: string): string[] {
  const target = resolveAlias(specifier)
  const boundary = new Set(DB_CLIENT_ALLOWLIST.map((f) => path.resolve(ROOT, f)))
  const appFiles = listFilesRecursive(APP_DIR).filter(isSourceFile)
  return appFiles.filter((f) => reachesTarget(f, target, resolvedImportsOf, boundary)).map(relFromRoot).sort()
}

// Recursively greps every source file under `dirRelToRoot` (repo-root
// relative, e.g. 'src/app') for `re`, returning the repo-relative paths of
// files that match. Used for the dynamic-import check, which a static
// import-graph edge can't express.
function grepAll(re: RegExp, dirRelToRoot: string): string[] {
  const dir = path.resolve(ROOT, dirRelToRoot)
  const files = listFilesRecursive(dir).filter(isSourceFile)
  return files.filter((f) => re.test(readFileSync(f, 'utf8'))).map(relFromRoot).sort()
}

// The exhaustive, machine-checked set of files under src/ that directly
// import `@/lib/db/client` today. Verified against the repo via
// `filesImporting('@/lib/db/client')` below — adding a new direct importer
// anywhere under src/ (or removing one of these) breaks that test until
// someone consciously reviews the change and updates this list. Sorted
// alphabetically; do not append without checking.
const DB_CLIENT_ALLOWLIST = [
  // Sanctioned: reads/writes app_user, membership, and tenant directly — all
  // infra tables with no RLS — through the same guard-read-before-write
  // pattern every other action module uses. See src/lib/actions/invites.ts.
  'src/lib/actions/invites.ts',
  // Sanctioned: `tenant` and `membership` are infra tables (no RLS, no
  // tenant_id of their own) and the tenant does not exist yet, so there is no
  // withTenant to route through and could not be. Uses the raw `pool` rather
  // than drizzle's `db` because createTenantWithCurator takes a pg-shaped
  // Queryable, which is what lets the ops script and this action share one
  // implementation.
  'src/lib/actions/tenants.ts',
  // Sanctioned permanently (phase-1b final review): attachChangedByNames
  // does a display-name lookup against app_user, which has no RLS and no
  // tenant_id — it cannot go through withTenant(), so this is a deliberate
  // infra join on the plain `db` handle, on a separate connection. Same
  // reviewed pattern as tenantMembers() in src/lib/auth/current.ts below.
  'src/lib/actions/undo.ts',
  // Sanctioned: admin_audit is an infra table (no RLS) that this module
  // exclusively owns — withAudit/recentAuditEntries are the one place the
  // rest of src/lib/admin/ (and, transitively, src/app/(admin)/) reads or
  // writes it.
  'src/lib/admin/audit.ts',
  // Sanctioned: reads tenant/app_user directly (both infra tables, no RLS)
  // for the fleet-wide list and detail views, and uses withTenant() (not the
  // bare client) for the one thing that IS RLS-scoped, each tenant's own
  // person/family_union counts. The (admin) route group's import-boundary
  // rule above only allows it to reach the db client through this module.
  'src/lib/admin/fleet.ts',
  // Sanctioned: `tenant` is an infra table (no RLS) — setTenantStatus updates
  // it directly, the same reviewed pattern as fleet.ts above. The (admin)
  // route group's import-boundary rule only allows it to reach the db client
  // through this module (and fleet.ts, audit.ts).
  'src/lib/admin/levers.ts',
  // Sanctioned: app_user/membership are infra tables (no RLS, no
  // tenant_id) — this is the reviewed, documented way for the rest of the
  // codebase to read/write them without going through withTenant().
  'src/lib/auth/current.ts',
  'src/lib/auth/google.ts',
  'src/lib/auth/magic.ts',
  'src/lib/auth/sessions.ts',
  // Sanctioned: `consent` is a fact about a user, with no tenant_id and no RLS
  // — it cannot go through withTenant(), so it is a deliberate infra write on
  // the plain `db` handle, same reviewed pattern as tenantMembers() in
  // src/lib/auth/current.ts. The three src/app callers import THIS module, not
  // the client.
  'src/lib/consent.ts',
  // The RLS-scoping gateway itself — this is the one file that's SUPPOSED
  // to hold the raw handle; everything else should reach db via withTenant.
  'src/lib/db/tenant.ts',
  'src/lib/fixtures/sullivan.ts',
  // Sanctioned: reads `tenant` directly (infra table, no RLS) to enumerate
  // every tenant for the stuck-recording sweep, then routes each tenant's
  // `recording` read/write through withTenant() — same reviewed pattern as
  // fleetStats() in src/lib/admin/fleet.ts, which this module is modeled on.
  'src/lib/ingest/sweep.ts',
  // Sanctioned: `invite` is outside RLS on purpose — acceptance must read it
  // before the recipient has any session or tenant context, which no row
  // policy can express. This repo is the only door to that table and filters
  // by tenantId explicitly on every query that isn't scoped by token hash.
  'src/lib/invites/repo.ts',
  'src/lib/rate-limit.ts',
]

describe('import boundary: transitive and dynamic paths to the db client (data-driven)', () => {
  it('sanity check: the resolver actually resolves @/ aliases and relative specifiers', () => {
    // Positive control on the resolver itself, not just on an empty-array
    // result: if this ever returns null/wrong paths, every test below would
    // be passing vacuously (a broken resolver never finds anything to flag).
    const clientPath = path.resolve(SRC_DIR, 'lib/db/client.ts')
    const tenantFile = path.resolve(SRC_DIR, 'lib/db/tenant.ts')
    expect(resolveFromFile(tenantFile, '@/lib/db/client')).toBe(clientPath) // @/ alias
    expect(resolveFromFile(tenantFile, './client')).toBe(clientPath) // relative, extension-less
    expect(resolveFromFile(path.resolve(SRC_DIR, 'lib/auth/current.ts'), 'next/headers')).toBeNull() // bare package, untracked
  })

  it('positive control 1 (resolver works): appFilesReaching finds a real, known path through the tenant wrapper', () => {
    // src/app/(authed)/t/[slug]/person/[id]/page.tsx directly imports
    // `withTenant` from @/lib/db/tenant, which itself imports
    // @/lib/db/client. This MUST come
    // back non-empty — if it didn't, the BFS below would be broken (not
    // walking src/app, not resolving @/, or not finding transitive edges),
    // and the toEqual([]) assertions in this file would all be passing for
    // the wrong reason rather than because the code is actually clean.
    // (@/lib/db/tenant is itself a DB_CLIENT_ALLOWLIST/boundary member, so
    // this also proves reachesTarget still finds a target that happens to
    // BE a boundary node, rather than the boundary check short-circuiting
    // it away — see reachesTarget's `current === target` check ordering.)
    const reachingTenant = appFilesReaching('@/lib/db/tenant')
    expect(reachingTenant.length).toBeGreaterThan(0)
    // The person page rather than /app: /app was the example until it became a
    // bare redirect to /tree and stopped reaching the wrapper at all, which
    // this control correctly caught. The focus view is the app's most-used
    // screen and reads through withTenant on every request, so it is a
    // sturdier canary.
    expect(reachingTenant).toContain('src/app/(authed)/t/[slug]/person/[id]/page.tsx')
  })

  it('positive control 2 (allowlist actually discriminates): traverses through an unlisted wrapper, stops at a listed one', () => {
    // An allowlist-aware BFS is trivial to make vacuous — stopping
    // expansion too early would make appFilesReaching(...) pass regardless
    // of whether the code is actually clean. This proves reachesTarget's
    // boundary parameter does real work, using a synthetic in-memory graph
    // (no disk I/O, no production files touched) that models exactly the
    // scenario this whole test file exists to catch: a brand-new
    // src/lib helper that isn't on the allowlist, wraps the db client, and
    // gets imported by an app file.
    const graph: Record<string, string[]> = {
      '/fake/app/page.tsx': ['/fake/lib/unsafe-wrapper.ts'],
      '/fake/lib/unsafe-wrapper.ts': ['/fake/lib/db/client.ts'],
      '/fake/lib/db/client.ts': [],
      '/fake/lib/auth/current.ts': ['/fake/lib/db/client.ts'], // a real sanctioned gateway, for contrast
    }
    const getImports = (node: string): string[] => graph[node] ?? []
    const target = '/fake/lib/db/client.ts'

    // unsafe-wrapper.ts is NOT on the (synthetic) allowlist: the walk
    // passes straight through it and finds the client on the other side.
    expect(reachesTarget('/fake/app/page.tsx', target, getImports, new Set())).toBe(true)

    // Put unsafe-wrapper.ts itself on the allowlist: now the walk must
    // stop AT it rather than expanding into its own import of the client —
    // same app file, same target, opposite result, purely because of
    // boundary membership. This is the discriminating assertion: if
    // reachesTarget silently degraded into "stop at everything" (the
    // failure mode this control exists to rule out), this line would still
    // pass but the line above would flip to `false` too and be
    // indistinguishable from a correctly-working implementation only by
    // this exact comparison.
    expect(reachesTarget('/fake/app/page.tsx', target, getImports, new Set(['/fake/lib/unsafe-wrapper.ts']))).toBe(
      false,
    )

    // Sanity: a boundary set containing some OTHER sanctioned file (not on
    // this route at all) must not change the outcome for a route that
    // doesn't go through it — the boundary only suppresses expansion past
    // its own members, it isn't a global "always stop" switch.
    expect(reachesTarget('/fake/app/page.tsx', target, getImports, new Set(['/fake/lib/auth/current.ts']))).toBe(
      true,
    )
  })

  it('enforces the db-client allowlist as data, not a comment', () => {
    const actual = filesImporting('@/lib/db/client').sort()
    expect(actual).toEqual(DB_CLIENT_ALLOWLIST)
  })

  it('catches dynamic imports of the db client from src/app', () => {
    const dynamic = grepAll(/import\(\s*['"]@\/lib\/db\/client['"]\s*\)/, 'src/app')
    expect(dynamic).toEqual([])
  })

  it('catches a transitive path from src/app to the db client', () => {
    const offenders = appFilesReaching('@/lib/db/client')
    expect(offenders).toEqual([])
  })

  // Bonus, cheap given the graph builder above: the repo holds a hard
  // layering invariant that no file under src/lib/db/** imports from
  // src/lib/actions/** (that's precisely why the graph-guard predicates
  // were split into db/queries/graph-guard.ts (pure) and
  // actions/graph-guard.ts (throwing) rather than living in one file).
  // db/queries is meant to be consumed BY src/lib/actions, never the
  // reverse.
  it('holds the layering invariant: src/lib/db/** never imports src/lib/actions/**', () => {
    const dbDir = path.resolve(SRC_DIR, 'lib/db')
    const actionsDir = path.resolve(SRC_DIR, 'lib/actions')
    const dbFiles = listFilesRecursive(dbDir).filter(isSourceFile)
    const offenders = dbFiles.filter((f) =>
      resolvedImportsOf(f).some((imported) => imported === actionsDir || imported.startsWith(actionsDir + path.sep)),
    )
    expect(offenders.map(relFromRoot)).toEqual([])
  })
})

// A page that assembles its own contact read bypasses the visibility filter in
// contactRepo.listForPerson. Same shape as the db/client guard above, including
// the sanity check, so it cannot rot into a tautology.
const CONTACT_IMPORT_RE = /\b(contactMethod|_listForPersonUnfiltered)\b/

describe('import boundary: src/app/ must never read contact_method directly', () => {
  it('finds no direct contact table access across src/app', () => {
    const files = listFilesRecursive(APP_DIR).filter((f) => /\.(ts|tsx)$/.test(f))
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.filter((f) => CONTACT_IMPORT_RE.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => path.relative(APP_DIR, f))).toEqual([])
  })

  it('sanity check: the guard regex actually matches the forbidden patterns', () => {
    expect(CONTACT_IMPORT_RE.test("import { contactMethod } from '@/lib/db/schema'")).toBe(true)
    expect(CONTACT_IMPORT_RE.test('contactRepo._listForPersonUnfiltered(tx, id)')).toBe(true)
    expect(CONTACT_IMPORT_RE.test("import { contactRepo } from '@/lib/db/repos'")).toBe(false)
  })
})
