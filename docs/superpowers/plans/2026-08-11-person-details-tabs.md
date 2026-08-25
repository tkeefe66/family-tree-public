# Person details page — tabs, Info, and memories (Project 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the one-scroll details page with three tabs — Info, Personality, Stories — where Info is labelled rows over the existing events and names, and the two personal tabs are prompt-grouped memories over the `story` table nothing has ever used.

**Architecture:** Tabs are a URL query parameter rendered by server components, so each panel fetches only its own data and every tab is linkable. All page logic that can be pure is pure: `buildInfoRows` turns a `PersonBundle` into labelled rows, `groupMemoriesByPrompt` turns story rows into prompt groups, and both are unit-tested in the existing node+Postgres suite. The panels are dumb renderers over those shapes. One additive migration adds five columns and one enum.

**Tech Stack:** Next.js 16.3 App Router, React 19.2, Drizzle ORM + Postgres with RLS, CSS Modules, vitest 4.

Spec: `docs/superpowers/specs/2026-08-11-person-details-tabs-design.md`

## Amendments

This plan was edited under fire. Four of its sketches instructed a defect, and
each was corrected only after the defect had been written, reviewed or shipped —
so the versions below are the corrected ones, not what a worker following the
original text would have produced. Recorded here rather than silently rewritten,
because "the plan was right all along" is the wrong thing for a later reader to
conclude from a clean document.

