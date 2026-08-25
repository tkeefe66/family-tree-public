# P1 — Tenant in the URL Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every authed route under `/t/[slug]/…` so the tenant is stated in the request rather than inferred from the user, and add a switcher.

**Architecture:** `soleMembership(userId)` is replaced by `activeMembership(userId, slug)`, which selects on `(user_id, slug)` — unique per `membership_pk` — so the answer is one row or none and there is no fallback to be wrong about. Every route string moves behind `src/lib/paths.ts`, protected by a shrink-only guard shipped green on day one, because 26 of the 105 call sites are `revalidatePath` and fail *silently* rather than 404ing.

**Tech Stack:** Next.js 16 App Router, drizzle-orm, Postgres, vitest (node env, no jsdom).

**Spec:** `docs/superpowers/specs/2026-08-17-p1-tenant-in-the-url-design.md`

## Global Constraints

- **This is not the Next.js you know.** Read the relevant guide in `node_modules/next/dist/docs/` before writing route code. Route params are async in 16 — `{ params }: { params: Promise<{ slug: string }> }`, then `await params`.
- **Never run `drizzle-kit push` or `drizzle-kit introspect`.** This plan adds no migration; if that changes, `npm run db:generate` + `npm run db:migrate` only.
- **`src/app/` may never import `@/lib/db/client`.** `tests/import-boundary.test.ts` enforces this by literal regex *and* import-graph BFS, and asserts the importer list equals `DB_CLIENT_ALLOWLIST` **exactly** — so adding a lib module that reaches the client requires a conscious allowlist edit.
- **Tests:** `npm test` runs everything; a single file is `npx vitest run tests/<name>.test.ts`. There is no component-test harness — no page or `.tsx` gets an automated test. Verify those in the browser.
- **Removal is soft delete.** Not exercised by this plan; do not introduce a `DELETE`.
- **Suite baseline:** ~1012 tests passing before Task 1. Any task that reduces this number without deleting the corresponding test is a regression, not a refactor.

---

### Task 1: `src/lib/paths.ts` — every route string, in one place

**Files:**
- Create: `src/lib/paths.ts`
- Test: `tests/paths.test.ts`

**Interfaces:**
- Consumes: nothing. Pure functions, no imports.
- Produces: `treePath`, `activityPath`, `membersPath`, `invitesPath`, `newPersonPath`, `personPath`, `personDetailsPath`, `personInvitePath`, `marriedNamePath`, `addRelativePath`, `unionPath`, `chooserPath`, `TENANT_ROOT`. Every later task imports from here and writes no route literal.

- [ ] **Step 1: Write the failing test**

```ts
// tests/paths.test.ts
import { describe, it, expect } from 'vitest'
import {
  TENANT_ROOT, treePath, activityPath, membersPath, invitesPath, newPersonPath,
  personPath, personDetailsPath, personInvitePath, marriedNamePath,
  addRelativePath, unionPath, chooserPath,
} from '@/lib/paths'

const S = 'test-family'

describe('tenant-scoped paths', () => {
  it('roots every tenant path at /t/<slug>', () => {
    expect(TENANT_ROOT).toBe('/t')
    for (const p of [
      treePath(S), activityPath(S), membersPath(S), invitesPath(S), newPersonPath(S),
      personPath(S, 'p1'), personDetailsPath(S, 'p1'), personInvitePath(S, 'p1'),
      marriedNamePath(S, 'p1'), addRelativePath(S, 'p1', 'child'), unionPath(S, 'u1'),
    ]) {
      expect(p.startsWith(`/t/${S}/`)).toBe(true)
    }
  })

  it('builds each route shape', () => {
    expect(treePath(S)).toBe('/t/test-family/tree')
    expect(activityPath(S)).toBe('/t/test-family/activity')
    expect(membersPath(S)).toBe('/t/test-family/members')
    expect(invitesPath(S)).toBe('/t/test-family/invites')
    expect(newPersonPath(S)).toBe('/t/test-family/person/new')
    expect(personPath(S, 'p1')).toBe('/t/test-family/person/p1')
    expect(personDetailsPath(S, 'p1')).toBe('/t/test-family/person/p1/details')
    expect(personInvitePath(S, 'p1')).toBe('/t/test-family/person/p1/invite')
    expect(unionPath(S, 'u1')).toBe('/t/test-family/union/u1')
    expect(addRelativePath(S, 'p1', 'child')).toBe('/t/test-family/person/p1/add/child')
  })

  it('appends the optional query params callers actually pass', () => {
    expect(personDetailsPath(S, 'p1', 'contacts'))
      .toBe('/t/test-family/person/p1/details?tab=contacts')
    expect(marriedNamePath(S, 'p1', 'sp1'))
      .toBe('/t/test-family/person/p1/married-name?spouse=sp1')
    expect(marriedNamePath(S, 'p1'))
      .toBe('/t/test-family/person/p1/married-name')
  })

  // The chooser is the one authed page with no tenant: it is where a user with
  // zero or many memberships lands. It must NOT gain a slug segment.
  it('keeps the chooser tenant-less', () => {
    expect(chooserPath()).toBe('/app')
  })

  // Ids and slugs reach these from route params and the database. Encoding is
  // not decoration: an un-encoded value is a path-injection into the tenant's
  // own URL space.
  it('encodes every interpolated segment', () => {
    expect(personPath('a b', 'c/d')).toBe('/t/a%20b/person/c%2Fd')
    expect(addRelativePath(S, 'p1', 'a b')).toBe('/t/test-family/person/p1/add/a%20b')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/paths.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/paths"`

- [ ] **Step 3: Write the implementation**

