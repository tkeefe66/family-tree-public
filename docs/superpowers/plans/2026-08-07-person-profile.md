# Person Profile Implementation Plan (Plan A)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the person form capture what people actually know — richer gender, birthplace, marriage dates and places, marital status, maiden names — and make adding a whole family a chain of single clicks instead of a hunt.

**Architecture:** Almost all of this already exists in the schema and has no UI. Birth is an `event` on a `PERSON`; marriage is an `event` on a `UNION`; both carry `place_id` and the full fuzzy-date column set. `name_type` already has `BIRTH` and `MARRIED`, so maiden names are a guided path through existing structure. Only two things are genuinely new: three added values on the gender enum, and one nullable `marital_status_override` column. Marital status is otherwise **derived**, so it cannot drift out of step with the tree.

**Tech Stack:** Next.js 16.3 (App Router; `proxy.ts`, not `middleware.ts`), Drizzle 0.45.2, Postgres with RLS, vitest, TypeScript.

Design spec: `docs/superpowers/specs/2026-08-07-person-profile-design.md`.

## Global Constraints

- **Zero `any` anywhere.** Type assertions are the sanctioned escape.
- **Soft delete only.** `app_rw` has no DELETE grant.
- **`revision` is append-only** and rejects UPDATE even for the owner.
- **Every client-supplied id is verified through a tenant-scoped read BEFORE any insert/update.** FK checks bypass RLS, so the guard read is the boundary.
- **No direct db access from `src/app/**`** — enforced by `tests/import-boundary.test.ts`, whose `DB_CLIENT_ALLOWLIST` is a sorted array compared with `toEqual`.
- **Never `Promise.all` two queries sharing one `tx`.** Sequential awaits only.
- **Postgres `now()` is frozen per transaction.**
- **Never use drizzle's raw `jsonb`** — use `jsonbValue` (`src/lib/db/schema.ts`).
- **Capture-first:** empty input creates *nothing*, never an `UNKNOWN` placeholder row. Only a first name is ever required.
- **Value exports crossing the `'use client'` boundary fail SILENTLY** — `undefined` at runtime, invisible to `tsc`, `npm run build` and every test. Client components import **types** only from server modules.
- Read `node_modules/next/dist/docs/` before writing framework code — this Next differs from training data.
- Verification for every task: `npm test`, `npx tsc --noEmit`, `npm run lint` (0 errors; 1 known pre-existing warning in `tests/rls-isolation.test.ts`), and `npm run build` for UI tasks. Baseline at plan start: **44 files / 435 tests**.

## File Structure

| File | Responsibility |
|---|---|
| `src/lib/db/schema.ts` (modify) | widen `sexEnum`; add `maritalStatusEnum` + `person.maritalStatusOverride` |
| `drizzle/0007_gender_values.sql`, `0008_marital_status.sql` | two migrations, kept apart on purpose |
| `src/lib/gedcom/export.ts` (modify) | explicit SEX mapping instead of raw passthrough |
| `src/lib/domain/marital-status.ts` (create) | pure derivation — no db, no io |
| `src/lib/actions/person.ts` (modify) | birthplace on create; marital-status override action |
| `src/lib/actions/family.ts` (modify) | marriage/divorce events on unions |
| `src/lib/db/queries/profile.ts` (modify) | surface union events, names, derived status |
| `src/app/ui/DateField.tsx` (modify) | calendar assist writing into the text field |
| `src/app/(authed)/person/**` (modify) | labels, new fields, chaining banner, née display |

---

### Task 1: Widen gender, and stop GEDCOM lying about it

**Files:**
- Modify: `src/lib/db/schema.ts` (`sexEnum`, ~line 46)
- Create: `drizzle/0007_gender_values.sql`
- Modify: `src/lib/gedcom/export.ts:108`
- Test: `tests/gender-export.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `sexEnum` values `'M' | 'F' | 'NONBINARY' | 'OTHER' | 'UNDISCLOSED' | 'U'`; `gedcomSex(value): 'M' | 'F' | 'U'` exported from `src/lib/gedcom/export.ts`.

- [x] **Step 1: Write the failing test**

```ts
// tests/gender-export.test.ts
import { describe, it, expect } from 'vitest'
import { gedcomSex } from '@/lib/gedcom/export'