1. **`storyRepo.create` recorded a revision** (Task 2's sketch, §"storyRepo").
   No repo in this codebase records a creation revision — `recordRevisions` is
   field-level and diffs a before/after pair, which an insert has no "before"
   for. Making `story` the exception would have fed the Activity renderer and
   `undo.applyFieldUpdate` a shape neither has ever handled. Corrected in the
   Global Constraints (`acdcd96`'s ancestor `acc79f9`, "docs: inserts do not
   record revisions in this codebase") and the sketch now matches.
2. **The migration was described as four `ADD COLUMN`s.** It is five —
   `event.is_uncertain`, `story.prompt`, `story.is_uncertain`,
   `story.deleted_at`, `story.deleted_by`. A worker who checked the generated
   SQL against the stated count would have found a "surplus" column and had to
   decide whether to trust the plan or the schema.
3. **The `InfoRow` shape folded description into `value`/`detail` as a
   fallback.** That is what shipped, and it silently emptied a saved
   description on every edit (the edit form had no other source for it, so it
   defaulted to `""`) and, for an event with no date, wrote prose into
   `date_text` and `place_text`. Fixed in `ab7977c`; `InfoRow` now carries
   `place` and `description` as separate fields, each seeding its own input.
4. **Task 7's `InfoPanel` sketch mounted `<AddFactForm>` unconditionally
   open** — no disclosure, no heading. It shipped that way and produced a
   2466px Info tab that was roughly 60% blank form, which is one of the
   original complaints this project exists to answer. Both add forms are now
   `<details>` with `+ Add information` / `+ Add a name` summaries, and each
   empty row's "add it" copy is a real link to the first of them.

## Global Constraints

- **`900px` is the only breakpoint**, already used by `tree/page.module.css:9` and `TreeExplorer.module.css:36`. Do not add a second.
- **18px (`--font-size-body`) is the font floor.** Nothing on this page reads smaller — tab labels never shrink to fit.
- **Tokens only** for colour and spacing, from `src/app/ui/tokens.css`.
- **Nothing is destroyed.** Removing a memory is a soft delete, like every other removal in this app.
- **Updates and soft deletes record revisions** via `recordRevisions`, so undo keeps working. **Inserts do not** — no existing repo records a creation revision (`eventRepo.create`, `personRepo.create`, `nameRepo.add` all just insert), and `recordRevisions` is field-level, which an insert has no `before` for. Making `story` the one table whose inserts produce revisions would feed the Activity renderer and undo's `applyFieldUpdate` a shape they have never handled.
- **Server actions must call `revalidatePath`** — see the comment block at `details/_components/actions.ts:18`. Next 16 does not re-render the route without it, so the mutation succeeds and the page shows stale data.
- **Prompt questions, exactly:** `What were they like?` · `What did they do for fun?` · `Things they always said` · `A story about them`
- **Empty-row copy, exactly:** `Not recorded yet — add it`
- **Uncertainty pill copy, exactly:** `not certain`
- **The five always-visible Info rows:** Born, Died, Lived, Worked, School. Every other category renders only when it has content.
- **Naturalization leaves the add picker and keeps its display.** Follow the existing DIVORCE precedent in `details/labels.ts`.
- **Every task ends green:** `npm test`, `npx tsc --noEmit`, `npx eslint .` (expect `0 errors`; one pre-existing warning in `tests/rls-isolation.test.ts` is not yours).

## Testing approach

This repo runs vitest in the **node** environment against a real Postgres — `vitest.config.ts` includes only `tests/**/*.test.ts`, and there is no jsdom or testing-library. So the plan pushes logic out of components and into pure modules that the existing suite can test directly:

- `buildInfoRows` and `groupMemoriesByPrompt` are pure functions with real unit tests (Tasks 4 and 6).
- Repo and action behaviour is tested against the database like every other action in `tests/`.
- The panels themselves are dumb renderers; they are verified in a browser in Task 8, not with a component test harness. Do not add jsdom/testing-library.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `src/lib/db/schema.ts` | Modify | `storyPromptEnum`, `story.prompt`, `story.isUncertain`, story soft-delete cols, `event.isUncertain` |
| `drizzle/0010_*.sql` | Create (generated) | The migration |
| `src/lib/db/repos/stories.ts` | Create | `storyRepo` — get, listForPerson, create, update, softDelete |
| `src/lib/db/repos/index.ts` | Modify | Re-export `storyRepo` and its types |
| `src/lib/actions/story.ts` | Create | `addStoryAction` / `updateStoryAction` / `removeStoryAction` + permission rule |
| `src/lib/db/queries/memories.ts` | Create | `groupMemoriesByPrompt`, `getMemoriesForPerson` |
| `src/lib/domain/info-rows.ts` | Create | `buildInfoRows` — pure `PersonBundle` → labelled rows |
| `details/page.tsx` | Modify | Tab routing, panel selection, danger zone below tabs |
| `details/_components/TabBar.tsx` + `.module.css` | Create | The underline tab bar |
| `details/_components/InfoPanel.tsx` | Create | Renders `buildInfoRows` output |
| `details/_components/MemoriesPanel.tsx` | Create | Renders prompt groups; used by both personal tabs |
| `details/_components/MemoryForm.tsx` | Create | Add/edit a memory |
| `details/_components/actions.ts` | Modify | Story server actions; uncertainty on the event forms |
| `details/_components/HistoryList.tsx` | Delete | `/app/activity` already shows this, curator-only |
| `details/labels.ts` | Modify | Drop NATURALIZATION from the add list; prompt labels; Info row labels |

---

### Task 1: Schema and migration

**Files:**
- Modify: `src/lib/db/schema.ts`
- Create: `drizzle/0010_story_prompts_and_uncertainty.sql` (generated, do not hand-write)
- Test: `tests/story-schema.test.ts`

**Interfaces:**
- Produces: `storyPromptEnum` (`'LIKE' | 'FUN' | 'SAYING' | 'STORY'`); `story.prompt`, `story.isUncertain`, `story.deletedAt`, `story.deletedBy`, `event.isUncertain`. Task 2 reads these columns.

- [ ] **Step 1: Write the failing test**

`tests/story-schema.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { adminQuery, resetDomainTables } from './helpers/db'

describe('story prompt + uncertainty columns', () => {
  let tenantId: string
  beforeEach(async () => {
    await resetDomainTables()
    tenantId = (await seedSullivanFixture()).tenantId
  })

  it('defaults a new story to the STORY prompt, certain and not deleted', async () => {
    const r = await adminQuery(
      `INSERT INTO story (tenant_id, subject_type, body_text)
       VALUES ($1, 'NONE', 'x')
       RETURNING prompt, is_uncertain, deleted_at`, [tenantId])
    expect(r.rows[0]).toMatchObject({ prompt: 'STORY', is_uncertain: false, deleted_at: null })
  })

  it('accepts every prompt value and rejects an unknown one', async () => {
    for (const p of ['LIKE', 'FUN', 'SAYING', 'STORY']) {
      const r = await adminQuery(
        `INSERT INTO story (tenant_id, subject_type, prompt, body_text)
         VALUES ($1, 'NONE', $2, 'x') RETURNING prompt`, [tenantId, p])
      expect(r.rows[0].prompt).toBe(p)
    }
    await expect(adminQuery(
      `INSERT INTO story (tenant_id, subject_type, prompt, body_text)
       VALUES ($1, 'NONE', 'NOPE', 'x')`, [tenantId])).rejects.toThrow()
  })

  it('defaults an event to certain', async () => {
    const r = await adminQuery(
      `INSERT INTO event (tenant_id, subject_type, subject_id, type)
       VALUES ($1, 'PERSON', gen_random_uuid(), 'OTHER') RETURNING is_uncertain`, [tenantId])
    expect(r.rows[0].is_uncertain).toBe(false)
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/story-schema.test.ts`
Expected: FAIL — `column "prompt" of relation "story" does not exist`.

- [ ] **Step 3: Edit the schema**

In `src/lib/db/schema.ts`, add the enum beside the other `pgEnum` declarations (near `storySubjectEnum` at line 67):

```ts
export const storyPromptEnum = pgEnum('story_prompt', ['LIKE', 'FUN', 'SAYING', 'STORY'])
```

Add to the `story` table definition:

```ts
  prompt: storyPromptEnum('prompt').notNull().default('STORY'),
  isUncertain: boolean('is_uncertain').notNull().default(false),
  ...auditCols, ...softDeleteCols,
```

(`story` currently ends `...auditCols,` — add `...softDeleteCols,` alongside it, matching `event`.)

Add to the `event` table definition, beside `isPreferred`:

```ts
  isUncertain: boolean('is_uncertain').notNull().default(false),
```

- [ ] **Step 4: Generate the migration**

Run: `npm run db:generate`
Expected: a new `drizzle/0010_*.sql`. Rename the file to `0010_story_prompts_and_uncertainty.sql` only if drizzle-kit's generated name is not already descriptive; **do not edit its contents by hand** — the journal in `drizzle/meta` tracks the filename.

Read the generated SQL and confirm it is purely additive: one `CREATE TYPE`, five `ADD COLUMN` (`event.is_uncertain`, `story.prompt`, `story.is_uncertain`, `story.deleted_at`, `story.deleted_by`), no `DROP`, no table rewrite.

- [ ] **Step 5: Apply it locally and run the test**

Run: `npm run db:migrate && npx vitest run tests/story-schema.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 6: Full suite, typecheck, lint**

Run: `npm test && npx tsc --noEmit && npx eslint .`
Expected: all pass. No existing test edited.

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/schema.ts drizzle/ tests/story-schema.test.ts
git commit -m "feat: story prompts, soft delete, and an uncertainty flag"
```

---

### Task 2: `storyRepo`

**Files:**
- Create: `src/lib/db/repos/stories.ts`
- Modify: `src/lib/db/repos/index.ts`
- Test: `tests/story-repo.test.ts`

**Interfaces:**
- Consumes: the columns from Task 1.
- Produces:
  ```ts
  export type Story = typeof story.$inferSelect
  export type StoryPrompt = Story['prompt']
  export type StoryCreate = Pick<typeof story.$inferInsert,
    'tenantId' | 'subjectType' | 'subjectId' | 'prompt' | 'title' | 'bodyText'
    | 'aboutYear' | 'isUncertain' | 'authorUserId' | 'createdBy'>
  export type StoryPatch = Partial<Pick<Story, 'title' | 'bodyText' | 'aboutYear' | 'isUncertain'>>
  export const storyRepo: {
    get(tx: TenantTx, id: string): Promise<Story | undefined>
    listForPerson(tx: TenantTx, personId: string): Promise<Story[]>
    create(tx: TenantTx, input: StoryCreate): Promise<Story>
    update(tx: TenantTx, id: string, patch: StoryPatch, actor?: string): Promise<Story>
    softDelete(tx: TenantTx, id: string, actor?: string): Promise<void>
  }
  ```
  Tasks 3 and 4 use these.

- [ ] **Step 1: Write the failing test**

`tests/story-repo.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { storyRepo } from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'

let fixture: SullivanRefs
beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
})

describe('storyRepo', () => {
  it('creates a story against a person and lists it back', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      await storyRepo.create(tx, {
        tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
        prompt: 'LIKE', title: null, bodyText: 'Quick to laugh.',
        aboutYear: null, isUncertain: false, authorUserId: null, createdBy: null,
      })
      const rows = await storyRepo.listForPerson(tx, fixture.people.emma)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ prompt: 'LIKE', bodyText: 'Quick to laugh.' })
    })
  })

  it('excludes a soft-deleted story from listForPerson but keeps the row', async () => {
    const id = await withTenant(fixture.tenantId, async (tx) => {
      const s = await storyRepo.create(tx, {
        tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
        prompt: 'STORY', title: 'The winter', bodyText: 'body',
        aboutYear: 1961, isUncertain: false, authorUserId: null, createdBy: null,
      })
      await storyRepo.softDelete(tx, s.id)
      expect(await storyRepo.listForPerson(tx, fixture.people.emma)).toHaveLength(0)
      return s.id
    })
    const raw = await adminQuery(`SELECT deleted_at FROM story WHERE id = $1`, [id])
    expect(raw.rows[0].deleted_at).not.toBeNull()
  })

  it('records a revision when a story is edited', async () => {
    const id = await withTenant(fixture.tenantId, async (tx) => {
      const s = await storyRepo.create(tx, {
        tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
        prompt: 'LIKE', title: null, bodyText: 'before',
        aboutYear: null, isUncertain: false, authorUserId: null, createdBy: null,
      })
      await storyRepo.update(tx, s.id, { bodyText: 'after' })
      return s.id
    })
    const rev = await adminQuery(
      `SELECT field FROM revision WHERE table_name = 'story' AND record_id = $1`, [id])
    expect(rev.rows.map((r) => r.field)).toContain('body_text')
  })

  it('lists stories oldest first', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      for (const body of ['first', 'second']) {
        await storyRepo.create(tx, {
          tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
          prompt: 'LIKE', title: null, bodyText: body,
          aboutYear: null, isUncertain: false, authorUserId: null, createdBy: null,
        })
      }
      const rows = await storyRepo.listForPerson(tx, fixture.people.emma)
      expect(rows.map((r) => r.bodyText)).toEqual(['first', 'second'])
    })
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/story-repo.test.ts`
Expected: FAIL — `storyRepo` is not exported from `@/lib/db/repos`.

- [ ] **Step 3: Write the repo**

`src/lib/db/repos/stories.ts` — model it on `src/lib/db/repos/events.ts`, which is the closest existing repo (same soft-delete + revision shape):

```ts
import { and, eq, isNull } from 'drizzle-orm'
import { story } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'

export type Story = typeof story.$inferSelect
export type StoryPrompt = Story['prompt']
export type StoryCreate = Pick<typeof story.$inferInsert,
  'tenantId' | 'subjectType' | 'subjectId' | 'prompt' | 'title' | 'bodyText'
  | 'aboutYear' | 'isUncertain' | 'authorUserId' | 'createdBy'>
export type StoryPatch = Partial<Pick<Story, 'title' | 'bodyText' | 'aboutYear' | 'isUncertain'>>

export const storyRepo = {
  // No deletedAt filter, deliberately — undo's getTargetRecord needs to reach a
  // soft-deleted row to restore it. Same rule as personRepo.get; callers that
  // need a live row filter above this.
  async get(tx: TenantTx, id: string): Promise<Story | undefined> {
    const [row] = await tx.select().from(story).where(eq(story.id, id))
    return row
  },

  async listForPerson(tx: TenantTx, personId: string): Promise<Story[]> {
    return tx.select().from(story)
      .where(and(
        eq(story.subjectType, 'PERSON'),
        eq(story.subjectId, personId),
        isNull(story.deletedAt),
      ))
      .orderBy(story.createdAt)
  },

  // AMENDMENT 1: no revision here. An insert has no "before" to diff, and no
  // other repo in this codebase records one — see the Global Constraints. The
  // original sketch called recordRevisions from create() and contradicted
  // that constraint outright.
  async create(tx: TenantTx, input: StoryCreate): Promise<Story> {
    const [row] = await tx.insert(story).values(input).returning()
    return row
  },

  async update(tx: TenantTx, id: string, patch: StoryPatch, actor?: string): Promise<Story> {
    const [before] = await tx.select().from(story).where(eq(story.id, id))
    const [row] = await tx.update(story).set({ ...patch, updatedAt: new Date() })
      .where(eq(story.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: row.tenantId, tableName: 'story', recordId: id,
      before, after: row, changedBy: actor,
    })
    return row
  },

  async softDelete(tx: TenantTx, id: string, actor?: string): Promise<void> {
    const [before] = await tx.select().from(story).where(eq(story.id, id))
    const deletedAt = new Date()
    await tx.update(story).set({ deletedAt, deletedBy: actor ?? null }).where(eq(story.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'story', recordId: id,
      before: { deletedAt: null }, after: { deletedAt }, changedBy: actor,
    })
  },
}
```

Before writing this, **read `src/lib/db/repos/events.ts` in full** and match its exact `recordRevisions` call shape — the argument names above are from memory of the pattern and the real signature in `src/lib/db/revisions.ts` governs.

- [ ] **Step 4: Export it**

In `src/lib/db/repos/index.ts`, beside the other re-exports:

```ts
export { storyRepo, type Story, type StoryPrompt, type StoryCreate, type StoryPatch } from './stories'
```

- [ ] **Step 5: Run the test**

Run: `npx vitest run tests/story-repo.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 6: Full suite, typecheck, lint**

Run: `npm test && npx tsc --noEmit && npx eslint .`

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/repos/stories.ts src/lib/db/repos/index.ts tests/story-repo.test.ts
git commit -m "feat: storyRepo with soft delete and revisions"
```

---

### Task 3: Story actions and the permission rule

**Files:**
- Create: `src/lib/actions/story.ts`
- Test: `tests/actions-story.test.ts`

**Interfaces:**
- Consumes: `storyRepo`, `StoryPrompt` from Task 2; `runInTenant`, `wrapAction`, `ActionError`, `MemberCtx`, `ActionResult` from `@/lib/actions/context`; `requireLivePerson` from `@/lib/actions/person`.
- Produces:
  ```ts
  export type AddStoryInput = {
    personId: string; prompt: StoryPrompt; title?: string
    bodyText: string; aboutYear?: number; isUncertain?: boolean
  }
  export function addStoryAction(input: AddStoryInput): Promise<ActionResult<{ storyId: string }>>
  export function updateStoryAction(input: {
    storyId: string; title?: string; bodyText?: string
    aboutYear?: number | null; isUncertain?: boolean
  }): Promise<ActionResult<null>>
  export function removeStoryAction(input: { storyId: string }): Promise<ActionResult<null>>
  export function _assertMayEditStory(story: Story, ctx: MemberCtx): void
  ```
  and, in a **separate file** `src/lib/db/queries/story-permissions.ts`:
  ```ts
  export type StoryViewer = { userId: string; role: 'CURATOR' | 'MEMBER' }
  export function mayEditStory(story: { authorUserId: string | null }, viewer: StoryViewer): boolean
  ```
  Task 7's forms call the three actions through a `'use server'` wrapper. Task 4 uses `mayEditStory` so the render and the server check cannot disagree.

**Why the predicate lives under `db/queries/` and not beside the actions.** `tests/import-boundary.test.ts` enforces a hard layering invariant: no file under `src/lib/db/**` may import from `src/lib/actions/**`. Task 4's query module needs the predicate, so the predicate cannot live in the actions layer. This is the same split the codebase already made for `graph-guard` — pure predicate in `db/queries/graph-guard.ts`, throwing wrapper in `actions/graph-guard.ts` — and the invariant test's own comment cites it as the precedent. `src/lib/actions/story.ts` imports `mayEditStory` from the query module; `_assertMayEditStory` stays in the actions layer because throwing `ActionError` is an action-layer concern.

**The permission rule, stated once:** the author may edit or remove their own entry; a curator may edit or remove any; every other member is refused. This was an assumption in the spec, not a stated requirement — a memory is someone's own words, so silent rewriting by another member is the worse failure. `_assertMayEditStory` is exported separately so it can be tested without going through session machinery.

- [ ] **Step 1: Write the failing test**

`tests/actions-story.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { storyRepo, type Story } from '@/lib/db/repos'
import { _assertMayEditStory } from '@/lib/actions/story'
import type { MemberCtx } from '@/lib/actions/context'
import { resetDomainTables } from './helpers/db'

const AUTHOR = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

function ctx(userId: string, role: 'CURATOR' | 'MEMBER', tenantId: string): MemberCtx {
  return {
    user: { id: userId, email: 'x@example.com', displayName: 'X' } as MemberCtx['user'],
    tenantId, role, linkedPersonId: null,
  }
}

let fixture: SullivanRefs
let authored: Story

beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
  authored = await withTenant(fixture.tenantId, (tx) => storyRepo.create(tx, {
    tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
    prompt: 'LIKE', title: null, bodyText: 'Quick to laugh.',
    aboutYear: null, isUncertain: false, authorUserId: AUTHOR, createdBy: AUTHOR,
  }))
})

describe('who may edit a memory', () => {
  it('allows the author', () => {
    expect(() => _assertMayEditStory(authored, ctx(AUTHOR, 'MEMBER', fixture.tenantId))).not.toThrow()
  })

  it('allows a curator who did not write it', () => {
    expect(() => _assertMayEditStory(authored, ctx(OTHER, 'CURATOR', fixture.tenantId))).not.toThrow()
  })

  it('refuses another member', () => {
    expect(() => _assertMayEditStory(authored, ctx(OTHER, 'MEMBER', fixture.tenantId)))
      .toThrow(/only the person who wrote it/i)
  })

  it('refuses a member on an entry with no recorded author', () => {
    const orphan = { ...authored, authorUserId: null }
    expect(() => _assertMayEditStory(orphan, ctx(OTHER, 'MEMBER', fixture.tenantId))).toThrow()
    expect(() => _assertMayEditStory(orphan, ctx(OTHER, 'CURATOR', fixture.tenantId))).not.toThrow()
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/actions-story.test.ts`
Expected: FAIL — cannot resolve `@/lib/actions/story`.

- [ ] **Step 3: Write the actions**

`src/lib/actions/story.ts`. Read `src/lib/actions/person.ts` first for the house style — every action is a plain async function wrapped in `wrapAction(() => runInTenant(...))`, never itself `'use server'`.

```ts
import { runInTenant, wrapAction, ActionError, type ActionResult, type MemberCtx } from './context'
import { storyRepo, type Story, type StoryPrompt } from '@/lib/db/repos'
import { requireLivePerson } from './person'

export type AddStoryInput = {
  personId: string
  prompt: StoryPrompt
  title?: string
  bodyText: string
  aboutYear?: number
  isUncertain?: boolean
}
```

Create `src/lib/db/queries/story-permissions.ts` — pure, no imports from the actions layer, because `tests/import-boundary.test.ts` forbids `src/lib/db/**` importing `src/lib/actions/**` and Task 4's query module needs this predicate:

```ts
export type StoryViewer = { userId: string; role: 'CURATOR' | 'MEMBER' }

/** The author may edit their own; a curator may edit any; nobody else may.
 *  An entry with no recorded author is curator-only — there is no author to
 *  match, and treating "unknown" as "yours" would let anyone claim it.
 *
 *  A predicate as well as an assertion, because the page needs to decide
 *  whether to RENDER an edit control using exactly the rule the server
 *  ENFORCES. Two copies of this rule would drift, and the drift would show up
 *  as a control that appears and then refuses. */
export function mayEditStory(story: { authorUserId: string | null }, viewer: StoryViewer): boolean {
  if (viewer.role === 'CURATOR') return true
  return story.authorUserId !== null && story.authorUserId === viewer.userId
}
```

Then in `src/lib/actions/story.ts`, import it and keep only the throwing wrapper there — `ActionError` is an action-layer concern:

```ts
import { mayEditStory, type StoryViewer } from '@/lib/db/queries/story-permissions'

export function _assertMayEditStory(story: Story, ctx: MemberCtx): void {
  if (mayEditStory(story, { userId: ctx.user.id, role: ctx.role })) return
  throw new ActionError('Only the person who wrote it, or a curator, can change this memory.')
}

export async function addStoryAction(input: AddStoryInput): Promise<ActionResult<{ storyId: string }>> {
  return wrapAction(() => runInTenant(async (tx, ctx) => {
    const body = input.bodyText.trim()
    if (body === '') throw new ActionError('A memory needs something written in it.')
    await requireLivePerson(tx, input.personId)
    const row = await storyRepo.create(tx, {
      tenantId: ctx.tenantId,
      subjectType: 'PERSON',
      subjectId: input.personId,
      prompt: input.prompt,
      title: input.title?.trim() || null,
      bodyText: body,
      aboutYear: input.aboutYear ?? null,
      isUncertain: input.isUncertain ?? false,
      authorUserId: ctx.user.id,
      createdBy: ctx.user.id,
    })
    return { storyId: row.id }
  }))
}

export async function updateStoryAction(input: {
  storyId: string; title?: string; bodyText?: string
  aboutYear?: number | null; isUncertain?: boolean
}): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(async (tx, ctx) => {
    const existing = await storyRepo.get(tx, input.storyId)
    if (!existing || existing.deletedAt) throw new ActionError('That memory no longer exists.')
    _assertMayEditStory(existing, ctx)
    if (input.bodyText !== undefined && input.bodyText.trim() === '') {
      throw new ActionError('A memory needs something written in it.')
    }
    await storyRepo.update(tx, input.storyId, {
      ...(input.title !== undefined ? { title: input.title.trim() || null } : {}),
      ...(input.bodyText !== undefined ? { bodyText: input.bodyText.trim() } : {}),
      ...(input.aboutYear !== undefined ? { aboutYear: input.aboutYear } : {}),
      ...(input.isUncertain !== undefined ? { isUncertain: input.isUncertain } : {}),
    }, ctx.user.id)
    return null
  }))
}

export async function removeStoryAction(input: { storyId: string }): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(async (tx, ctx) => {
    const existing = await storyRepo.get(tx, input.storyId)
    if (!existing || existing.deletedAt) throw new ActionError('That memory no longer exists.')
    _assertMayEditStory(existing, ctx)
    await storyRepo.softDelete(tx, input.storyId, ctx.user.id)
    return null
  }))
}
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run tests/actions-story.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Full suite, typecheck, lint**

Run: `npm test && npx tsc --noEmit && npx eslint .`

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/story.ts tests/actions-story.test.ts
git commit -m "feat: story actions with author-or-curator editing"
```

---

### Task 4: Memories query — grouping and bylines

**Files:**
- Create: `src/lib/db/queries/memories.ts`
- Test: `tests/memories-query.test.ts`

**Interfaces:**
- Consumes: `storyRepo`, `Story`, `StoryPrompt` from Task 2.
- Produces:
  ```ts
  export const PERSONALITY_PROMPTS: StoryPrompt[] // ['LIKE', 'FUN', 'SAYING']
  export const STORY_PROMPTS: StoryPrompt[]       // ['STORY']
  export const PROMPT_QUESTION: Record<StoryPrompt, string>
  export type MemoryEntry = {
    id: string; title: string | null; body: string; authorName: string | null
    aboutYear: number | null; isUncertain: boolean
    hasAudio: boolean; transcript: string | null
    /** Whether THIS viewer may edit it — from mayEditStory, so the rendered
     *  control and the server's refusal cannot disagree. */
    canEdit: boolean
  }
  export type PromptGroup = { prompt: StoryPrompt; question: string; entries: MemoryEntry[] }
  export function groupMemoriesByPrompt(
    stories: Story[], authorNames: Map<string, string>,
    prompts: StoryPrompt[], viewer: StoryViewer,
  ): PromptGroup[]
  export function getMemoriesForPerson(
    tx: TenantTx, personId: string, prompts: StoryPrompt[], viewer: StoryViewer,
  ): Promise<PromptGroup[]>
  ```
  `StoryViewer` and `mayEditStory` come from Task 3.
  Task 7's panel renders `PromptGroup[]`.

**The load-bearing behaviour:** `groupMemoriesByPrompt` returns **one group per requested prompt, always**, including prompts with zero entries. The panel renders prompts, not rows — an empty prompt still shows its question and an invitation, and that empty state is the whole point of the design. A function that filtered empty groups out would silently delete the feature.

- [ ] **Step 1: Write the failing test**

`tests/memories-query.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  groupMemoriesByPrompt, PERSONALITY_PROMPTS, PROMPT_QUESTION,
} from '@/lib/db/queries/memories'
import type { Story } from '@/lib/db/repos'

function story(over: Partial<Story>): Story {
  return {
    id: 'id', tenantId: 't', subjectType: 'PERSON', subjectId: 'p',
    prompt: 'LIKE', title: null, bodyText: 'body', audioR2Key: null, transcript: null,
    authorUserId: null, aboutYear: null, isUncertain: false,
    createdAt: new Date(), createdBy: null, updatedAt: new Date(),
    deletedAt: null, deletedBy: null, ...over,
  } as Story
}

const MEMBER = { userId: 'u1', role: 'MEMBER' as const }
const CURATOR = { userId: 'u9', role: 'CURATOR' as const }

describe('groupMemoriesByPrompt', () => {
  it('marks an entry editable for its author and for a curator, not for others', () => {
    const stories = [story({ id: 'a', authorUserId: 'u1' }), story({ id: 'b', authorUserId: 'u2' })]
    const asMember = groupMemoriesByPrompt(stories, new Map(), ['LIKE'], MEMBER)
    expect(asMember[0].entries.map((e) => e.canEdit)).toEqual([true, false])
    const asCurator = groupMemoriesByPrompt(stories, new Map(), ['LIKE'], CURATOR)
    expect(asCurator[0].entries.map((e) => e.canEdit)).toEqual([true, true])
  })

  it('returns every requested prompt even when nothing was written', () => {
    const groups = groupMemoriesByPrompt([], new Map(), PERSONALITY_PROMPTS, MEMBER)
    expect(groups.map((g) => g.prompt)).toEqual(['LIKE', 'FUN', 'SAYING'])
    expect(groups.every((g) => g.entries.length === 0)).toBe(true)
    expect(groups[0].question).toBe(PROMPT_QUESTION.LIKE)
  })

  it('files each entry under its own prompt and ignores prompts not asked for', () => {
    const groups = groupMemoriesByPrompt([
      story({ id: 'a', prompt: 'LIKE', bodyText: 'laughs' }),
      story({ id: 'b', prompt: 'FUN', bodyText: 'fishes' }),
      story({ id: 'c', prompt: 'STORY', bodyText: 'long one' }),
    ], new Map(), PERSONALITY_PROMPTS, MEMBER)
    expect(groups.find((g) => g.prompt === 'LIKE')!.entries.map((e) => e.id)).toEqual(['a'])
    expect(groups.find((g) => g.prompt === 'FUN')!.entries.map((e) => e.id)).toEqual(['b'])
    expect(groups.some((g) => g.prompt === 'STORY')).toBe(false)
  })

  it('resolves the byline from the author map and leaves it null when unknown', () => {
    const groups = groupMemoriesByPrompt([
      story({ id: 'a', authorUserId: 'u1' }),
      story({ id: 'b', authorUserId: 'u2' }),
    ], new Map([['u1', 'Aunt Mary']]), ['LIKE'], MEMBER)
    expect(groups[0].entries.map((e) => e.authorName)).toEqual(['Aunt Mary', null])
  })

  it('reports an audio entry as having audio and carries its transcript', () => {
    const groups = groupMemoriesByPrompt(
      [story({ audioR2Key: 'k/1.webm', transcript: 'that is about the size of it' })],
      new Map(), ['LIKE'], MEMBER)
    expect(groups[0].entries[0]).toMatchObject({
      hasAudio: true, transcript: 'that is about the size of it',
    })
  })

  it('carries the uncertainty flag and the year through', () => {
    const groups = groupMemoriesByPrompt(
      [story({ isUncertain: true, aboutYear: 1961 })], new Map(), ['LIKE'], MEMBER)
    expect(groups[0].entries[0]).toMatchObject({ isUncertain: true, aboutYear: 1961 })
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/memories-query.test.ts`
Expected: FAIL — cannot resolve `@/lib/db/queries/memories`.

- [ ] **Step 3: Write the module**

`src/lib/db/queries/memories.ts`:

```ts
import { inArray } from 'drizzle-orm'
import { appUser } from '../schema'
import type { TenantTx } from '../tenant'
import { storyRepo, type Story, type StoryPrompt } from '../repos'
// From db/queries, NOT from the actions layer — tests/import-boundary.test.ts
// forbids src/lib/db/** importing src/lib/actions/**.
import { mayEditStory, type StoryViewer } from './story-permissions'

/** Personality asks the short, characterful questions; Stories asks the long
 *  one. Two lists over one table — the tab a memory appears under is decided
 *  by its prompt, not by a second storage location. */
export const PERSONALITY_PROMPTS: StoryPrompt[] = ['LIKE', 'FUN', 'SAYING']
export const STORY_PROMPTS: StoryPrompt[] = ['STORY']

export const PROMPT_QUESTION: Record<StoryPrompt, string> = {
  LIKE: 'What were they like?',
  FUN: 'What did they do for fun?',
  SAYING: 'Things they always said',
  STORY: 'A story about them',
}

export type MemoryEntry = {
  id: string
  title: string | null
  body: string
  authorName: string | null
  aboutYear: number | null
  isUncertain: boolean
  hasAudio: boolean
  transcript: string | null
}

export type PromptGroup = { prompt: StoryPrompt; question: string; entries: MemoryEntry[] }

// One group per REQUESTED prompt, always — including prompts nobody has
// answered. The panel renders prompts, not rows: an unanswered prompt still
// shows its question and its invitation, which is the whole point of the
// design. Filtering empty groups out here would quietly remove the feature.
export function groupMemoriesByPrompt(
  stories: Story[], authorNames: Map<string, string>,
  prompts: StoryPrompt[], viewer: StoryViewer,
): PromptGroup[] {
  return prompts.map((prompt) => ({
    prompt,
    question: PROMPT_QUESTION[prompt],
    entries: stories.filter((s) => s.prompt === prompt).map((s) => ({
      id: s.id,
      title: s.title,
      body: s.bodyText ?? '',
      authorName: (s.authorUserId && authorNames.get(s.authorUserId)) || null,
      aboutYear: s.aboutYear,
      isUncertain: s.isUncertain,
      hasAudio: s.audioR2Key !== null,
      transcript: s.transcript,
      // The same predicate the action layer asserts with — see Task 3.
      canEdit: mayEditStory(s, viewer),
    })),
  }))
}

export async function getMemoriesForPerson(
  tx: TenantTx, personId: string, prompts: StoryPrompt[], viewer: StoryViewer,
): Promise<PromptGroup[]> {
  const stories = await storyRepo.listForPerson(tx, personId)
  const authorIds = [...new Set(stories.map((s) => s.authorUserId).filter((v): v is string => v !== null))]
  const names = new Map<string, string>()
  if (authorIds.length > 0) {
    // app_user is an infra table with no tenant_id and no RLS (see schema.ts's
    // auth/infrastructure section), so this is a plain id lookup — the tenant
    // scoping that matters already happened when the stories were selected.
    const rows = await tx.select({ id: appUser.id, displayName: appUser.displayName })
      .from(appUser).where(inArray(appUser.id, authorIds))
    for (const r of rows) names.set(r.id, r.displayName)
  }
  return groupMemoriesByPrompt(stories, names, prompts)
}
```

- [ ] **Step 4: Run the test**

Run: `npx vitest run tests/memories-query.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Full suite, typecheck, lint**

Run: `npm test && npx tsc --noEmit && npx eslint .`

- [ ] **Step 6: Commit**

```bash
git add src/lib/db/queries/memories.ts tests/memories-query.test.ts
git commit -m "feat: memories grouped by prompt with bylines"
```

---

### Task 5: `buildInfoRows`

**Files:**
- Create: `src/lib/domain/info-rows.ts`
- Modify: `src/app/(authed)/person/[id]/details/labels.ts`
- Test: `tests/info-rows.test.ts`

**Interfaces:**
- Consumes: `PersonBundle` from `@/lib/db/queries/profile`, `pickPreferred` from the same module, `formatDateFields` from `@/lib/domain/date-display`, `fullNameOf` from `details/labels.ts`.
- Produces:
  ```ts
  // AMENDMENT 3: place and description are SEPARATE fields. The original
  // sketch had one `detail` that fell back to the description, which is what
  // wiped saved descriptions and wrote prose into place/date columns.
  export type InfoRow = {
    key: string; label: string
    value: string | null          // the date only; null means "not recorded yet"
    place: string | null          // the place text, or null
    description: string | null    // the free text, never folded into the two above
    eventId: string | null        // null for name and marital-status rows
    isUncertain: boolean
    alsoRecorded: string[]
  }
  export type InfoGroup = { heading: string; rows: InfoRow[] }
  export const ALWAYS_SHOWN: string[] // ['BIRTH','DEATH','RESIDENCE','OCCUPATION','EDUCATION']
  export function buildInfoRows(bundle: PersonBundle, maritalText: string): InfoGroup[]
  ```
  Task 7's `InfoPanel` renders `InfoGroup[]` and nothing else.

**Row labels, exactly** — add to `details/labels.ts` as `INFO_ROW_LABEL`:

```ts
export const INFO_ROW_LABEL: Record<string, string> = {
  BIRTH: 'Born', DEATH: 'Died', BURIAL: 'Buried',
  RESIDENCE: 'Lived', OCCUPATION: 'Worked', MILITARY: 'Served',
  EDUCATION: 'School', IMMIGRATION: 'Came from',
  NATURALIZATION: 'Naturalized', MARRIAGE: 'Married', OTHER: 'Something else',
}
```

Also in `labels.ts`, drop NATURALIZATION from the add picker, following the DIVORCE precedent already documented there:

```ts
export const ADD_FACT_TYPE_ORDER: Event['type'][] =
  EVENT_TYPE_ORDER.filter((type) => type !== 'DIVORCE' && type !== 'NATURALIZATION')
```

Leave `EVENT_TYPE_ORDER` untouched — it is the DISPLAY list, and removing NATURALIZATION from it would hide records already in the database rather than merely stopping new ones.

- [ ] **Step 1: Write the failing test**

`tests/info-rows.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { getPersonBundleForDetails } from '@/lib/db/queries/profile'
import { buildInfoRows, ALWAYS_SHOWN } from '@/lib/domain/info-rows'
import { _addEvent } from '@/lib/actions/person'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { resetDomainTables } from './helpers/db'

let fixture: SullivanRefs
beforeEach(async () => {
  await resetDomainTables()
  fixture = await seedSullivanFixture()
})

async function rowsFor(personId: string) {
  return withTenant(fixture.tenantId, async (tx) => {
    const bundle = (await getPersonBundleForDetails(tx, personId))!
    return buildInfoRows(bundle, 'Married').flatMap((g) => g.rows)
  })
}

describe('buildInfoRows', () => {
  it('always shows the five core rows, marking the unrecorded ones', async () => {
    const rows = await rowsFor(fixture.people.emma)
    for (const key of ALWAYS_SHOWN) {
      expect(rows.find((r) => r.key === key), `${key} row missing`).toBeDefined()
    }
    const school = rows.find((r) => r.key === 'EDUCATION')!
    expect(school.value).toBeNull()
  })

  it('omits a non-core category that has no records', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.some((r) => r.key === 'NATURALIZATION')).toBe(false)
  })

  it('shows a non-core category once it has one', async () => {
    await withTenant(fixture.tenantId, (tx) => _addEvent(tx, {
      tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
      type: 'NATURALIZATION', date: { text: '1931' },
    } as Parameters<typeof _addEvent>[1]))
    const rows = await rowsFor(fixture.people.emma)
    const nat = rows.find((r) => r.key === 'NATURALIZATION')
    expect(nat?.value).toContain('1931')
  })

  it('puts the preferred assertion in the row and the rest in alsoRecorded', async () => {
    const rows = await rowsFor(fixture.people.emma)
    const born = rows.find((r) => r.key === 'BIRTH')!
    expect(born.value).not.toBeNull()
    expect(Array.isArray(born.alsoRecorded)).toBe(true)
  })

  it('includes a Known as row from the preferred name', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.find((r) => r.key === 'KNOWN_AS')?.value).toBeTruthy()
  })

  it('includes the marital status it was handed', async () => {
    const rows = await rowsFor(fixture.people.emma)
    expect(rows.find((r) => r.key === 'MARITAL')?.value).toBe('Married')
  })
})
```

Before running this, **read `src/lib/fixtures/sullivan.ts` and `src/lib/actions/person.ts`** to confirm the exact `_addEvent` signature and the fixture's person keys, and adjust the two call sites above to match. The assertions are the contract; the call shapes must match the real code.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/info-rows.test.ts`
Expected: FAIL — cannot resolve `@/lib/domain/info-rows`.