```ts
// src/lib/paths.ts
/** Every tenant-scoped route string in the app.
 *
 *  Nothing outside this file writes a route literal. That is enforced, not
 *  requested, by tests/route-literals.test.ts — see its header for why.
 *
 *  The rule exists because of revalidatePath. A stale `redirect('/tree')`
 *  404s and someone notices in a minute; a stale `revalidatePath('/tree')`
 *  names a route that no longer exists, throws nothing, and leaves the user
 *  looking at pre-write data that is indistinguishable from a failed save.
 *  There were 26 of those before this module existed. */

export const TENANT_ROOT = '/t'

const seg = (v: string) => encodeURIComponent(v)
const root = (slug: string) => `${TENANT_ROOT}/${seg(slug)}`

export const treePath = (slug: string) => `${root(slug)}/tree`
export const activityPath = (slug: string) => `${root(slug)}/activity`
export const membersPath = (slug: string) => `${root(slug)}/members`
export const invitesPath = (slug: string) => `${root(slug)}/invites`
export const newPersonPath = (slug: string) => `${root(slug)}/person/new`

export const personPath = (slug: string, personId: string) =>
  `${root(slug)}/person/${seg(personId)}`

export const personDetailsPath = (slug: string, personId: string, tab?: string) =>
  `${personPath(slug, personId)}/details${tab ? `?tab=${seg(tab)}` : ''}`

export const personInvitePath = (slug: string, personId: string) =>
  `${personPath(slug, personId)}/invite`

export const marriedNamePath = (slug: string, personId: string, spouseId?: string) =>
  `${personPath(slug, personId)}/married-name${spouseId ? `?spouse=${seg(spouseId)}` : ''}`

export const addRelativePath = (slug: string, personId: string, relation: string) =>
  `${personPath(slug, personId)}/add/${seg(relation)}`

export const unionPath = (slug: string, unionId: string) =>
  `${root(slug)}/union/${seg(unionId)}`

/** The tenant chooser and zero-membership empty state. Deliberately tenant-less. */
export const chooserPath = () => '/app'
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/paths.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add src/lib/paths.ts tests/paths.test.ts
git commit -m "feat(paths): one module for every tenant-scoped route string"
```

---

### Task 2: The route-literal guard, shipped green

Ships in the same commit-pair as Task 1 or it has nothing to point at. The codebase has ~105 violations today; the guard holds every *other* file to the rule immediately and the list only shrinks.

**Files:**
- Create: `tests/route-literals.test.ts`
- Create (throwaway): `scripts/gen-route-baseline.ts`

**Interfaces:**
- Consumes: `src/lib/paths.ts` exists (Task 1) so `ALLOWED` can cite it.
- Produces: `BASELINE` — every later task deletes its own entries from this map. When it empties, Task 10 removes the constant, its filter, and the stale test.

- [ ] **Step 1: Write the guard with an EMPTY baseline, and watch it fail loudly**

```ts
// tests/route-literals.test.ts
/** Guard: route literals retired by the /t/[slug] migration.
 *
 *  Every scanned file is held to RULES. There are two escape maps and they are
 *  NOT the same thing:
 *
 *    ALLOWED  — permanent, sanctioned. Each entry carries the reason.
 *    BASELINE — temporary debt: files the migration has not reached yet.
 *
 *  BASELINE only ever shrinks. Never add a file; never add a rule to a file.
 *  Clean a file's last violation and delete its entry in the SAME commit —
 *  baselineIsNotStale fails otherwise, which is what stops this rotting into a
 *  permanent permission slip.
 *
 *  Endgame (plan Task 10): when BASELINE is empty, delete the constant, its
 *  filter, and baselineIsNotStale in one commit. The rules become absolute. */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const SCAN_DIR = path.resolve(ROOT, 'src')

type Rule = { id: string; pattern: RegExp; why: string }

const RULES: Rule[] = [
  {
    id: 'bare-tenant-route',
    // A quoted string opening with a tenant-scoped top-level segment.
    pattern: /['"`]\/(tree|members|invites|person|union)(\/|\?|['"`])/,
    why: 'Tenant routes live under /t/<slug>/. Build the path with a helper from '
      + 'src/lib/paths.ts — a hand-written literal that misses the slug 404s on a '
      + 'redirect and, worse, silently no-ops on revalidatePath.',
  },
  {
    id: 'bare-activity-route',
    pattern: /['"`]\/app\/activity/,
    why: 'Activity is tenant-scoped and moved to /t/<slug>/activity. Use '
      + 'activityPath(slug) from src/lib/paths.ts.',
  },
]

const ALLOWED: Record<string, string[]> = {
  // The module whose job is to produce these strings.
  'src/lib/paths.ts': ['bare-tenant-route', 'bare-activity-route'],
  // The bare-route redirect stubs are added here by plan Task 8, NOT now.
  // At this point those paths still hold the real pages, full of real
  // violations — exempting them today would hide the very files the
  // migration has to convert. They enter ALLOWED only once they have been
  // reduced to stubs whose entire job is to name the old path.
}

// Migration debt — generated by scripts/gen-route-baseline.ts, shrinks only.
const BASELINE: Record<string, string[]> = {}

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(path.relative(ROOT, full))
    }
  }
  walk(SCAN_DIR)
  return out.sort()
}

/** Blank whole-line and block comments so prose *explaining* the retired
 *  pattern does not trip the guard — migrations write a lot of that prose.
 *  Blanked, not removed, so reported line numbers stay accurate. A trailing
 *  comment on a line of live code is still scanned: that errs toward catching
 *  a violation rather than excusing one. */
function stripComments(src: string): string[] {
  let inBlock = false
  return src.split('\n').map((line) => {
    const t = line.trim()
    if (inBlock) {
      if (t.includes('*/')) inBlock = false
      return ''
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true
      return ''
    }
    if (t.startsWith('//') || t.startsWith('*')) return ''
    return line
  })
}