describe('gedcomSex', () => {
  // GEDCOM's SEX tag admits only M/F/U. Emitting anything else produces a file
  // other genealogy tools misread, so non-binary values map to U — lossy, but
  // honest. This mapping is the one place that can silently corrupt an export,
  // so every value gets its own case rather than a representative sample.
  it('passes M and F through unchanged', () => {
    expect(gedcomSex('M')).toBe('M')
    expect(gedcomSex('F')).toBe('F')
  })

  it('maps every non-binary value to U', () => {
    expect(gedcomSex('NONBINARY')).toBe('U')
    expect(gedcomSex('OTHER')).toBe('U')
    expect(gedcomSex('UNDISCLOSED')).toBe('U')
    expect(gedcomSex('U')).toBe('U')
  })

  it('never emits a value outside the GEDCOM set', () => {
    const all = ['M', 'F', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U'] as const
    for (const v of all) expect(['M', 'F', 'U']).toContain(gedcomSex(v))
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/gender-export.test.ts`
Expected: FAIL — `gedcomSex` is not exported.

- [x] **Step 3: Widen the enum**

```ts
// src/lib/db/schema.ts — replace the existing sexEnum
// Named sex_at_birth for historical reasons; it now holds gender. Renaming the
// column and type would touch schema, repos, queries, actions, GEDCOM,
// fixtures and a wide spread of tests for naming clarity alone — logged as
// deferred debt in the design spec rather than bundled into feature work.
export const sexEnum = pgEnum('sex_at_birth', [
  'M', 'F', 'NONBINARY', 'OTHER', 'UNDISCLOSED', 'U',
])
```

- [x] **Step 4: Write the migration by hand**

Run `npm run db:generate` and **read what it produces**. Drizzle may emit an enum recreation rather than `ADD VALUE`; if it does, discard it and hand-write `drizzle/0007_gender_values.sql`:

```sql
-- Widen the gender enum in place. ALTER TYPE ... ADD VALUE cannot have its new
-- value USED in the same transaction, and drizzle wraps each migration in one —
-- so this file adds values and does nothing else. No backfill, no inserts.
-- IF NOT EXISTS so it applies cleanly however many times it runs.
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'NONBINARY';--> statement-breakpoint
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'OTHER';--> statement-breakpoint
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'UNDISCLOSED';
```

Rename the generated file to `0007_gender_values.sql` and set the matching `tag` in `drizzle/meta/_journal.json`. A tag/filename mismatch means the migration silently never runs.

- [x] **Step 5: Map on export**

```ts
// src/lib/gedcom/export.ts
import type { Person } from '@/lib/db/schema'

/** GEDCOM's SEX tag admits only M/F/U. Anything else must collapse to U rather
 * than emit a non-standard value other tools would misread. Lossy by
 * necessity: GEDCOM 5.5.1 has no representation for the others. */
export function gedcomSex(value: Person['sexAtBirth']): 'M' | 'F' | 'U' {
  return value === 'M' || value === 'F' ? value : 'U'
}
```

Then change line 108 from `line(out, 1, 'SEX', p.sexAtBirth)` to `line(out, 1, 'SEX', gedcomSex(p.sexAtBirth))`.

- [x] **Step 6: Run the tests**

Run: `npm test -- tests/gender-export.test.ts tests/gedcom-export.test.ts tests/gedcom-roundtrip.test.ts`
Expected: PASS. The existing GEDCOM tests must still pass — if a round-trip test asserts sex survives, note that non-binary values now legitimately do not.

- [x] **Step 7: Full verification and commit**

Run: `npm test && npx tsc --noEmit && npm run lint`

```bash
git add src/lib/db/schema.ts src/lib/gedcom/export.ts drizzle/ tests/gender-export.test.ts
git commit -m "feat: widen gender; map it honestly onto GEDCOM's SEX tag"
```

---

### Task 2: Derive marital status (pure, no database)

**Files:**
- Create: `src/lib/domain/marital-status.ts`
- Test: `tests/marital-status.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type MaritalStatus = 'SINGLE' | 'MARRIED' | 'PARTNERED' | 'WIDOWED' | 'DIVORCED' | 'UNKNOWN'`
  - `type UnionFacts = { type: 'MARRIAGE' | 'PARTNERSHIP' | 'UNKNOWN'; isCurrent: boolean; deletedAt: Date | null; partnerHasDeath: boolean; hasDivorceEvent: boolean }`
  - `deriveMaritalStatus(unions: UnionFacts[], override: MaritalStatus | null): MaritalStatus`
  - `isDerived(override: MaritalStatus | null): boolean`

- [x] **Step 1: Write the failing test**

```ts
// tests/marital-status.test.ts
import { describe, it, expect } from 'vitest'
import { deriveMaritalStatus, type UnionFacts } from '@/lib/domain/marital-status'

const union = (o: Partial<UnionFacts> = {}): UnionFacts => ({
  type: 'MARRIAGE', isCurrent: true, deletedAt: null,
  partnerHasDeath: false, hasDivorceEvent: false, ...o,
})

describe('deriveMaritalStatus', () => {
  // The most important case in this file. A tree that guesses "single" will be
  // wrong about everyone who simply hasn't been filled in yet — which, early
  // on, is nearly everyone.
  it('is UNKNOWN with no unions, never SINGLE', () => {
    expect(deriveMaritalStatus([], null)).toBe('UNKNOWN')
  })

  it('is MARRIED for a current marriage', () => {
    expect(deriveMaritalStatus([union()], null)).toBe('MARRIED')
  })

  it('is PARTNERED for a current partnership', () => {
    expect(deriveMaritalStatus([union({ type: 'PARTNERSHIP' })], null)).toBe('PARTNERED')
  })

  it('is WIDOWED when the partner in a current marriage has died', () => {
    expect(deriveMaritalStatus([union({ partnerHasDeath: true })], null)).toBe('WIDOWED')
  })

  it('ranks WIDOWED above MARRIED', () => {
    expect(deriveMaritalStatus(
      [union(), union({ partnerHasDeath: true })], null)).toBe('WIDOWED')
  })

  it('is DIVORCED for a union no longer current', () => {
    expect(deriveMaritalStatus([union({ isCurrent: false })], null)).toBe('DIVORCED')
  })

  it('is DIVORCED when a divorce event exists, even if is_current was never toggled', () => {
    expect(deriveMaritalStatus([union({ hasDivorceEvent: true })], null)).toBe('DIVORCED')
  })

  it('prefers a current marriage over an older divorced one — remarriage', () => {
    expect(deriveMaritalStatus(
      [union({ isCurrent: false }), union()], null)).toBe('MARRIED')
  })

  it('ignores soft-deleted unions entirely', () => {
    expect(deriveMaritalStatus([union({ deletedAt: new Date() })], null)).toBe('UNKNOWN')
  })

  it('lets an override win over the tree', () => {
    expect(deriveMaritalStatus([union()], 'SINGLE')).toBe('SINGLE')
    expect(deriveMaritalStatus([], 'MARRIED')).toBe('MARRIED')
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/marital-status.test.ts`
Expected: FAIL — cannot resolve `@/lib/domain/marital-status`.

- [x] **Step 3: Write the implementation**

```ts
// src/lib/domain/marital-status.ts

/** Derived from the tree, never stored — a stored status silently disagrees
 * with reality the moment a spouse is added. The one exception is an explicit
 * human assertion (see `override`), which covers what the tree cannot know:
 * a marriage whose spouse isn't recorded, or "single" as a positive fact. */
export type MaritalStatus =
  | 'SINGLE' | 'MARRIED' | 'PARTNERED' | 'WIDOWED' | 'DIVORCED' | 'UNKNOWN'

export type UnionFacts = {
  type: 'MARRIAGE' | 'PARTNERSHIP' | 'UNKNOWN'
  isCurrent: boolean
  deletedAt: Date | null
  partnerHasDeath: boolean
  hasDivorceEvent: boolean
}

export function deriveMaritalStatus(
  unions: UnionFacts[], override: MaritalStatus | null,
): MaritalStatus {
  if (override !== null) return override

  const live = unions.filter((u) => u.deletedAt === null)
  const current = live.filter((u) => u.isCurrent && !u.hasDivorceEvent)

  // Widowhood outranks marriage: the union is still current, but describing
  // someone whose spouse has died as "married" is the wrong word.
  if (current.some((u) => u.type === 'MARRIAGE' && u.partnerHasDeath)) return 'WIDOWED'
  if (current.some((u) => u.type === 'MARRIAGE')) return 'MARRIED'
  if (current.some((u) => u.type === 'PARTNERSHIP')) return 'PARTNERED'

  // Only reached when nothing is current — a remarriage is MARRIED above, not
  // DIVORCED here, even though the earlier union still ended.
  if (live.some((u) => !u.isCurrent || u.hasDivorceEvent)) return 'DIVORCED'

  // Deliberately NOT 'SINGLE'. Absence of unions is absence of data.
  return 'UNKNOWN'
}

/** True when the status shown came from the tree rather than a human. The UI
 * says which, so an override that contradicts the tree is visible rather than
 * quietly winning. */
export function isDerived(override: MaritalStatus | null): boolean {
  return override === null
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/marital-status.test.ts`
Expected: PASS, 10 tests.

- [x] **Step 5: Commit**

```bash
git add src/lib/domain/marital-status.ts tests/marital-status.test.ts
git commit -m "feat: derive marital status from the tree, never store it"
```

---

### Task 3: The override column and its action

**Files:**
- Modify: `src/lib/db/schema.ts` (`maritalStatusEnum`, `person.maritalStatusOverride`)
- Create: `drizzle/0008_marital_status.sql`
- Modify: `src/lib/db/repos/person.ts` (`PersonPatch`)
- Modify: `src/lib/actions/person.ts` (`_updatePerson`)
- Test: `tests/marital-status-override.test.ts`

**Interfaces:**
- Consumes: `MaritalStatus` (Task 2).
- Produces: `maritalStatusEnum`; `person.maritalStatusOverride`; `UpdatePersonInput` gains `maritalStatusOverride?: MaritalStatus | null`.

- [x] **Step 1: Write the failing test**

```ts
// tests/marital-status-override.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { personRepo } from '@/lib/db/repos'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _updatePerson } from '@/lib/actions/person'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

describe('marital status override', () => {
  it('defaults to null, meaning derive it', async () => {
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })

  it('stores an override and records a revision so it is undoable', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'SINGLE',
    }))
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBe('SINGLE')

    const rev = await adminQuery(
      `SELECT field FROM revision WHERE record_id = $1 AND field = 'marital_status_override'`,
      [fixture.people.joseph])
    expect(rev.rows).toHaveLength(1)
  })

  it('clears back to derived when set to null', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'SINGLE',
    }))
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: null,
    }))
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })

  it('leaves the override untouched when the field is absent from the patch', async () => {
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, maritalStatusOverride: 'WIDOWED',
    }))
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: fixture.people.joseph, notes: 'unrelated edit',
    }))
    const row = await adminQuery(
      `SELECT marital_status_override, notes FROM person WHERE id = $1`, [fixture.people.joseph])
    expect(row.rows[0].marital_status_override).toBe('WIDOWED')
    expect(row.rows[0].notes).toBe('unrelated edit')
  })

  it('is tenant-scoped like the rest of person', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
        personId: other.people.joseph, maritalStatusOverride: 'SINGLE',
      })),
    ).rejects.toThrow()
    const row = await adminQuery(
      `SELECT marital_status_override FROM person WHERE id = $1`, [other.people.joseph])
    expect(row.rows[0].marital_status_override).toBeNull()
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/marital-status-override.test.ts`
Expected: FAIL — `column "marital_status_override" does not exist`.

- [x] **Step 3: Add the enum and column**

```ts
// src/lib/db/schema.ts — beside the other enums
export const maritalStatusEnum = pgEnum('marital_status', [
  'SINGLE', 'MARRIED', 'PARTNERED', 'WIDOWED', 'DIVORCED', 'UNKNOWN',
])
```

```ts
// on the person table, beside privacyOverride
  // Nullable means "derive from the tree". Non-null means a human asserted it —
  // covering what derivation cannot know: a marriage whose spouse isn't in the
  // tree, or "single" as a positive fact rather than absent data. Same idiom as
  // privacyOverride above.
  maritalStatusOverride: maritalStatusEnum('marital_status_override'),