- [ ] **Step 3: Write the module**

`src/lib/domain/info-rows.ts`:

```ts
import type { PersonBundle } from '@/lib/db/queries/profile'
import { pickPreferred } from '@/lib/db/queries/profile'
import { formatDateFields } from '@/lib/domain/date-display'
import { fullNameOf, INFO_ROW_LABEL, NAME_TYPE_LABEL } from
  '@/app/(authed)/person/[id]/details/labels'

// AMENDMENT 3 (see the Amendments section): `place` and `description` are
// separate fields, and neither `value` nor `place` ever falls back to the
// description. The original sketch's single `detail` field did, and that
// fallback is what emptied a saved description on every edit and wrote prose
// into date_text/place_text for an event with no date.
export type InfoRow = {
  key: string
  label: string
  /** null means "not recorded yet" — the renderer turns that into the
   *  invitation copy rather than an empty cell. For an event-backed row this
   *  is the date only (or the 'Recorded' placeholder), never the description:
   *  the edit form's date input is seeded straight from it. */
  value: string | null
  place: string | null
  description: string | null
  eventId: string | null
  isUncertain: boolean
  alsoRecorded: string[]
}
export type InfoGroup = { heading: string; rows: InfoRow[] }

// The five categories that render even when empty. Everything else appears
// only once it has a record. Without this split a newly added person opens on
// a dozen "Not recorded yet" rows and reads as a form to complete rather than
// a page about someone — the whole point of showing empty rows is that a
// SHORT list of gaps is an invitation.
export const ALWAYS_SHOWN = ['BIRTH', 'DEATH', 'RESIDENCE', 'OCCUPATION', 'EDUCATION']

// These two lists are NOT exhaustive over `event_type` — MARRIAGE and DIVORCE
// are in neither, because the MARITAL row is the derived status rather than an
// event. That gap is why buildInfoRows needs a catch-all over any type on
// record that neither list names: without one, a person-subject MARRIAGE goes
// into the database and renders nowhere, which is exactly what shipped.
const VITALS = ['BIRTH', 'DEATH', 'BURIAL'] as const
const LIFE = ['RESIDENCE', 'OCCUPATION', 'MILITARY', 'EDUCATION',
  'IMMIGRATION', 'NATURALIZATION', 'OTHER'] as const

/** One category's row: the preferred assertion fills it, every other
 *  assertion for the same category becomes an "also recorded" line. Exactly
 *  pickPreferred's existing rule (flagged is_preferred, else oldest) — the
 *  same rule the query layer already uses, moved somewhere a test can reach it. */
function eventRow(key: string, bundle: PersonBundle): InfoRow | null {
  const rows = bundle.events.filter((e) => e.type === key)
  const label = INFO_ROW_LABEL[key] ?? key
  if (rows.length === 0) {
    return ALWAYS_SHOWN.includes(key)
      ? {
          key, label, value: null, place: null, description: null,
          eventId: null, isUncertain: false, alsoRecorded: [],
        }
      : null
  }
  const primary = pickPreferred(rows)!
  const placeOf = (id: string | null) => (id && bundle.eventPlaces[id]?.rawText) || null
  return {
    key,
    label,
    // AMENDMENT 3: no `|| primary.description` here and no `?? description`
    // below. 'Recorded' is a placeholder for "no date given", not a
    // description fallback; description gets its own field.
    value: formatDateFields(primary) || 'Recorded',
    place: placeOf(primary.placeId),
    description: primary.description ?? null,
    eventId: primary.id,
    isUncertain: primary.isUncertain,
    alsoRecorded: rows.filter((r) => r.id !== primary.id)
      .map((r) => [formatDateFields(r) || 'no date given', placeOf(r.placeId)]
        .filter(Boolean).join(' · ')),
  }
}

export function buildInfoRows(bundle: PersonBundle, maritalText: string): InfoGroup[] {
  const preferredName = pickPreferred(bundle.names)
  const nameRows: InfoRow[] = []
  if (preferredName) {
    nameRows.push({
      key: 'KNOWN_AS', label: 'Known as', value: fullNameOf(preferredName),
      place: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
    })
  }
  for (const n of bundle.names) {
    if (preferredName && n.id === preferredName.id) continue
    nameRows.push({
      key: `NAME_${n.id}`, label: NAME_TYPE_LABEL[n.type], value: fullNameOf(n),
      place: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
    })
  }

  const vitals = VITALS.map((k) => eventRow(k, bundle)).filter((r): r is InfoRow => r !== null)
  const life = LIFE.map((k) => eventRow(k, bundle)).filter((r): r is InfoRow => r !== null)

  // CATCH-ALL. VITALS and LIFE are hand-written and between them miss MARRIAGE
  // and DIVORCE, so any type on record that neither names still gets a row.
  // Nothing may be unrenderable: a fact with no row has no edit form either,
  // because the form is attached to the row.
  const named = new Set<string>([...VITALS, ...LIFE])
  for (const key of [...new Set(bundle.events.map((e) => e.type))]
    .filter((t) => !named.has(t)).sort()) {
    const row = eventRow(key, bundle)
    if (row) life.push(row)
  }

  // maritalText is passed in, not derived: maritalStatusText already owns that
  // derivation and a second copy here would drift from it.
  life.unshift({
    key: 'MARITAL', label: INFO_ROW_LABEL.MARRIAGE, value: maritalText,
    place: null, description: null, eventId: null, isUncertain: false, alsoRecorded: [],
  })

  return [
    { heading: 'Names', rows: nameRows },
    { heading: 'Vitals', rows: vitals },
    { heading: 'Life', rows: life },
  ]
}
```