const FILES = sourceFiles()

function scan(): Record<string, string[]> {
  const hits: Record<string, string[]> = Object.fromEntries(RULES.map((r) => [r.id, []]))
  for (const rel of FILES) {
    const lines = stripComments(readFileSync(path.join(ROOT, rel), 'utf8'))
    for (const rule of RULES) {
      if (ALLOWED[rel]?.includes(rule.id)) continue
      lines.forEach((line, i) => {
        if (rule.pattern.test(line)) hits[rule.id].push(`${rel}:${i + 1}  ${line.trim()}`)
      })
    }
  }
  return hits
}

const FOUND = scan()

describe('route literals', () => {
  // A refactor that renames or moves src/ must not silently turn every rule
  // below into a no-op that passes on zero files.
  it('the guard is armed', () => {
    expect(FILES.length).toBeGreaterThan(100)
  })

  for (const rule of RULES) {
    it(`no violations: ${rule.id}`, () => {
      const hits = FOUND[rule.id].filter(
        (h) => !BASELINE[h.split(':')[0]]?.includes(rule.id),
      )
      expect(hits, `\n${rule.why}\n\n${hits.join('\n')}\n`).toEqual([])
    })
  }

  it('the baseline is not stale', () => {
    const stale: string[] = []
    for (const [rel, ids] of Object.entries(BASELINE)) {
      if (!FILES.includes(rel)) { stale.push(`${rel} — file is gone, delete the entry`); continue }
      for (const id of ids) {
        if (!RULES.some((r) => r.id === id)) stale.push(`${rel} — unknown rule "${id}"`)
        else if (!FOUND[id].some((h) => h.startsWith(`${rel}:`))) {
          stale.push(`${rel} — "${id}" is clean, remove it from BASELINE`)
        }
      }
    }
    expect(stale, `\nThe baseline only shrinks.\n\n${stale.join('\n')}\n`).toEqual([])
  })
})
```

- [ ] **Step 2: Run it and confirm it is red with real violations**

Run: `npx vitest run tests/route-literals.test.ts`
Expected: FAIL — `no violations: bare-tenant-route` lists ~40 files. Read a few lines of the output and confirm they are genuine route literals, not false positives on e.g. a comment. If any hit is a false positive, tighten the regex now, before generating the baseline.

- [ ] **Step 3: Generate the baseline — do not hand-type it**

```ts
// scripts/gen-route-baseline.ts — run once, paste output into BASELINE, delete this file.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const SCAN_DIR = path.resolve(ROOT, 'src')
const RULES = [
  { id: 'bare-tenant-route', pattern: /['"`]\/(tree|members|invites|person|union)(\/|\?|['"`])/ },
  { id: 'bare-activity-route', pattern: /['"`]\/app\/activity/ },
]
const ALLOWED: Record<string, string[]> = {
  'src/lib/paths.ts': ['bare-tenant-route', 'bare-activity-route'],
}

function files(): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name)
      if (e.isDirectory()) walk(f)
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(path.relative(ROOT, f))
    }
  }
  walk(SCAN_DIR)
  return out.sort()
}

function stripComments(src: string): string[] {
  let inBlock = false
  return src.split('\n').map((line) => {
    const t = line.trim()
    if (inBlock) { if (t.includes('*/')) inBlock = false; return '' }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; return '' }
    if (t.startsWith('//') || t.startsWith('*')) return ''
    return line
  })
}

const byFile: Record<string, Set<string>> = {}
for (const rel of files()) {
  const lines = stripComments(readFileSync(path.join(ROOT, rel), 'utf8'))
  for (const rule of RULES) {
    if (ALLOWED[rel]?.includes(rule.id)) continue
    if (lines.some((l) => rule.pattern.test(l))) (byFile[rel] ??= new Set()).add(rule.id)
  }
}
for (const rel of Object.keys(byFile).sort()) {
  console.log(`  '${rel}': [${[...byFile[rel]].sort().map((i) => `'${i}'`).join(', ')}],`)
}
```

Run: `npx tsx scripts/gen-route-baseline.ts`
Paste the output between the braces of `BASELINE`, then delete the script.

- [ ] **Step 4: Run the guard and the whole suite — both green**

Run: `npx vitest run tests/route-literals.test.ts && npm test`
Expected: PASS. The guard is now armed for every file not listed.

- [ ] **Step 5: Commit**

```bash
rm scripts/gen-route-baseline.ts
git add tests/route-literals.test.ts
git commit -m "test(paths): ban bare tenant route literals, baselined at today's violations

Green on day one. Every file not in BASELINE is held to the rule now; the
map only shrinks, and baselineIsNotStale fails if a cleaned file keeps its
entry. 26 of the violations are revalidatePath, which fails silently rather
than 404ing — that asymmetry is why this ships before the migration, not after."
```

---

### Task 3: `activeMembership(userId, slug)`

**Files:**
- Modify: `src/lib/auth/current.ts` (add beside `soleMembership`; it is deleted in Task 10)
- Test: `tests/current.test.ts`

**Interfaces:**
- Consumes: `Membership` type already exported from `current.ts`.
- Produces: `activeMembership(userId: string, slug: string): Promise<Membership | null>`. Task 4 calls it from every page and from `context.ts`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/current.test.ts`:

```ts
import { activeMembership } from '@/lib/auth/current'

describe('activeMembership', () => {
  it('returns the membership matching the slug', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    const m = await activeMembership(userId, 'test-family')
    expect(m?.tenantId).toBe(tenantId)
    expect(m?.role).toBe('CURATOR')
    expect(m?.slug).toBe('test-family')
  })

  it('returns null for a tree the user is not in — never another tree', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    // The user IS in test-family. Asking for other-family must not fall back to it.
    expect(await activeMembership(userId, 'other-family')).toBeNull()
    expect(other.rows[0].id).toBeTruthy()
  })

  it('returns null for an unknown slug', async () => {
    expect(await activeMembership(userId, 'no-such-tree')).toBeNull()
  })

  // Two memberships is the state this whole change exists to make representable.
  // soleMembership raises here; activeMembership answers.
  it('disambiguates a user who holds two memberships', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [other.rows[0].id, userId])

    expect((await activeMembership(userId, 'test-family'))?.role).toBe('CURATOR')
    expect((await activeMembership(userId, 'other-family'))?.role).toBe('MEMBER')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/current.test.ts`
Expected: FAIL — `activeMembership is not a function`

- [ ] **Step 3: Implement**

In `src/lib/auth/current.ts`, after `membershipsFor`:

```ts
/** The user's membership in ONE named tree, or null.
 *
 *  This replaces soleMembership (deleted in the same change that finishes the
 *  route move). The difference is not ergonomic. soleMembership answered "which
 *  tree is this user in?", a question with no correct answer once anyone holds
 *  two — so it had to raise. This answers "is this user in THAT tree?", which
 *  always has one, because membership_pk is unique on (tenant_id, user_id) and
 *  tenant.slug is unique.
 *
 *  Null, never a fallback to another tree: a user who mistypes a slug or follows
 *  a link to a tree they have left gets a 404 from the caller. Silently rehoming
 *  them is the exact bug the URL move exists to delete.
 *
 *  The expires_at predicate is for the admin panel's break-glass grants, which
 *  land in this table. It costs nothing today and this is one of the readers
 *  that must not lack it — see 2026-08-17-admin-panel-design.md §6. */
export async function activeMembership(userId: string, slug: string): Promise<Membership | null> {
  const rows = await db
    .select({
      tenantId: membership.tenantId,
      tenantName: tenant.name,
      slug: tenant.slug,
      role: membership.role,
      linkedPersonId: membership.linkedPersonId,
    })
    .from(membership)
    .innerJoin(tenant, eq(membership.tenantId, tenant.id))
    .where(and(eq(membership.userId, userId), eq(tenant.slug, slug)))
  return rows[0] ?? null
}
```

Add `and` to the existing `drizzle-orm` import at the top of the file.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/current.test.ts`
Expected: PASS — all four new tests, and every pre-existing `soleMembership` test still green.

- [ ] **Step 5: Commit**

```bash
git add src/lib/auth/current.ts tests/current.test.ts
git commit -m "feat(auth): activeMembership(userId, slug) — one row or none, no fallback"
```

---

### Task 4: Move the route tree under `/t/[slug]/`

The structural core. The app is broken between Step 2 and Step 6 — that is expected; do not commit mid-way.

**Files:**
- Move: everything under `src/app/(authed)/` **except** `app/page.tsx`, `account/`, `authed.module.css`, `layout.tsx` → `src/app/(authed)/t/[slug]/`
- Move: `src/app/(authed)/app/activity/` → `src/app/(authed)/t/[slug]/activity/`
- Modify: `src/app/(authed)/layout.tsx`, `src/lib/actions/context.ts`, `tests/tenant-slug.test.ts`
- Modify: the 12 page components that call `soleMembership`

**Interfaces:**
- Consumes: `activeMembership` (Task 3), `paths.ts` (Task 1).
- Produces: every page receives `params: Promise<{ slug: string }>`. `MemberCtx` gains nothing — `context.ts` resolves the slug from the action's own argument, see Step 5.

- [ ] **Step 1: Move the directories with `git mv` so history follows**

```bash
cd "$(git rev-parse --show-toplevel)"
mkdir -p "src/app/(authed)/t/[slug]"
for d in tree person union members invites _components; do
  git mv "src/app/(authed)/$d" "src/app/(authed)/t/[slug]/$d"