```

- [x] **Step 4: Generate and check the migration**

Run `npm run db:generate`. Read the output: it must contain `CREATE TYPE "marital_status"` and `ALTER TABLE "person" ADD COLUMN "marital_status_override"` and **nothing else** — in particular nothing touching `sex_at_birth`, which Task 1 already handled. Rename to `drizzle/0008_marital_status.sql` and update the journal `tag` to match.

- [x] **Step 5: Widen the patch types**

In `src/lib/db/repos/person.ts`, add `'maritalStatusOverride'` to the `PersonPatch` `Pick`. In `src/lib/actions/person.ts`, extend `UpdatePersonInput` and pass it through `_updatePerson`:

```ts
export type UpdatePersonInput = {
  personId: string
  sex?: Person['sexAtBirth']
  notes?: string
  maritalStatusOverride?: MaritalStatus | null
}
```

Pass it into `personRepo.update` **only when the key is present** — `undefined` must mean "leave alone" while `null` means "clear back to derived". Spreading `{ maritalStatusOverride: input.maritalStatusOverride }` unconditionally would wipe the override on every unrelated edit, which the fourth test above exists to catch.

- [x] **Step 6: Run tests**

Run: `npm test -- tests/marital-status-override.test.ts`
Expected: PASS, 5 tests.

- [x] **Step 7: Commit**

```bash
git add src/lib/db/ src/lib/actions/person.ts drizzle/ tests/marital-status-override.test.ts
git commit -m "feat: optional marital-status override, null means derive"
```

---

### Task 4: Birthplace on person creation

**Files:**
- Modify: `src/lib/actions/person.ts` (`CreatePersonInput`, `_createPerson`)
- Modify: `src/lib/actions/family.ts` (`NewOrExisting`, `resolvePerson`)
- Test: `tests/birthplace.test.ts`

**Interfaces:**
- Consumes: `placeRepo.findOrCreate` from `@/lib/db/repos`.
- Produces: `CreatePersonInput` gains `birthPlaceText?: string`; the `NewOrExisting` new-person variant gains the same field.

- [x] **Step 1: Write the failing test**

```ts
// tests/birthplace.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _createPerson } from '@/lib/actions/person'
import { _addParent } from '@/lib/actions/family'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