`PersonBundle`'s exact field names (`events`, `names`, `eventPlaces`) are as of `src/lib/db/queries/profile.ts:395-420` — read that function before writing this and match what it actually returns.

- [ ] **Step 4: Run the test**

Run: `npx vitest run tests/info-rows.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Full suite, typecheck, lint**

Run: `npm test && npx tsc --noEmit && npx eslint .`

- [ ] **Step 6: Commit**

```bash
git add src/lib/domain/info-rows.ts "src/app/(authed)/person/[id]/details/labels.ts" tests/info-rows.test.ts
git commit -m "feat: labelled Info rows, and Naturalization leaves the add picker"
```

---

### Task 6: The tab shell

**Files:**
- Create: `src/app/(authed)/person/[id]/details/_components/TabBar.tsx`
- Create: `src/app/(authed)/person/[id]/details/_components/TabBar.module.css`
- Modify: `src/app/(authed)/person/[id]/details/page.tsx`
- Delete: `src/app/(authed)/person/[id]/details/_components/HistoryList.tsx`

**Interfaces:**
- Produces: `type TabKey = 'info' | 'personality' | 'stories'`; `TABS: { key: TabKey; label: string }[]`; `<TabBar personId active={TabKey} counts={Record<TabKey, number | null>} />`. Task 7 mounts panels behind these keys; Project 4 appends a `photos` entry to `TABS`.

- [ ] **Step 1: Write the tab bar**

```tsx
import Link from 'next/link'
import styles from './TabBar.module.css'