done
git mv "src/app/(authed)/app/activity" "src/app/(authed)/t/[slug]/activity"
```

`app/page.tsx` (the chooser), `account/`, `layout.tsx` and `authed.module.css` stay put.

- [ ] **Step 2: Give every moved page the slug param**

For each of the 12 page files under `src/app/(authed)/t/[slug]/`, change the props type and resolve the membership. The shape, using `tree/page.tsx` as the worked example — apply the identical transformation to the other eleven:

```tsx
// BEFORE
export default async function TreePage() {
  const user = await requireUser()
  const first = await soleMembership(user.id)
  if (!first) redirect('/app')

// AFTER
import { notFound } from 'next/navigation'
import { activeMembership } from '@/lib/auth/current'

export default async function TreePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const user = await requireUser()
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()
```

`notFound()`, not `redirect(chooserPath())`. A user asking for a tree they are not in must be told it does not exist for them, not bounced somewhere they did not ask for.

Pages already nested under `[id]` receive both params: `params: Promise<{ slug: string; id: string }>`.

The twelve, with their current `soleMembership` line for orientation:
`t/[slug]/tree/page.tsx:39`, `t/[slug]/activity/page.tsx:24`, `t/[slug]/person/new/page.tsx:33`, `t/[slug]/person/[id]/page.tsx:39`, `t/[slug]/person/[id]/details/page.tsx:47`, `t/[slug]/person/[id]/married-name/page.tsx:27`, `t/[slug]/person/[id]/invite/page.tsx:20`, `t/[slug]/person/[id]/add/[relation]/page.tsx:78`, `t/[slug]/union/[id]/page.tsx:20`, `t/[slug]/members/page.tsx:14`, `t/[slug]/invites/page.tsx:64`, plus `t/[slug]/person/new/gate.ts` if it resolves membership.

- [ ] **Step 3: Update the layout**

`src/app/(authed)/layout.tsx` wraps both the tenant-less chooser and the tenant routes, so it can no longer resolve a tenant. Strip the membership lookup and the nav to a shell:

```tsx
export default async function AuthedLayout({ children }: { children: ReactNode }) {
  await requireUser()
  return (
    <div className={styles.shell}>
      <main className={styles.main}>{children}</main>
    </div>
  )
}
```

The tenant header and nav move to a new `src/app/(authed)/t/[slug]/layout.tsx`, which *can* resolve one:

```tsx
import type { ReactNode } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { Button } from '@/app/ui/Button'
import { treePath, activityPath, membersPath, invitesPath } from '@/lib/paths'
import styles from '../../authed.module.css'

export default async function TenantLayout(
  { children, params }: { children: ReactNode; params: Promise<{ slug: string }> },
) {
  const { slug } = await params
  const user = await requireUser()
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  // Activity is the tree's audit log with an Undo beside it — a curator's tool.
  // Hiding the link is only tidiness; the route refuses the role itself,
  // because a nav that omits a link is not a guard.
  const isCurator = membership.role === 'CURATOR'

  return (
    <>
      <header className={styles.header}>
        <span className={styles.tenantName}>{membership.tenantName}</span>
        <nav className={styles.nav}>
          <Link href={treePath(slug)}>Tree</Link>
          {isCurator && <Link href={activityPath(slug)}>Activity</Link>}
          <Link href={membersPath(slug)}>Members</Link>
          <Link href={invitesPath(slug)}>Invites</Link>
          <Link href="/account">Account</Link>
        </nav>
        <form action="/api/auth/signout" method="POST" className={styles.signOutForm}>
          <Button type="submit" variant="quiet">Sign out</Button>
        </form>
      </header>
      {children}
    </>
  )
}
```

- [ ] **Step 4: Point the server actions at the slug**

`src/lib/actions/context.ts` resolves the tenant from the session today. Actions are called from pages that already know their slug, so the slug becomes an argument rather than an inference. Change `_requireMemberForToken` and its callers:

```ts
export async function _requireMemberForToken(token: string, slug: string): Promise<MemberCtx> {
  const result = await getSessionUser(token)
  if (!result) throw new ActionError('Please sign in again')

  // activeMembership, not soleMembership: the caller names the tree, so there is
  // no "which one?" to guess at and no oldest-membership fallback to be wrong.
  const primary = await activeMembership(result.user.id, slug)
  if (!primary) throw new ActionError('You are not a member of that family tree')

  return {
    user: result.user,
    tenantId: primary.tenantId,
    role: primary.role,
    linkedPersonId: primary.linkedPersonId,
  }
}

export async function requireMemberAction(slug: string): Promise<MemberCtx> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) redirect('/login')
  return _requireMemberForToken(token, slug)
}

export async function runInTenant<T>(
  slug: string,
  fn: (tx: TenantTx, ctx: MemberCtx) => Promise<T>,
): Promise<T> {
  const ctx = await requireMemberAction(slug)
  return withTenant(ctx.tenantId, (tx) => fn(tx, ctx))
}
```

Every `'use server'` wrapper in `src/app/(authed)/t/[slug]/**/_components/actions.ts` gains a `slug` parameter, passed from the form/component that invokes it. `_runInTenantForToken` takes the slug the same way.

- [ ] **Step 5: Update the slug drift guard**

`tests/tenant-slug.test.ts` walks `src/app` top-level dirs and `(authed)` children. After the move, `(authed)` has one child — `t` — so the guard silently stops checking anything. Repoint the second walk:

```ts
    // plus the ones inside (authed)/t/[slug], which is where tenant routes live
    // after the /t/<slug> move. Walking (authed) itself would now find only `t`
    // and the guard would pass while checking nothing.
    const authedDir = join(appDir, '(authed)/t/[slug]')
```

- [ ] **Step 6: Typecheck, then run the whole suite**

Run: `npx tsc --noEmit && npm test`
Expected: PASS. `tests/import-boundary.test.ts` and `tests/tenant-slug.test.ts` are the two most likely to catch a mistake here — the first if a moved file's `@/` import broke, the second if the walk was repointed wrongly.

- [ ] **Step 7: Verify in the browser — the suite cannot see pages**

Run: `npm run dev`, then visit `/t/<your-slug>/tree`. Confirm the tree renders, the header names the tree, and `/t/no-such-tree/tree` 404s.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "refactor(routes): move every tenant route under /t/[slug]

The tenant is now stated in the request rather than inferred from the user.
activeMembership selects on (user_id, slug) — unique per membership_pk — so
the answer is one row or none, and a tree you are not in 404s instead of
silently rehoming you. Repoints the slug drift guard, which would otherwise
have walked (authed) and found only \`t\`."
```

---

### Task 5: Convert the tree and person-card links