const birthOf = (personId: string) => adminQuery(
  `SELECT e.date_text, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_id = $1 AND e.type = 'BIRTH'`, [personId])

describe('birthplace on create', () => {
  it('attaches the place to the birth event', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birth: { text: '1901' }, birthPlaceText: 'Cork, Ireland',
    }))
    const row = await birthOf(personId)
    expect(row.rows[0].place).toBe('Cork, Ireland')
    expect(row.rows[0].date_text).toBe('1901')
  })

  // Capture-first: a birthplace alone is worth recording even with no date.
  it('creates a birth event for a place with no date', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birthPlaceText: 'Cork, Ireland',
    }))
    const row = await birthOf(personId)
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].place).toBe('Cork, Ireland')
    expect(row.rows[0].date_text).toBeNull()
  })

  it('creates no birth event when both date and place are empty', async () => {
    const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'Mary', sex: 'F', birthPlaceText: '   ',
    }))
    expect((await birthOf(personId)).rows).toHaveLength(0)
  })

  it('reuses an existing place rather than duplicating it', async () => {
    await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'A', sex: 'U', birthPlaceText: 'Cork, Ireland',
    }))
    await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
      given: 'B', sex: 'U', birthPlaceText: 'Cork, Ireland',
    }))
    const places = await adminQuery(
      `SELECT count(*)::int AS n FROM place WHERE raw_text = 'Cork, Ireland'`)
    expect(places.rows[0].n).toBe(1)
  })

  // NewOrExisting funnels through resolvePerson into _createPerson, so every
  // add-relative flow inherits this for free — assert it rather than assume it.
  it('flows through the add-relative path too', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addParent(ctx, tx, {
      personId: fixture.people.joseph,
      parent: { given: 'Nora', sex: 'F', birthPlaceText: 'Galway' },
    }))
    const row = await birthOf(out.parentId)
    expect(row.rows[0].place).toBe('Galway')
  })
})
```

> If `_addParent`'s return field is not `parentId`, use whatever it actually returns — check `src/lib/actions/family.ts` rather than guessing.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/birthplace.test.ts`
Expected: FAIL — `birthPlaceText` is not accepted.

- [x] **Step 3: Implement**

In `src/lib/actions/person.ts`, add `birthPlaceText?: string` to `CreatePersonInput`, then in `_createPerson` replace the birth-event block:

```ts
  // Capture-first: a person with neither a birth date nor a birthplace has no
  // birth event at all — not an event full of UNKNOWNs. But EITHER one alone is
  // worth recording, so the condition is an OR, not a date-only check.
  const birthText = input.birth?.text ?? ''
  const placeText = input.birthPlaceText?.trim() ?? ''
  if (birthText.trim() !== '' || placeText !== '') {
    const place = placeText === '' ? undefined : await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: placeText, createdBy: ctx.user.id,
    })
    await eventRepo.create(tx, {
      tenantId: ctx.tenantId, subjectType: 'PERSON', subjectId: p.id, type: 'BIRTH',
      ...dateFieldsFor(birthText), placeId: place?.id,
      isPreferred: true, createdBy: ctx.user.id,
    })
  }
```

In `src/lib/actions/family.ts`, add `birthPlaceText?: string` to the new-person variant of `NewOrExisting` and pass it through `resolvePerson`'s `_createPerson` call.