export type TabKey = 'info' | 'personality' | 'stories'

// One list, appended to when a tab is built — Project 4's Photos tab is an
// entry here, not markup edited in three places.
export const TABS: { key: TabKey; label: string }[] = [
  { key: 'info', label: 'Info' },
  { key: 'personality', label: 'Personality' },
  { key: 'stories', label: 'Stories' },
]

// A <nav> of links, not the ARIA tab pattern. These ARE links to distinct
// URLs; the WAI tab pattern wants roving arrow-key focus and aria-selected on
// elements that are not links, and telling a screen reader "tab" while the
// thing behaves as navigation is worse than describing it accurately.
export function TabBar({ personId, active, counts }: {
  personId: string
  active: TabKey
  counts: Record<TabKey, number | null>
}) {
  return (
    <nav className={styles.bar} aria-label="Sections">
      {TABS.map(({ key, label }) => (
        <Link
          key={key}
          href={`/person/${personId}/details?tab=${key}`}
          className={key === active ? `${styles.tab} ${styles.active}` : styles.tab}
          aria-current={key === active ? 'page' : undefined}
        >
          {label}
          {counts[key] !== null && <span className={styles.count}>{counts[key]}</span>}
        </Link>
      ))}
    </nav>
  )
}
```

- [ ] **Step 2: Write the stylesheet**

`TabBar.module.css` — an underline bar that scrolls sideways below 900px:

```css
.bar {
  display: flex;
  gap: var(--space-5);
  border-bottom: 2px solid var(--color-border);
  margin-bottom: var(--space-5);
  overflow-x: auto;
  scroll-snap-type: x proximity;
  /* At 390px with the app's 18px floor about three labels fit. The mask is
     what tells the reader there are more — labels never shrink, because the
     font floor is not negotiable on this page. */
  -webkit-mask-image: linear-gradient(90deg, #000 88%, transparent 100%);
  mask-image: linear-gradient(90deg, #000 88%, transparent 100%);
}

@media (min-width: 900px) {
  .bar { overflow-x: visible; -webkit-mask-image: none; mask-image: none; }
}

.tab {
  flex: 0 0 auto;
  scroll-snap-align: start;
  padding: var(--space-3) var(--space-1);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
  text-decoration: none;
  white-space: nowrap;
}

.active { color: var(--color-accent); box-shadow: inset 0 -3px 0 var(--color-accent); }

.tab:focus-visible { outline: 3px solid var(--color-focus-ring); outline-offset: 2px; }

.count { color: var(--color-text-secondary); font-weight: var(--font-weight-regular); margin-left: var(--space-2); }
```

- [ ] **Step 3: Rework the page**

In `page.tsx`: accept `searchParams`, resolve the tab, render `PageHeader` → removal banner → `TabBar` → the active panel → the danger zone.

```tsx
export default async function PersonDetailsPage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string }>
}) {
  // …existing auth + bundle fetch, unchanged…
  const { tab } = await searchParams
  // An unknown or mistyped tab lands on Info rather than 404ing.
  const active: TabKey = TABS.some((t) => t.key === tab) ? (tab as TabKey) : 'info'
```

Remove the `HistoryList` import and its render. **Keep** the `listPersonHistory` call and `findRemovalRevision` — the removal-undo banner reads history directly and is not part of the deleted section.

The danger zone block moves below the tab panel, unchanged otherwise.

- [ ] **Step 4: Delete the History component**

```bash
git rm "src/app/(authed)/person/[id]/details/_components/HistoryList.tsx"
```

`/app/activity` renders the same revision log and already refuses non-curators (`activity/page.tsx:59`).

- [ ] **Step 5: Typecheck, lint, full suite**

Run: `npx tsc --noEmit && npx eslint . && npm test`
Expected: green. The page will not render meaningfully until Task 7 supplies the panels — that is expected; do not stub panels with placeholder text that ships.

- [ ] **Step 6: Commit**

```bash
git add -A "src/app/(authed)/person/[id]/details"
git commit -m "feat: tabbed details page, and the History section goes"
```

---

### Task 7: The three panels

**Files:**
- Create: `details/_components/InfoPanel.tsx`
- Create: `details/_components/MemoriesPanel.tsx`
- Create: `details/_components/MemoryForm.tsx`
- Create: `details/_components/panels.module.css`
- Modify: `details/_components/actions.ts`
- Modify: `details/page.tsx` (mount the panels)

**Interfaces:**
- Consumes: `InfoGroup[]` from Task 5; `PromptGroup[]`, `PERSONALITY_PROMPTS`, `STORY_PROMPTS`, `getMemoriesForPerson` from Task 4; `addStoryAction` / `updateStoryAction` / `removeStoryAction` from Task 3.
- Produces: `submitAddMemory`, `submitEditMemory`, `submitRemoveMemory` in `actions.ts`, following the existing `DetailsFormState` shape.

- [ ] **Step 1: Add the server actions**

In `details/_components/actions.ts`, following the existing wrappers exactly — each one calls `revalidatePath(detailsPath(personId))` on success, for the reason the file's own comment block at line 18 gives:

```ts
export async function submitAddMemory(
  _prevState: DetailsFormState, formData: FormData,
): Promise<DetailsFormState> {
  const personId = String(formData.get('personId') ?? '')
  const prompt = formData.get('prompt') as StoryPrompt
  const bodyText = String(formData.get('bodyText') ?? '')
  const yearRaw = String(formData.get('aboutYear') ?? '').trim()
  const result = await addStoryAction({
    personId,
    prompt,
    title: optionalText(formData, 'title'),
    bodyText,
    aboutYear: /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : undefined,
    isUncertain: formData.get('isUncertain') === 'on',
  })
  if (!result.ok) return { error: result.error }
  revalidatePath(detailsPath(personId))
  return OK
}
```

Write `submitEditMemory` and `submitRemoveMemory` the same way, against `updateStoryAction` and `removeStoryAction`.

Also add an `isUncertain` checkbox to the existing `submitAddFact` and `submitEditFact` wrappers, passing it through to `addEventAction` / `updateEventAction` (which needs `isUncertain` threading through `AddEventInput` / `EventPatch` in `src/lib/actions/person.ts` and `eventRepo`).

- [ ] **Step 2: Write `InfoPanel`**

A server component over `InfoGroup[]` and nothing else — all the logic is in Task 5.

```tsx
import type { InfoGroup } from '@/lib/domain/info-rows'
import { EditFactForm } from './EditFactForm'
import { AddFactForm } from './AddFactForm'
import styles from './panels.module.css'

export function InfoPanel({ groups, personId, isRemoved }: {
  groups: InfoGroup[]; personId: string; isRemoved: boolean
}) {
  return (
    <section aria-labelledby="info-heading">
      <h2 id="info-heading" className={styles.srOnly}>Info</h2>
      {groups.filter((g) => g.rows.length > 0).map((group) => (
        <div key={group.heading}>
          <h3 className={styles.groupHeading}>{group.heading}</h3>
          {group.rows.map((row) => (
            <div className={styles.row} key={row.key}>
              <span className={styles.rowLabel}>{row.label}</span>
              <div className={styles.rowValue}>
                {row.value === null ? (
                  // AMENDMENT 4: a real link to the add disclosure, not inert
                  // text. Copy that says "add it" has to do that.
                  <a className={styles.emptyLink} href="#add-information">Not recorded yet — add it</a>
                ) : (
                  // The summary IS the value, so clicking the value opens the
                  // form in place. No permanent per-row "Edit" control — that
                  // is what made this page read as administrative.
                  <details className={styles.rowEdit}>
                    <summary className={styles.rowSummary}>
                      {row.value}
                      {row.isUncertain && <span className={styles.pill}>not certain</span>}
                      {row.place && <span className={styles.rowDetail}>{row.place}</span>}
                      {row.description && <span className={styles.rowDetail}>{row.description}</span>}
                    </summary>
                    {!isRemoved && row.eventId && (
                      // The key is load-bearing: EditFactForm's inputs are
                      // uncontrolled, and a Server Action's re-render preserves
                      // this instance. Without a key covering EVERY seed value
                      // a disclosure left open across a save keeps showing
                      // stale text while the row above it updates correctly.
                      <EditFactForm
                        key={`${row.value}|${row.place ?? ''}|${row.description ?? ''}|${row.isUncertain}`}
                        personId={personId}
                        eventId={row.eventId}
                        defaultDate={row.value}
                        defaultPlace={row.place ?? ''}
                        defaultDescription={row.description ?? ''}
                        defaultIsUncertain={row.isUncertain}
                      />
                    )}
                  </details>
                )}
                {row.alsoRecorded.length > 0 && (
                  <ul className={styles.alsoRecorded}>
                    {row.alsoRecorded.map((text, i) => (
                      <li key={i}>Also recorded: {text}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
      {/* AMENDMENT 4: a CLOSED disclosure, not a permanently mounted form.
          Hidden entirely for a removed person — the action layer refuses the
          write (requireLivePerson) and this is what stops the user reaching
          that dead end. The id sits on the BODY, not the <details>, because
          navigating to a fragment inside a closed <details> is what makes a
          browser open it. The Names group gets the same treatment with a
          "+ Add a name" summary around AddNameForm. */}
      {!isRemoved && (
        <details className={styles.addFactSlot}>
          <summary className={styles.invite}>+ Add information</summary>
          <div className={styles.addBody} id="add-information">
            <AddFactForm personId={personId} />
          </div>
        </details>
      )}
    </section>
  )
}
```

`EditFactForm`'s current props are `personId`, `eventId`, `defaultDate`, `defaultPlace`, `defaultDescription` — read the file and pass what it actually takes, including any `isUncertain` prop you added in Step 1.

**Rows without an `eventId` still need their own editing — do not leave them as plain text.** Name rows and the `MARITAL` row are built with `eventId: null`, so the `EditFactForm` branch above never fires for them. Three existing, working components handle exactly these and currently have no other caller anywhere in `src/app`; Task 6 removed their last mount point, so failing to re-mount them here **deletes shipped functionality**:

| Component | What it does | Where it goes in Info |
|---|---|---|
| `MaritalStatusForm` | sets the marital-status override, or clears it back to derived | the `MARITAL` row's edit disclosure |
| `AddNameForm` | adds a nickname, religious, anglicized or alternate name | below the Names group |
| `MakePreferredButton` | promotes a name to the displayed one | on each non-preferred name row |

Mount all three. They are re-mounted as they are, not rewritten — `submitMaritalStatus`, `submitAddName` and `submitMakePreferred` in `actions.ts` already work and are already covered by tests. `MaritalStatusForm` needs `personId` and `current={bundle.person.maritalStatusOverride}`, so `InfoPanel` takes those as props alongside `groups`. Hide all three when `isRemoved`, matching every other write affordance on this page.

Without this, `submitMaritalStatus`, `submitAddName` and `submitMakePreferred` become dead code reachable from nowhere, and `married-name/page.tsx`'s comment — which promises the maiden-name result "stays reachable any time" through the names UI — becomes false.

- [ ] **Step 3: Write `MemoriesPanel`**

A server component over `PromptGroup[]`. Used by both personal tabs — the prompts differ, the rendering does not.

```tsx
import type { PromptGroup } from '@/lib/db/queries/memories'
import { MemoryForm } from './MemoryForm'
import styles from './panels.module.css'

export function MemoriesPanel({ groups, personId, isRemoved }: {
  groups: PromptGroup[]; personId: string; isRemoved: boolean
}) {
  return (
    <section>
      {/* Every group renders, including empty ones. A prompt nobody has
          answered still asks its question — that empty state is the feature,
          not a fallback. */}
      {groups.map((group) => (
        <div key={group.prompt} className={styles.promptGroup}>
          <h2 className={styles.prompt}>{group.question}</h2>

          {group.entries.map((entry) => (
            <div key={entry.id} className={styles.entry}>
              {entry.title && <h3 className={styles.entryTitle}>{entry.title}</h3>}
              {entry.hasAudio && (
                // Playback is Project 3. Until then a recording is announced
                // and its transcript carries the content — do NOT build a
                // player here.
                <p className={styles.audioNote}>A recording — transcript below.</p>
              )}
              <p className={styles.entryBody}>{entry.transcript ?? entry.body}</p>
              <p className={styles.byline}>
                {entry.authorName && <>— {entry.authorName}</>}
                {entry.aboutYear && <> · about {entry.aboutYear}</>}
                {entry.isUncertain && <span className={styles.pill}>not certain</span>}
              </p>
            </div>
          ))}

          {!isRemoved && (
            <details className={styles.addDisclosure}>
              <summary className={styles.invite}>
                {group.entries.length === 0
                  ? "Nobody's written one down yet. Add the first"
                  : 'Add another'}
              </summary>
              <MemoryForm personId={personId} prompt={group.prompt} />
            </details>
          )}
        </div>
      ))}
    </section>
  )
}
```

Editing and removing an existing entry are per-entry disclosures wrapping `MemoryForm` in edit mode, rendered only when `entry.canEdit` is true — the value Task 4 computed with `mayEditStory`, which is the same rule `_assertMayEditStory` enforces server-side. The server check is the boundary; this only stops a user reaching a dead end. Do not re-derive the rule here.

- [ ] **Step 4: Write `MemoryForm`**

A client component: a hidden `prompt` field, an optional `title` (shown only for the `STORY` prompt, where entries have headings), a `bodyText` textarea, an optional four-digit `aboutYear`, and an `isUncertain` checkbox. Follow `AddFactForm`'s `formKey` remount pattern (`AddFactForm.tsx:29-34`) so a successful save clears the form — without it the just-typed text sits there reading as "did that save?".

- [ ] **Step 5: Mount the panels**

In `page.tsx`, fetch per tab inside the existing `withTenant` block. The viewer comes from what the page already resolved — `user.id` and `memberships[0].role`:

```tsx
const viewer: StoryViewer = { userId: user.id, role: first.role }
// Only the active tab's data is fetched — a reader who never opens Stories
// never pays for the query.
const memories = active === 'info' ? [] : await getMemoriesForPerson(
  tx, id, active === 'personality' ? PERSONALITY_PROMPTS : STORY_PROMPTS, viewer,
)
```

`counts` for `TabBar` is `null` for Info and the entry total for each memories tab. Getting a count for the tab you are *not* on needs its rows, which defeats the per-tab fetch above — so pass `null` for any tab whose data was not loaded, and `TabBar` omits the number. A count that appears only on the active tab is honest; a count that costs two extra queries on every page load is not.

`MemoriesPanel` needs no permission prop — each entry already carries `canEdit` from Task 4.

- [ ] **Step 6: Typecheck, lint, full suite**

Run: `npx tsc --noEmit && npx eslint . && npm test`
Expected: green, no test file edited.

- [ ] **Step 7: Commit**

```bash
git add -A "src/app/(authed)/person/[id]/details" src/lib/actions/person.ts src/lib/db/repos/events.ts
git commit -m "feat: Info, Personality and Stories panels"
```

---

### Task 8: Verify in a browser

**Files:** none modified.

- [ ] **Step 1: Start the app**

Run: `npm run dev`. Use `scripts/qa-session.ts` to obtain an authenticated session — read it first; it exists for exactly this.

- [ ] **Step 2: Desktop, a person with records**

At ≥1000px on `/person/<id>/details`, confirm: three tabs, Info active; labelled rows grouped Names / Vitals / Life; the five core rows present with unrecorded ones reading `Not recorded yet — add it`; no Naturalization row unless that person has one; no History section; Remove below the tabs.

- [ ] **Step 3: Tab navigation**

Click Personality — URL becomes `?tab=personality`, the panel changes, the back button returns to Info. Visit `?tab=nonsense` directly and confirm Info renders rather than a 404.

- [ ] **Step 4: The empty state**

Create a fresh person and open Personality and Stories. Confirm **every prompt renders its question with an invitation** even though nothing is written. This is the state the design is most about — if it renders as a blank panel, the feature is not built.

- [ ] **Step 5: Write, edit and remove a memory**

Add one under "What were they like?". Confirm it appears with your name as the byline. Edit it. Flag it `not certain` and confirm the pill. Remove it and confirm it disappears from the page; then confirm the row still exists with `deleted_at` set:

```bash
psql "$DATABASE_URL" -Atc "select count(*) from story where deleted_at is not null"
```

- [ ] **Step 6: Phone width**

At 390px: the tab row scrolls sideways, labels are full size, the right edge fades, and the page has no horizontal scrollbar. Use `scripts/qa-viewport.js` — Chrome's window minimum is above 390px, so a resized window will not tell you the truth.

- [ ] **Step 7: Report**

State what was confirmed and what failed. No commit — this task changes no files.

---

## Out of scope

- `event.attributes` and per-category capture forms (Project 2).
- Recording, uploading or playing audio (Project 3). The panel shows a transcript when one exists; nothing creates one.
- Photos (Project 4).
- Resolving or merging competing assertions.
- `source` creation UI.
- `person.notes`, which is captured on the create form and rendered nowhere.