**Files:**
- Modify: `src/app/(authed)/t/[slug]/tree/page.tsx`, `t/[slug]/_components/TreeChart.tsx`, `t/[slug]/_components/TreeExplorer.tsx`, `t/[slug]/person/[id]/page.tsx`
- Modify: `tests/route-literals.test.ts` (delete these files' BASELINE entries)

**Interfaces:**
- Consumes: `paths.ts` (Task 1), the slug from `params` (Task 4).
- Produces: nothing new.

- [ ] **Step 1: Thread the slug into the client components**

`TreeChart` and `TreeExplorer` are client components and cannot read route params. Pass the slug as a prop from the page that renders them: `<TreeExplorer slug={slug} … />`, and add `slug: string` to their props types.

- [ ] **Step 2: Replace every literal with a helper**

In these four files, replace each occurrence:

| Literal | Replacement |
|---|---|
| `` `/person/${card.id}` `` | `personPath(slug, card.id)` |
| `` `/person/${focus.id}/details` `` | `personDetailsPath(slug, focus.id)` |
| `` `/person/${focus.id}/invite` `` | `personInvitePath(slug, focus.id)` |
| `` `/person/${focus.id}/add/${r.slug}` `` | `addRelativePath(slug, focus.id, r.slug)` |
| `` `/person/${focus.id}/married-name?spouse=${addedPerson.id}` `` | `marriedNamePath(slug, focus.id, addedPerson.id)` |
| `` `/union/${u.unionId}` `` | `unionPath(slug, u.unionId)` |
| `'/tree'` | `treePath(slug)` |

- [ ] **Step 3: Delete these files' BASELINE entries**

Remove the four entries from `BASELINE` in `tests/route-literals.test.ts`.

- [ ] **Step 4: Run the guard and the suite**

Run: `npx vitest run tests/route-literals.test.ts && npm test`
Expected: PASS. If `the baseline is not stale` fails naming one of these files, the entry was deleted but a literal remains — read the failure, it prints the line.

- [ ] **Step 5: Verify in the browser and commit**

Click from the tree into a person, into details, into add-relative, and back. Then:

```bash
git add -A
git commit -m "refactor(paths): tree and person-card links go through paths.ts"
```

---

### Task 6: Convert the details actions — the 26 `revalidatePath` calls

The silent-failure task. Nothing here 404s if it is wrong; the page just shows stale data.

**Files:**
- Modify: `src/app/(authed)/t/[slug]/person/[id]/details/_components/actions.ts` (has the local `detailsPath` at :39 and 9+ `revalidatePath` calls), and the sibling `actions.ts` under `person/[id]/married-name/_components/`, `person/[id]/invite/_components/`, `person/[id]/add/[relation]/_components/`, `union/[id]/_components/`, `person/new/actions.ts`, `_components/undo-actions.ts`
- Modify: `tests/route-literals.test.ts`

**Interfaces:**
- Consumes: `paths.ts`, and the `slug` parameter each action gained in Task 4 Step 4.
- Produces: nothing new.

- [ ] **Step 1: Delete the local `detailsPath` helper**

`actions.ts:39` defines its own `detailsPath(personId)`. Delete it and import `personDetailsPath` from `@/lib/paths` — one definition, not two that can drift.

- [ ] **Step 2: Convert every `revalidatePath` and `redirect`**

Each action already receives `slug`. Apply:

| Literal | Replacement |
|---|---|
| `revalidatePath(detailsPath(personId))` | `revalidatePath(personDetailsPath(slug, personId))` |
| `` revalidatePath(`/person/${personId}`) `` | `revalidatePath(personPath(slug, personId))` |
| `revalidatePath('/tree')` | `revalidatePath(treePath(slug))` |
| `` redirect(`/person/${result.data.personId}`) `` | `redirect(personPath(slug, result.data.personId))` |
| `` redirect(`/union/${unionId}`) `` | `redirect(unionPath(slug, unionId))` |

Work file by file. `grep -c revalidatePath <file>` before and after must match — a dropped call is a stale page, not an error.

- [ ] **Step 3: Delete these files' BASELINE entries and run the guard**

Run: `npx vitest run tests/route-literals.test.ts && npm test`
Expected: PASS

- [ ] **Step 4: Verify the invalidation actually works — this is the point of the task**

Run `npm run dev`. Open a person's details, add a fact, and confirm **without reloading** that the new fact appears. Then go back to the tree and confirm any name change is reflected there too. A wrong `revalidatePath` shows up here and nowhere else.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(paths): every revalidatePath target comes from paths.ts

These are the 26 that fail silently — a stale target names a route that no
longer exists, throws nothing, and leaves the user looking at pre-write data."
```

---

### Task 7: Convert the remaining links — invites, members, union, activity

**Files:**
- Modify: `t/[slug]/invites/page.tsx`, `t/[slug]/invites/_components/*.tsx`, `t/[slug]/members/page.tsx`, `t/[slug]/members/_components/*.tsx`, `t/[slug]/union/[id]/page.tsx`, `t/[slug]/activity/page.tsx`, `t/[slug]/person/new/page.tsx`, `t/[slug]/person/[id]/details/_components/TabBar.tsx`
- Modify: `tests/route-literals.test.ts`

**Interfaces:**
- Consumes: `paths.ts`, slug from params or props.
- Produces: nothing new.

- [ ] **Step 1: Replace the literals**

| Literal | Replacement |
|---|---|
| `'/members'` | `membersPath(slug)` |
| `'/invites'` | `invitesPath(slug)` |
| `'/app/activity'` | `activityPath(slug)` |
| `` `/person/${personId}/details?tab=${key}` `` | `personDetailsPath(slug, personId, key)` |
| `back="/tree"` (PageHeader) | `back={treePath(slug)}` |

`TabBar.tsx` is a client component — pass `slug` as a prop from `details/page.tsx`.

- [ ] **Step 2: Delete these files' BASELINE entries**

- [ ] **Step 3: Run the guard and the suite**

Run: `npx vitest run tests/route-literals.test.ts && npm test`
Expected: PASS

- [ ] **Step 4: Confirm the baseline is now empty**

Run: `grep -A2 'const BASELINE' tests/route-literals.test.ts`
Expected: `const BASELINE: Record<string, string[]> = {}` — if anything remains, a file was missed; the guard names it.

- [ ] **Step 5: Verify in the browser and commit**

Visit Members, Invites, Activity, and a person's details tabs. Then:

```bash
git add -A
git commit -m "refactor(paths): invites, members, union and activity links"
```

---

### Task 8: Bare-route redirects for URLs already in the wild

**Files:**
- Create: `src/app/(authed)/tree/page.tsx`, `src/app/(authed)/members/page.tsx`, `src/app/(authed)/invites/page.tsx`, `src/app/(authed)/person/[id]/page.tsx`, `src/app/(authed)/union/[id]/page.tsx`
- Test: `tests/bare-route-redirect.test.ts`

**Interfaces:**
- Consumes: `membershipsFor` (existing), `paths.ts`.
- Produces: `resolveBareRoute(userId, build)` in `src/lib/bare-routes.ts` — pure enough to test without rendering a page.

- [ ] **Step 1: Write the failing test**

```ts
// tests/bare-route-redirect.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { resolveBareRoute } from '@/lib/bare-routes'
import { treePath } from '@/lib/paths'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('b@example.com', 'B') RETURNING id`)
  userId = u.rows[0].id
  const t = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Test Family', 'test-family') RETURNING id`)
  tenantId = t.rows[0].id
})

describe('resolveBareRoute', () => {
  it('sends a user with one membership to that tree', async () => {
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    expect(await resolveBareRoute(userId, treePath)).toBe('/t/test-family/tree')
  })

  it('sends a user with no memberships to the chooser', async () => {
    expect(await resolveBareRoute(userId, treePath)).toBe('/app')
  })

  // Carries the intended destination so the choice lands where the user was going,
  // rather than dumping them on the tree of whichever tree they pick.
  it('sends a user with two memberships to the chooser, carrying the destination', async () => {
    const other = await adminQuery(
      `INSERT INTO tenant (name, slug) VALUES ('Other', 'other-family') RETURNING id`)
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')`,
      [tenantId, userId])
    await adminQuery(
      `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [other.rows[0].id, userId])
    expect(await resolveBareRoute(userId, treePath)).toBe('/app?next=tree')
  })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/bare-route-redirect.test.ts`
Expected: FAIL — cannot resolve `@/lib/bare-routes`

- [ ] **Step 3: Implement**

```ts
// src/lib/bare-routes.ts
import { membershipsFor } from '@/lib/auth/current'
import { chooserPath } from '@/lib/paths'

/** Where a pre-/t/<slug> URL should send this user.
 *
 *  These stubs are a migration affordance with an expiry, not API. /tree and
 *  friends are in browser histories and in sent email; they keep working until
 *  those have aged out. Delete them — and this module — once they have.
 *
 *  `build` is the paths.ts helper for the destination, so the caller says where
 *  it meant rather than this module knowing every route. */
export async function resolveBareRoute(
  userId: string,
  build: (slug: string) => string,
): Promise<string> {
  const memberships = await membershipsFor(userId)
  if (memberships.length === 1) return build(memberships[0].slug)
  if (memberships.length === 0) return chooserPath()
  // Many: the user chooses, and the chooser forwards to the same destination.
  // `next` is a route NAME, never a path — an attacker-supplied path here would
  // be an open redirect.
  const name = build('x').split('/').slice(3).join('/')
  return `${chooserPath()}?next=${encodeURIComponent(name)}`
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/bare-route-redirect.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Add the stub pages**

```tsx
// src/app/(authed)/tree/page.tsx  — and the same shape for members/ and invites/
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { treePath } from '@/lib/paths'

/** Pre-/t/<slug> URL. Migration affordance — see src/lib/bare-routes.ts.
 *  Safe to delete once old links have aged out of histories and inboxes. */
export default async function BareTreePage() {
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, treePath))
}
```

`/person/[id]` and `/union/[id]` carry an id, so their stubs bind it and pass a
closure — the `build` parameter exists exactly so the caller says where it meant:

```tsx
// src/app/(authed)/person/[id]/page.tsx
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/current'
import { resolveBareRoute } from '@/lib/bare-routes'
import { personPath } from '@/lib/paths'

export default async function BarePersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireUser()
  redirect(await resolveBareRoute(user.id, (slug) => personPath(slug, id)))
}
```

Note what this does to the many-memberships case: `resolveBareRoute` derives its
`next` hint from the built path, and `personPath('x', id)` yields `person/<id>`,
which the chooser's allowlist (Task 9 Step 3) does not accept — so it falls back
to the tree. That is the right outcome: a person id means nothing in a tree the
user picks from a list, and forwarding it would 404 or, worse, land on a
different tenant's person with the same id shape. Do not "fix" it by widening
the allowlist.

Now add these files to the guard's `ALLOWED` map in `tests/route-literals.test.ts`, with the reason — naming the old path is their entire job, and they were deliberately left out of `ALLOWED` in Task 2 while those paths still held the real pages:

```ts
  // Bare-route redirect stubs: naming the old path is their whole purpose.
  // Delete these entries when the stubs are deleted (see src/lib/bare-routes.ts).
  'src/app/(authed)/tree/page.tsx': ['bare-tenant-route'],
  'src/app/(authed)/members/page.tsx': ['bare-tenant-route'],
  'src/app/(authed)/invites/page.tsx': ['bare-tenant-route'],
  'src/app/(authed)/person/[id]/page.tsx': ['bare-tenant-route'],
  'src/app/(authed)/union/[id]/page.tsx': ['bare-tenant-route'],
```

- [ ] **Step 6: Run the suite, verify in the browser, commit**

Run: `npm test`, then visit `/tree` and confirm it lands on `/t/<slug>/tree`.

```bash
git add -A
git commit -m "feat(routes): forward pre-/t/<slug> URLs instead of 404ing them"
```

---

### Task 9: The switcher, and the chooser page

**Files:**
- Create: `src/app/(authed)/t/[slug]/_components/TreeSwitcher.tsx`
- Modify: `src/app/(authed)/t/[slug]/layout.tsx`, `src/app/(authed)/app/page.tsx`

**Interfaces:**
- Consumes: `membershipsFor`, `paths.ts`, `resolveBareRoute`'s `next` param convention.
- Produces: nothing later tasks use.

- [ ] **Step 1: Build the switcher as links, not state**

```tsx
// src/app/(authed)/t/[slug]/_components/TreeSwitcher.tsx
import Link from 'next/link'
import type { Membership } from '@/lib/auth/current'
import { treePath } from '@/lib/paths'

/** A list of links. Deliberately not a state change: no cookie, no session
 *  column, nothing that can go stale or disagree with the URL. Two tabs on two
 *  trees is fine, and is what putting the tenant in the path buys.
 *
 *  A break-glass grant (see the admin panel spec) appears here as an ordinary
 *  entry with its expiry shown. Nothing here is admin-aware. */
export function TreeSwitcher(
  { memberships, current }: { memberships: Membership[]; current: string },
) {
  // One choice is not a choice. Render the name, as before.
  if (memberships.length < 2) return null

  return (
    <nav aria-label="Switch family tree">
      <ul>
        {memberships.map((m) => (
          <li key={m.tenantId}>
            {m.slug === current
              ? <span aria-current="page">{m.tenantName}</span>
              : <Link href={treePath(m.slug)}>{m.tenantName}</Link>}
          </li>
        ))}
      </ul>
    </nav>
  )
}
```

- [ ] **Step 2: Render it in the tenant layout**

In `t/[slug]/layout.tsx`, fetch `membershipsFor(user.id)` and replace the bare `<span className={styles.tenantName}>` with:

```tsx
{memberships.length < 2
  ? <span className={styles.tenantName}>{membership.tenantName}</span>
  : <TreeSwitcher memberships={memberships} current={slug} />}
```

- [ ] **Step 3: Make `/app` the chooser**

`src/app/(authed)/app/page.tsx` currently resolves a single membership. It becomes the three-way landing:

```tsx
export default async function AppPage(
  { searchParams }: { searchParams: Promise<{ next?: string }> },
) {
  const { next } = await searchParams
  const user = await requireUser()
  const memberships = await membershipsFor(user.id)

  if (memberships.length === 1) redirect(treePath(memberships[0].slug))
  if (memberships.length === 0) return <EmptyState />

  // `next` is a route name from resolveBareRoute, never a path — appended to a
  // slug we control. Anything unexpected falls back to the tree.
  const suffix = next === 'members' || next === 'invites' ? next : 'tree'
  return (
    <ul>
      {memberships.map((m) => (
        <li key={m.tenantId}>
          <Link href={`/t/${encodeURIComponent(m.slug)}/${suffix}`}>{m.tenantName}</Link>
        </li>
      ))}
    </ul>
  )
}
```

Keep the existing `EmptyState` for the zero case — it is already the deliberate "not in a tree yet" render.

- [ ] **Step 4: Run the suite and verify in the browser**

Run: `npm test`

Browser check needs two memberships. Create a second tree and join yourself:

```bash
npx tsx scripts/create-tree.ts --name "Second Family" --slug second-family --owner-email "$(git config user.email)"
```

Then confirm: the switcher appears, both trees are listed, switching changes the header and the tree, and `/tree` now sends you to `/app` rather than guessing.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(switcher): list the user's trees as links, and make /app the chooser"
```

---

### Task 10: Delete the fallback

The point of the change. Until this lands, the old resolution path is still exported and still reachable.

**Files:**
- Modify: `src/lib/auth/current.ts`, `tests/current.test.ts`, `tests/route-literals.test.ts`
- Modify: any remaining importer the typecheck names

**Interfaces:**
- Consumes: everything above.
- Produces: a codebase with one tenant-resolution function for members.

- [ ] **Step 1: Confirm nothing still calls it**

Run: `grep -rn "soleMembership\|AmbiguousTenantError" src/ tests/ scripts/`
Expected: only the definitions in `current.ts` and the tests that cover them. If a `src/` caller remains, convert it before continuing.

- [ ] **Step 2: Delete `soleMembership` and `AmbiguousTenantError`**

Remove both from `src/lib/auth/current.ts`, including the long comment block explaining the two-membership raise — the condition it describes is no longer reachable. Delete their tests from `tests/current.test.ts`.

- [ ] **Step 3: Retire the baseline, keep the rules**

In `tests/route-literals.test.ts`: delete the `BASELINE` constant, the `.filter(…)` that consults it in the per-rule test, and the whole `the baseline is not stale` test. Leave the header comment, amended:

```
 *  BASELINE existed here during the /t/<slug> migration and covered ~40 files;
 *  it reached zero and was removed. The rules below are now absolute.
```

Do not leave `BASELINE = {}` in place — an empty baseline is an invitation to re-add to it.

- [ ] **Step 4: Run everything**

Run: `npx tsc --noEmit && npm test && npm run lint`
Expected: PASS, with the suite count at or above its pre-Task-1 baseline minus the deleted `soleMembership` tests.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(auth): delete soleMembership and AmbiguousTenantError

The raise existed because memberships[0] had no correct answer once anyone
held two. With the slug in the path the question is 'is this user in THAT
tree?', which always has one. Retires the route-literal baseline too — it
reached zero, so the rules are absolute now."
```

---

## Post-plan verification

- [ ] `npm test` — full suite, at or above ~1012
- [ ] `npx tsc --noEmit` — clean
- [ ] `npm run lint` — clean
- [ ] `grep -rn "soleMembership" src/` — no hits
- [ ] `grep -n "BASELINE" tests/route-literals.test.ts` — no hits
- [ ] Browser, two memberships: switch trees; deep-link into a tree you are not in (404, not a redirect); follow `/tree` (forwards); edit a fact and see it appear without a reload
- [ ] Record the browser run in `docs/QA-*.md` in the existing numbered format, with the date