- [x] **Step 4: Run tests**

Run: `npm test -- tests/birthplace.test.ts`
Expected: PASS, 5 tests. Then the full suite — `dateFieldsFor('')` behavior with a place is new, so existing person tests are the regression net.

- [x] **Step 5: Commit**

```bash
git add src/lib/actions/ tests/birthplace.test.ts
git commit -m "feat: record a birthplace, with or without a date"
```

---

### Task 5: Marriage and divorce events on unions

**Files:**
- Modify: `src/lib/actions/family.ts` (`AddSpouseInput`, `_addSpouse`)
- Modify: `src/lib/actions/person.ts` (a union-event action)
- Test: `tests/union-events.test.ts`

**Interfaces:**
- Consumes: `eventRepo.create`, `placeRepo.findOrCreate`, `unionRepo`.
- Produces: `AddSpouseInput` gains `marriedOn?: DateInput` and `marriedAtText?: string`; `_setUnionEvent(ctx, tx, { unionId, type: 'MARRIAGE' | 'DIVORCE', date?: DateInput, placeText?: string })` plus `setUnionEventAction`.

- [x] **Step 1: Write the failing test**

```ts
// tests/union-events.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx, ActionError } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent } from '@/lib/actions/family'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

const eventsFor = (unionId: string) => adminQuery(
  `SELECT e.type, e.date_text, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_type = 'UNION' AND e.subject_id = $1`, [unionId])

describe('marriage details on add-spouse', () => {
  it('records a MARRIAGE event on the union, not on either partner', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE',
      marriedOn: { text: '1962' }, marriedAtText: "St Mary's, Boston",
    }))
    const evs = await eventsFor(out.unionId)
    expect(evs.rows).toHaveLength(1)
    expect(evs.rows[0]).toMatchObject({ type: 'MARRIAGE', date_text: '1962', place: "St Mary's, Boston" })

    const onPerson = await adminQuery(
      `SELECT count(*)::int AS n FROM event WHERE subject_type = 'PERSON' AND subject_id = $1 AND type = 'MARRIAGE'`,
      [out.spouseId])
    expect(onPerson.rows[0].n).toBe(0)
  })

  it('creates no event when neither date nor place is given', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    expect((await eventsFor(out.unionId)).rows).toHaveLength(0)
  })
})

describe('_setUnionEvent', () => {
  it('records a DIVORCE event against an existing union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'DIVORCE', date: { text: '1975' },
    }))
    const evs = await eventsFor(out.unionId)
    expect(evs.rows.find((r) => r.type === 'DIVORCE')?.date_text).toBe('1975')
  })

  it('refuses a union from another tenant — the tenant-scoped read is the boundary', async () => {
    const other = await seedSullivanFixture()
    const theirs = await withTenant(other.tenantId, async (tx) => {
      const [row] = await tx.execute(`SELECT id FROM family_union LIMIT 1` as unknown as never)
      return row
    })
    void theirs
    await expect(
      withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId: other.unions.ellenDaniel, type: 'DIVORCE', date: { text: '1975' },
      })),
    ).rejects.toThrow(ActionError)
  })
})
```

> The raw `tx.execute` above is scaffolding only — delete it and assert directly against `other.unions.ellenDaniel`, which the fixture already exposes. Do not use `any` to make a raw query typecheck.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/union-events.test.ts`
Expected: FAIL — `_setUnionEvent` is not exported and `marriedOn` is not accepted.

- [x] **Step 3: Implement**

Add to `_addSpouse`, after the union is created and using the same `tx`:

```ts
  // On the UNION, never on a partner: a marriage is a property of the pair.
  // Capture-first — no date and no place means no event, not an UNKNOWN one.
  const marriedText = input.marriedOn?.text ?? ''
  const marriedPlace = input.marriedAtText?.trim() ?? ''
  if (marriedText.trim() !== '' || marriedPlace !== '') {
    const place = marriedPlace === '' ? undefined : await placeRepo.findOrCreate(tx, {
      tenantId: ctx.tenantId, rawText: marriedPlace, createdBy: ctx.user.id,
    })
    await eventRepo.create(tx, {
      tenantId: ctx.tenantId, subjectType: 'UNION', subjectId: union.id, type: 'MARRIAGE',
      ...dateFieldsFor(marriedText), placeId: place?.id,
      isPreferred: true, createdBy: ctx.user.id,
    })
  }
```

`_setUnionEvent` follows the same shape but must **first** verify the union through a tenant-scoped read (`unionRepo.get(tx, unionId)`) and throw `ActionError('That family is not in this tree.')` when absent — FK checks bypass RLS, so that read is the boundary.

- [x] **Step 4: Run tests**

Run: `npm test -- tests/union-events.test.ts` then the full suite.
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/lib/actions/ tests/union-events.test.ts
git commit -m "feat: marriage and divorce dates and places, recorded on the union"
```

---

### Task 6: Surface it all in the query layer

**Files:**
- Modify: `src/lib/db/queries/profile.ts`
- Test: `tests/profile-marital.test.ts`

**Interfaces:**
- Consumes: `deriveMaritalStatus`, `UnionFacts` (Task 2).
- Produces: `PersonBundle` and `FocusBundle` gain `maritalStatus: MaritalStatus`, `maritalStatusIsDerived: boolean`, `maidenName: string | null`; each `ownUnions[]` entry gains `marriage: { dateText: string | null; placeText: string | null } | null`.

- [x] **Step 1: Write the failing test**

```ts
// tests/profile-marital.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { getPersonBundle } from '@/lib/db/queries/profile'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse } from '@/lib/actions/family'
import { _updatePerson, _addName } from '@/lib/actions/person'
import { adminQuery, resetDomainTables } from './helpers/db'

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  await resetDomainTables()
  const u = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('actor@example.com', 'Actor') RETURNING id`)
  fixture = await seedSullivanFixture()
  await adminQuery(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
    [fixture.tenantId, u.rows[0].id])
  const [user] = await db.select().from(appUser).where(eq(appUser.id, u.rows[0].id))
  ctx = { user, tenantId: fixture.tenantId, role: 'MEMBER', linkedPersonId: null }
})

const bundle = (id: string) => withTenant(fixture.tenantId, (tx) => getPersonBundle(tx, id))

// Do NOT reach for a fixture person here expecting them to be union-free:
// `liam` is already in a PARTNERSHIP with `emma` (sullivan.ts:215), so he
// derives PARTNERED, not UNKNOWN. Create a standalone person instead — the
// test then states its own preconditions rather than depending on fixture
// topology that may change.
const loner = async () => {
  const { personId } = await withTenant(fixture.tenantId, (tx) => _createPerson(ctx, tx, {
    given: 'Solo', sex: 'U',
  }))
  return personId
}

describe('profile marital status', () => {
  it('is UNKNOWN and derived for someone with no unions', async () => {
    const b = await bundle(await loner())
    expect(b?.maritalStatus).toBe('UNKNOWN')
    expect(b?.maritalStatusIsDerived).toBe(true)
  })

  it('becomes MARRIED once a marriage union exists', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    expect((await bundle(id))?.maritalStatus).toBe('MARRIED')
  })

  it('derives PARTNERED from the fixture partnership', async () => {
    expect((await bundle(fixture.people.liam))?.maritalStatus).toBe('PARTNERED')
  })

  it('reports an override as not derived', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _updatePerson(ctx, tx, {
      personId: id, maritalStatusOverride: 'SINGLE',
    }))
    const b = await bundle(id)
    expect(b?.maritalStatus).toBe('SINGLE')
    expect(b?.maritalStatusIsDerived).toBe(false)
  })

  it('exposes the marriage date and place on the union', async () => {
    const id = await loner()
    await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: id, spouse: { given: 'Priya', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: '1998' }, marriedAtText: 'Dublin',
    }))
    const b = await bundle(id)
    expect(b?.ownUnions[0].marriage).toMatchObject({ dateText: '1998', placeText: 'Dublin' })
  })

  it('derives the maiden name from a preferred MARRIED name over a BIRTH name', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const b = await bundle(fixture.people.emma)
    // emma's BIRTH surname in the fixture is 'Chen' (sullivan.ts:205).
    expect(b?.maidenName).toBe('Chen')
  })

  it('has no maiden name when the preferred name is the birth name', async () => {
    expect((await bundle(fixture.people.emma))?.maidenName).toBeNull()
  })
})
```

Import `_createPerson` alongside `_updatePerson` and `_addName` from `@/lib/actions/person`.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/profile-marital.test.ts`
Expected: FAIL — those fields don't exist on the bundle.

- [x] **Step 3: Implement**

In `getPersonBundle` / `getFocusBundle`, after the union rows are loaded: read each union's partner death events and `DIVORCE` events, build `UnionFacts[]`, and call `deriveMaritalStatus(facts, person.maritalStatusOverride)`. Load `MARRIAGE` events for the person's own unions and attach them as `marriage`.

`maidenName` is derived: when the preferred name has `type === 'MARRIED'` and a `BIRTH` name exists with a **different** surname, `maidenName` is that BIRTH surname; otherwise `null`.

**Sequential awaits only** — these queries share one `tx`, and `Promise.all` on a shared transaction violates the pg one-connection rule.

- [x] **Step 4: Run tests and commit**

Run: `npm test -- tests/profile-marital.test.ts` then the full suite.

```bash
git add src/lib/db/queries/profile.ts tests/profile-marital.test.ts
git commit -m "feat: surface marital status, marriage details and maiden names"
```

---

### Task 7: The date picker that assists rather than replaces

**Files:**
- Modify: `src/app/ui/DateField.tsx`
- Test: `tests/date-field-format.test.ts`

**Interfaces:**
- Consumes: `formatDateFields`, `parseFreeDate` from `@/lib/domain/date-display`.
- Produces: `toFreeDateText(iso: string): string` exported from `src/lib/domain/date-display.ts`.

**Read first:** `src/app/ui/DateField.tsx` — it is an **uncontrolled** input (`defaultValue`, not `value`) with a shadow `text` state that drives only the preview. Keep it uncontrolled; a controlled rewrite would change how every existing form submits.

- [x] **Step 1: Write the failing test**

```ts
// tests/date-field-format.test.ts
import { describe, it, expect } from 'vitest'
import { toFreeDateText } from '@/lib/domain/date-display'
import { parseFreeDate } from '@/lib/domain/date-display'

describe('toFreeDateText', () => {
  // The picker's only job is to write text the existing parser already
  // understands — it must never become a second date format.
  it('produces text parseFreeDate reads back to the same day', () => {
    const text = toFreeDateText('1989-06-06')
    const parsed = parseFreeDate(text)
    expect(parsed).not.toBeNull()
    expect(parsed?.datePrecision).toBe('DAY')
    expect(String(parsed?.dateStart)).toContain('1989-06-06')
  })

  it('is unambiguous about day and month order', () => {
    // 6 June, not June 6 read as 6 July — spell the month rather than emit 6/6.
    expect(toFreeDateText('1989-06-06')).toMatch(/Jun/i)
    expect(toFreeDateText('1989-06-06')).not.toMatch(/\d+\/\d+/)
  })

  it('returns an empty string for empty input rather than a bogus date', () => {
    expect(toFreeDateText('')).toBe('')
  })
})
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/date-field-format.test.ts`
Expected: FAIL — `toFreeDateText` is not exported.

- [x] **Step 3: Implement the formatter, then the UI**

`toFreeDateText` converts an ISO `yyyy-mm-dd` into the spelled-month form this app's parser round-trips (e.g. `11 May 1923`). Empty in, empty out.

Then in `DateField`, add a `<input type="date">` beside the text input, visually secondary and labelled "pick a date". Its `onChange` sets the **text** input's value via a ref and fires an `input` event so the preview state updates. The text input keeps `defaultValue` and stays the submitted field.

The picker must never clear the text field when left untouched, and must never be the submitted value.

- [x] **Step 4: Verify and commit**

Run: `npm test && npx tsc --noEmit && npm run lint && npm run build`

```bash
git add src/lib/domain/date-display.ts src/app/ui/DateField.tsx tests/date-field-format.test.ts
git commit -m "feat: date picker that fills the free-text field, not replaces it"
```

---

### Task 8: The forms, the labels, and the chaining banner

**Files:**
- Modify: `src/app/(authed)/person/new/NewPersonForm.tsx`
- Modify: `src/app/(authed)/person/[id]/add/[relation]/_components/RelativeForm.tsx` and its `actions.ts`
- Modify: `src/app/(authed)/person/[id]/page.tsx` (labels, status display, née, union line, banner)
- Modify: `src/app/(authed)/person/[id]/details/_components/` (marital status override control)

**Behavior:**

- **Labels:** "Given name" → **First name**, "Surname" → **Last name**, "Sex at birth" → **Gender**. `SEX_LABEL` in `person/[id]/page.tsx:11` gains the three new values — Non-binary, Other, Prefer not to say — and `U` reads "Gender not recorded".
- **New fields on both forms:** Birthplace (text, optional). Spouse form additionally gets **Married on** (DateField) and **Married at**.
- **Person page:** show marital status, with "(set manually)" when `maritalStatusIsDerived` is false. Show **Mary Keefe (née Sullivan)** when `maidenName` is non-null. Union line becomes `⚭ Married 1962 · St Mary's, Boston`, falling back to today's `⚭ With Anna Rossi` when there is no marriage event.
- **Chaining banner:** after any successful add, the person page shows a banner naming the person just created with links to **Add their spouse / children / parents / siblings** — pointing at the **new** person's add routes. This is the fix for the reported friction: `_addParent` and friends currently redirect to the *original* person, stranding the new one. Pass the new id back through the redirect (e.g. `?added=<id>`) and render the banner from it, verifying the id resolves in-tenant before rendering — never trust an id from a query string.
- **Override control** on the details page: a select offering the six statuses plus "Derive from the tree" (which sends `null`).

**Value exports across the `'use client'` boundary fail SILENTLY.** Client components import types only from server modules.

- [x] **Step 1: Labels and new form fields**
- [x] **Step 2: Person-page display — status, née, union line**
- [x] **Step 3: The chaining banner, with an in-tenant check on the `added` id**
- [x] **Step 4: The override control on the details page**
- [x] **Step 5: Verify** — `npm run build && npm test && npx tsc --noEmit && npm run lint`
- [x] **Step 6: Commit**

```bash
git add src/app
git commit -m "feat: profile form fields, marital status display and add-another chaining"
```

---

### Task 9: The maiden-name workflow

**Files:**
- Modify: `src/app/(authed)/person/[id]/page.tsx` (banner extension)
- Create: `src/app/(authed)/person/[id]/married-name/` (page + form + actions)
- Test: `tests/maiden-name.test.ts`

**Interfaces:**
- Consumes: `_addName` / `addNameAction` from `src/lib/actions/person.ts`; `maidenName` from Task 6.

- [x] **Step 1: Write the failing test**

```ts
// tests/maiden-name.test.ts — same beforeEach scaffolding as Task 6
describe('maiden name workflow', () => {
  it('keeps the birth name and demotes its preference', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const names = await adminQuery(
      `SELECT type, surname, is_preferred FROM person_name WHERE person_id = $1 ORDER BY created_at`,
      [fixture.people.emma])
    expect(names.rows).toHaveLength(2)
    // The maiden name survives — 'Chen' is emma's fixture birth surname.
    expect(names.rows[0]).toMatchObject({ type: 'BIRTH', surname: 'Chen', is_preferred: false })
    expect(names.rows[1]).toMatchObject({ type: 'MARRIED', surname: 'Keefe', is_preferred: true })
  })

  it('records revisions so the change is undoable', async () => {
    await withTenant(fixture.tenantId, (tx) => _addName(ctx, tx, {
      personId: fixture.people.emma, type: 'MARRIED', given: 'Emma', surname: 'Keefe',
      makePreferred: true,
    }))
    const revs = await adminQuery(
      `SELECT count(*)::int AS n FROM revision WHERE table_name = 'person_name'`)
    expect(revs.rows[0].n).toBeGreaterThan(0)
  })
})
```

- [x] **Step 2: Run it — this should largely PASS already**

`nameRepo.add` already demotes the previous preferred name and records revisions. If it does, say so in the report: the task is then UI only, and the tests are regression cover for behavior this workflow now depends on. Do not manufacture a failure to justify the step.

- [x] **Step 3: Build the workflow**

After a `MARRIAGE` union is created via add-spouse, the chaining banner additionally offers *"Did «name»'s last name change?"* — **for either partner, not only the wife.** The link goes to a small form pre-filled with the person's current first name and the spouse's surname, submitting through `addNameAction` with `type: 'MARRIED'`, `makePreferred: true`.

Skipping does nothing. The same result stays reachable any time from the person's Names section.

- [x] **Step 4: Verify and commit**

Run: `npm run build && npm test && npx tsc --noEmit && npm run lint`

```bash
git add src/app tests/maiden-name.test.ts
git commit -m "feat: guided maiden-name workflow, offered for either partner"
```

---

### Task 10: Deploy and gate

- [x] **Step 1: Full local verification.** `npm test && npx tsc --noEmit && npm run lint && npm run build`. Record the test count.

- [x] **Step 2: Pre-flight production, BEFORE deploying.**

```sql
SELECT unnest(enum_range(NULL::sex_at_birth));            -- new values present after migrate?
SELECT to_regtype('marital_status');                       -- must be NULL before migrating
SELECT id FROM drizzle.__drizzle_migrations ORDER BY id;   -- expect 6 applied
```

- [x] **Step 3: Apply migrations to production, then verify.**

```bash
railway run --service backup npm run db:migrate
```

Confirm `sex_at_birth` now has six values, `marital_status` exists, `person.marital_status_override` exists and is nullable, and `app_rw` still holds SELECT/INSERT/UPDATE and **not** DELETE on `person`.

- [x] **Step 4: Deploy.** Push, poll `railway deployment list --service web --limit 1 --json` to a terminal state, and confirm the deployed `commitHash` matches local `main`.

- [x] **Step 5: Live verification** at `https://family-tree.tomkeefe.ai`, headless (`headless-viewport-qa`; the browser MCP cannot reach it):

1. Create a person with a non-binary gender, a bare-year birth date and a birthplace.
2. Add a spouse with a marriage date and place; confirm the union line renders them.
3. Confirm marital status reads Married, and flip the override to Single — it must read "(set manually)".
4. Run the maiden-name workflow; confirm **née** renders and the birth name survives.
5. Use the chaining banner to add a parent to the *newly created* person without navigating manually.
6. Export GEDCOM; confirm the non-binary person emits `SEX U` and the file is otherwise unchanged.
7. Check the form at 390px — no horizontal overflow.
8. Soft-delete every person created during the gate, and report exactly what was created and removed.

- [x] **Step 6: Phase gate — stop and report.** Shipped scope, test counts, live transcript, and the deferred list: contacts (Plan B), the `sex_at_birth` → `gender` rename, round-trip-safe gender export, "single" as a derived state.

---

## Self-Review

**Spec coverage:** First/Last name labels (T8) ✓; Gender label + widened enum (T1, T8) ✓; GEDCOM mapping (T1) ✓; date picker assisting free text (T7) ✓; birthplace (T4) ✓; marriage/divorce dates and places (T5) ✓; derived marital status with precedence (T2) ✓; override column, null means derive (T3) ✓; derived-vs-asserted shown in UI (T6, T8) ✓; maiden name kept not overwritten, either partner (T9) ✓; née display (T6, T8) ✓; chaining banner targeting the new person (T8) ✓; capture-first everywhere (T4, T5) ✓; deferred list recorded (T10) ✓.

**Placeholder scan:** none. One conditional note (whether Task 9's tests already pass against existing `nameRepo.add` behavior) names the exact check to run rather than deferring a decision. Task 5's test contains a scaffolding `tx.execute` explicitly marked for deletion.

**API verification — every symbol checked against the codebase, not assumed.** Confirmed present with these exact shapes: `_addParent` returns `{ parentId, unionId }`; `_addName(ctx, tx, { personId, type, given, middle?, surname?, suffix?, makePreferred })`; `unionRepo.get(tx, id)`; `placeRepo.findOrCreate(tx, PlaceCreate)` where `PlaceCreate` picks `tenantId | rawText | normalizedName | country | createdBy`; `parseFreeDate` and `formatDateFields` exported from `@/lib/domain/date-display`; `sexEnum` at `schema.ts:46`; GEDCOM's `SEX` emitted at `export.ts:108`; `SEX_LABEL` at `person/[id]/page.tsx:11`.

Two fixture errors were caught and fixed while writing this, both of the kind that would have wasted an implementer's round: **`emma`'s birth surname is `Chen`, not `Sullivan`** (`sullivan.ts:205`), and **`liam` is already in a `PARTNERSHIP` with `emma`** (`sullivan.ts:215`), so using him as the "no unions" subject would have derived `PARTNERED` and failed. Task 6's tests now create a standalone person for union-free cases rather than depending on fixture topology.

**Type consistency:** `MaritalStatus` and `UnionFacts` (T2) → consumed by `PersonPatch`/`UpdatePersonInput` (T3) and `getPersonBundle` (T6) → rendered (T8). `gedcomSex` (T1) takes `Person['sexAtBirth']`, which T1 itself widens. `birthPlaceText` is added to `CreatePersonInput` **and** the `NewOrExisting` new-person variant (T4) so every add-relative flow inherits it. `marriedOn`/`marriedAtText` on `AddSpouseInput` (T5) are consumed by the spouse form (T8). `maidenName` (T6) is consumed by T8 and T9.

**Ordering:** T1–T7 are library-level and independently testable; T8 and T9 depend on all of them and are UI-only; T10 needs everything. T3 must follow T2 (it imports `MaritalStatus`), and T6 must follow T2–T5.
