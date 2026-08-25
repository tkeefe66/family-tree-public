# Audio Ingest — Phase 1 (Personality/Stories/Contacts) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a member record or upload audio about a person, transcribe it,
have Claude propose Personality/Stories/Contacts facts from the transcript,
and let a human accept/edit/reject each proposed fact before anything
commits to the real tables.

**Architecture:** Upload goes straight from the browser to R2 via a
presigned URL. A Server Action confirms the upload, creates a `source` row
and a `recording` row, and kicks off a detached background task in the same
long-running container. The task transcribes (Whisper), extracts structured
suggestions (Claude Opus 5, structured output), and writes them as
`ingest_suggestion` rows. A polling sweep catches anything stuck past a
container restart. A review screen shows suggestions grouped by section;
Accept/Edit commits through the existing `storyRepo`/`contactRepo`, never a
raw table write.

**Tech Stack:** Next.js 16 App Router (Server Actions), drizzle-orm,
Postgres 18 (RLS), Cloudflare R2 (`@aws-sdk/client-s3` +
`@aws-sdk/s3-request-presigner`, new), OpenAI Whisper API (new, raw fetch —
no SDK dependency added for one endpoint), `@anthropic-ai/sdk` (new, Claude
Opus 5 structured output), vitest.

**Spec:** `docs/superpowers/specs/2026-08-24-audio-ingest-design.md`

## Global Constraints

- Every mutating repo method takes a required `Actor` (`src/lib/db/repos/actor.ts`); every `*Create` type intersects `CreatedBy`.
- Never write a domain table directly from the pipeline or from ingest actions — every commit goes through the existing repo for that table (`storyRepo`, `contactRepo`).
- Never write a route literal outside `src/lib/paths.ts` (`tests/route-literals.test.ts` enforces this).
- Never call `requireMemberAction`/`runInTenant` from a detached background task — both depend on `cookies()`, which a detached task doesn't have. The background task calls `withTenant(tenantId, fn)` directly with a `tenantId` captured before the originating action returns.
- A contact value is never persisted anywhere unencrypted — including a *suggested* one, pre-approval.
- Max recording length: 30 minutes. Max daily recordings per user: 10. Stuck-recording sweep timeout: 15 minutes. (All three are defaults from the spec, tunable — see spec §10.)
- No component-test harness exists (vitest only — no jsdom/Testing Library/Playwright). Backend/library code gets vitest coverage; UI correctness is verified manually per task and captured in a QA doc, matching this codebase's existing `QA-contacts.md`/`QA-invites.md` convention.

---

### Task 1: Schema — `recording`, `ingest_suggestion`, `contact_method.source_id`

**Files:**
- Modify: `src/lib/db/schema.ts`
- Create: a new drizzle migration under `drizzle/` (generated, then hand-edited — see steps)
- Test: `tests/schema.test.ts` (already exists — no edit needed; it iterates `DOMAIN_TABLES` generically)

**Interfaces:**
- Produces: `recording` table, `ingestSuggestion` table, `recordingStatusEnum`, `ingestTargetKindEnum`, `ingestSuggestionStatusEnum`, `ingestConfidenceEnum`, and `contactMethod.sourceId` (nullable) — every later task in this plan depends on these existing.

- [ ] **Step 1: Add the new enums and tables to `src/lib/db/schema.ts`**

Add near the other enums (after `storyPromptEnum` at line 74):

```ts
export const recordingStatusEnum = pgEnum('recording_status', [
  'UPLOADED', 'TRANSCRIBING', 'EXTRACTING', 'READY_FOR_REVIEW', 'FAILED',
])
export const ingestTargetKindEnum = pgEnum('ingest_target_kind', ['STORY', 'CONTACT'])
export const ingestSuggestionStatusEnum = pgEnum('ingest_suggestion_status', ['PENDING', 'ACCEPTED', 'REJECTED'])
export const ingestConfidenceEnum = pgEnum('ingest_confidence', ['HIGH', 'MEDIUM', 'LOW'])
```

Add near the other domain tables (after `story`, before `contactMethod` — line 309):

```ts
export const recording = pgTable('recording', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  sourceId: uuid('source_id').notNull().references(() => source.id),
  audioR2Key: text('audio_r2_key').notNull(),
  durationSeconds: integer('duration_seconds'),
  status: recordingStatusEnum('status').notNull().default('UPLOADED'),
  transcript: text('transcript'),
  errorMessage: text('error_message'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('recording_tenant_person_idx').on(t.tenantId, t.personId)])

export const ingestSuggestion = pgTable('ingest_suggestion', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  recordingId: uuid('recording_id').notNull().references(() => recording.id),
  targetKind: ingestTargetKindEnum('target_kind').notNull(),
  proposedPayload: jsonbValue('proposed_payload').notNull(),
  resolvedPayload: jsonbValue('resolved_payload'),
  confidence: ingestConfidenceEnum('confidence').notNull(),
  status: ingestSuggestionStatusEnum('status').notNull().default('PENDING'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('ingest_suggestion_tenant_recording_idx').on(t.tenantId, t.recordingId)])
```

Add `sourceId` to `contactMethod` (schema.ts:310-328), right after `visibility`:

```ts
  visibility: contactVisibilityEnum('visibility').notNull().default('MEMBERS'),
  sourceId: uuid('source_id').references(() => source.id),
```

Add both new tables to `DOMAIN_TABLES` (schema.ts:460-464):

```ts
export const DOMAIN_TABLES = [
  'person', 'person_name', 'family_union', 'child_link', 'place', 'event',
  'source', 'media', 'media_tag', 'story', 'contact_method', 'contact_access',
  'revision', 'takedown', 'takedown_contact', 'recording', 'ingest_suggestion',
] as const
```

- [ ] **Step 2: Generate the migration**

Run: `npm run db:generate`

This produces the `CREATE TYPE`/`CREATE TABLE`/`ALTER TABLE ... ADD COLUMN source_id`/`CREATE INDEX` statements. **Do not run `npm run db:migrate` yet** — the generated file is missing RLS, which is not something drizzle-kit emits.

- [ ] **Step 3: Read the generated SQL, then hand-append RLS**

Open the new file drizzle-kit created. Confirm it contains exactly: the four new `CREATE TYPE` statements, `CREATE TABLE "recording" (...)`, `CREATE TABLE "ingest_suggestion" (...)`, the FK constraints, the two tenant-leading indexes, and `ALTER TABLE "contact_method" ADD COLUMN "source_id" uuid;` plus its FK. If it contains anything else (e.g. an unrelated column drop), stop and investigate before continuing — do not apply it.

Append this block at the end of the file, following the exact pattern in `drizzle/0018_wealthy_living_mummy.sql:30-44` (RLS for a new domain table — this is boilerplate, not something to improvise per-table):

```sql
--> statement-breakpoint
ALTER TABLE "recording" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "recording" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "recording"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "ingest_suggestion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ingest_suggestion" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "ingest_suggestion"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
```

No grant narrowing is needed for either new table or for `contact_method.source_id` — `ALTER DEFAULT PRIVILEGES ... GRANT SELECT, INSERT, UPDATE ON TABLES` (`scripts/bootstrap-db.ts`) already covers new tables and new columns on existing unnarrowed tables (`contact_method`'s `UPDATE` grant is not column-narrowed today).

- [ ] **Step 4: Apply the migration locally**

Run: `npm run db:migrate`
Expected: succeeds with no errors.

- [ ] **Step 5: Verify the generic schema invariants pick up the new tables**

Run: `npx vitest run tests/schema.test.ts`
Expected: PASS — `recording` and `ingest_suggestion` now satisfy "tenant_id NOT NULL", "tenant-leading index", "RLS enabled/forced/policy", "no DELETE grant" automatically, since they're in `DOMAIN_TABLES`.

- [ ] **Step 6: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat(db): add recording and ingest_suggestion tables, contact_method.source_id"
```

---

### Task 2: RLS isolation test for the new tables

**Files:**
- Create: `tests/ingest-rls-isolation.test.ts`
- Test: itself

**Interfaces:**
- Consumes: `recording`, `ingestSuggestion` from `@/lib/db/schema`; `withTenant` from `@/lib/db/tenant`; `adminQuery`, `resetDomainTables`, `expectRejectsWith` from `./helpers/db` (same helpers `tests/rls-isolation.test.ts` uses).

- [ ] **Step 1: Write the test, following `tests/rls-isolation.test.ts`'s exact four-assertion shape**

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { adminQuery, resetDomainTables, expectRejectsWith } from './helpers/db'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { sql } from 'drizzle-orm'

async function makeTenant(slug: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ($1, $2) RETURNING id`, [`The ${slug} Family`, slug])
  return res.rows[0].id
}

async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}

async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(
    `INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'test recording') RETURNING id`, [tenantId],
  )
  return res.rows[0].id
}

async function makeRecording(tenantId: string, personId: string, sourceId: string): Promise<string> {
  const res = await adminQuery(
    `INSERT INTO recording (tenant_id, person_id, source_id, audio_r2_key, created_by)
     VALUES ($1, $2, $3, 'test/key.webm', gen_random_uuid()) RETURNING id`,
    [tenantId, personId, sourceId],
  )
  return res.rows[0].id
}

describe('ingest RLS isolation', () => {
  let tenantA: string, tenantB: string, personA: string, sourceA: string, recordingA: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantA = await makeTenant('ingest-a')
    tenantB = await makeTenant('ingest-b')
    personA = await makePerson(tenantA)
    sourceA = await makeSource(tenantA)
    recordingA = await makeRecording(tenantA, personA, sourceA)
    await adminQuery(
      `INSERT INTO ingest_suggestion (tenant_id, recording_id, target_kind, proposed_payload, confidence)
       VALUES ($1, $2, 'STORY', '{"prompt":"FUN","bodyText":"test"}', 'HIGH')`,
      [tenantA, recordingA],
    )
  })

  it('withTenant(A) sees only tenant A recordings and suggestions', async () => {
    const rows = await withTenant(tenantA, (tx) => tx.select().from(sql`recording`))
    expect(rows.length).toBe(1)
    const other = await withTenant(tenantB, (tx) => tx.select().from(sql`recording`))
    expect(other.length).toBe(0)
  })

  it('RLS blocks reads with no tenant setting', async () => {
    const res = await db.execute(sql`SELECT count(*) FROM recording`)
    expect(Number(res.rows[0].count)).toBe(0)
  })

  it('RLS blocks writing a recording for another tenant inside a scope', async () => {
    await expectRejectsWith(
      withTenant(tenantA, (tx) => tx.execute(sql`
        INSERT INTO recording (tenant_id, person_id, source_id, audio_r2_key, created_by)
        VALUES (${tenantB}, ${personA}, ${sourceA}, 'x', gen_random_uuid())
      `)),
      /row-level security|policy/i,
    )
  })

  it('app role cannot DELETE a recording even inside a valid scope', async () => {
    await expectRejectsWith(
      withTenant(tenantA, (tx) => tx.execute(sql`DELETE FROM recording WHERE id = ${recordingA}`)),
      /permission denied/i,
    )
  })
})
```

- [ ] **Step 2: Run it**

Run: `npx vitest run tests/ingest-rls-isolation.test.ts`
Expected: PASS, all 4 tests.

- [ ] **Step 3: Commit**

```bash
git add tests/ingest-rls-isolation.test.ts
git commit -m "test(db): RLS isolation for recording and ingest_suggestion"
```

---

### Task 3: `recordingRepo`

**Files:**
- Create: `src/lib/db/repos/recordings.ts`
- Test: `tests/recording-repo.test.ts`

**Interfaces:**
- Consumes: `TenantTx` (`@/lib/db/tenant`), `Actor`, `CreatedBy`, `actorId` (`@/lib/db/repos/actor.ts`), `recording` table (`@/lib/db/schema`).
- Produces:
  ```ts
  export type Recording = typeof recording.$inferSelect
  export type RecordingCreate = Pick<typeof recording.$inferInsert,
    'tenantId' | 'personId' | 'sourceId' | 'audioR2Key' | 'durationSeconds'> & CreatedBy
  export const recordingRepo = {
    async create(tx: TenantTx, input: RecordingCreate): Promise<Recording>
    async get(tx: TenantTx, id: string): Promise<Recording | undefined>
    async markTranscribing(tx: TenantTx, id: string): Promise<void>
    async markExtracting(tx: TenantTx, id: string, transcript: string, durationSeconds: number | null): Promise<void>
    async markReadyForReview(tx: TenantTx, id: string): Promise<void>
    async markFailed(tx: TenantTx, id: string, errorMessage: string): Promise<void>
    async listStuckSince(tx: TenantTx, cutoff: Date): Promise<Recording[]>
  }
  ```
  Later tasks (pipeline, sweep, ingest actions) call these exact methods.

- [ ] **Step 1: Write the failing test**

```ts
// tests/recording-repo.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'recording-repo-t')  RETURNING id`)
  return res.rows[0].id
}
async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`, [tenantId])
  return res.rows[0].id
}

describe('recordingRepo', () => {
  let tenantId: string, personId: string, sourceId: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantId = await makeTenant()
    personId = await makePerson(tenantId)
    sourceId = await makeSource(tenantId)
  })

  it('creates a recording in UPLOADED status and moves it through the pipeline states', async () => {
    const row = await withTenant(tenantId, async (tx) => {
      const created = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: null, createdBy: 'test-user',
      })
      expect(created.status).toBe('UPLOADED')

      await recordingRepo.markTranscribing(tx, created.id)
      let fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('TRANSCRIBING')

      await recordingRepo.markExtracting(tx, created.id, 'hello world', 42)
      fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('EXTRACTING')
      expect(fetched!.transcript).toBe('hello world')
      expect(fetched!.durationSeconds).toBe(42)

      await recordingRepo.markReadyForReview(tx, created.id)
      fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('READY_FOR_REVIEW')
      return fetched!
    })
    expect(row.id).toBeTruthy()
  })

  it('markFailed records the error message', async () => {
    await withTenant(tenantId, async (tx) => {
      const created = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/b.webm', durationSeconds: null, createdBy: 'test-user',
      })
      await recordingRepo.markFailed(tx, created.id, 'transcription timed out')
      const fetched = await recordingRepo.get(tx, created.id)
      expect(fetched!.status).toBe('FAILED')
      expect(fetched!.errorMessage).toBe('transcription timed out')
    })
  })

  it('listStuckSince returns only recordings updated before the cutoff, in TRANSCRIBING or EXTRACTING', async () => {
    await withTenant(tenantId, async (tx) => {
      const stuck = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/c.webm', durationSeconds: null, createdBy: 'test-user',
      })
      await recordingRepo.markTranscribing(tx, stuck.id)
      await tx.execute(sql`UPDATE recording SET updated_at = now() - interval '30 minutes' WHERE id = ${stuck.id}`)

      const fresh = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/d.webm', durationSeconds: null, createdBy: 'test-user',
      })
      await recordingRepo.markTranscribing(tx, fresh.id)

      const done = await recordingRepo.create(tx, {
        tenantId, personId, sourceId, audioR2Key: 'ingest/e.webm', durationSeconds: null, createdBy: 'test-user',
      })
      await recordingRepo.markReadyForReview(tx, done.id)

      const cutoff = new Date(Date.now() - 15 * 60 * 1000)
      const results = await recordingRepo.listStuckSince(tx, cutoff)
      expect(results.map((r) => r.id)).toEqual([stuck.id])
    })
  })
})
```

Note: this test file needs `import { sql } from 'drizzle-orm'` for the raw `UPDATE ... interval` statement.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/recording-repo.test.ts`
Expected: FAIL — `Cannot find module '@/lib/db/repos/recordings'`

- [ ] **Step 3: Write the implementation**

```ts
// src/lib/db/repos/recordings.ts
import { eq, and, lt, inArray } from 'drizzle-orm'
import { recording } from '../schema'
import type { TenantTx } from '../tenant'
import type { CreatedBy } from './actor'

export type Recording = typeof recording.$inferSelect
export type RecordingCreate = Pick<typeof recording.$inferInsert,
  'tenantId' | 'personId' | 'sourceId' | 'audioR2Key' | 'durationSeconds'> & CreatedBy

export const recordingRepo = {
  async create(tx: TenantTx, input: RecordingCreate): Promise<Recording> {
    const [row] = await tx.insert(recording).values({
      tenantId: input.tenantId,
      personId: input.personId,
      sourceId: input.sourceId,
      audioR2Key: input.audioR2Key,
      durationSeconds: input.durationSeconds,
      createdBy: input.createdBy,
    }).returning()
    return row
  },

  async get(tx: TenantTx, id: string): Promise<Recording | undefined> {
    const [row] = await tx.select().from(recording).where(eq(recording.id, id))
    return row
  },

  async markTranscribing(tx: TenantTx, id: string): Promise<void> {
    await tx.update(recording).set({ status: 'TRANSCRIBING', updatedAt: new Date() }).where(eq(recording.id, id))
  },

  async markExtracting(tx: TenantTx, id: string, transcript: string, durationSeconds: number | null): Promise<void> {
    await tx.update(recording)
      .set({ status: 'EXTRACTING', transcript, durationSeconds, updatedAt: new Date() })
      .where(eq(recording.id, id))
  },

  async markReadyForReview(tx: TenantTx, id: string): Promise<void> {
    await tx.update(recording).set({ status: 'READY_FOR_REVIEW', updatedAt: new Date() }).where(eq(recording.id, id))
  },

  async markFailed(tx: TenantTx, id: string, errorMessage: string): Promise<void> {
    await tx.update(recording)
      .set({ status: 'FAILED', errorMessage, updatedAt: new Date() })
      .where(eq(recording.id, id))
  },

  async listStuckSince(tx: TenantTx, cutoff: Date): Promise<Recording[]> {
    return tx.select().from(recording).where(and(
      inArray(recording.status, ['TRANSCRIBING', 'EXTRACTING']),
      lt(recording.updatedAt, cutoff),
    ))
  },
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/recording-repo.test.ts`
Expected: PASS, all 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/repos/recordings.ts tests/recording-repo.test.ts
git commit -m "feat(db): recordingRepo"
```

---

### Task 4: `ingestSuggestionRepo`, including contact-value encryption at rest

**Files:**
- Create: `src/lib/db/repos/ingest-suggestions.ts`
- Test: `tests/ingest-suggestion-repo.test.ts`

**Interfaces:**
- Consumes: `TenantTx`, `Actor`, `attribution` (`@/lib/db/repos/actor.ts`), `ingestSuggestion` table, `encryptContactValue`/`decryptContactValue` (`@/lib/crypto/contact-crypto.ts`).
- Produces:
  ```ts
  export type IngestSuggestion = typeof ingestSuggestion.$inferSelect
  export type StoryProposal = { targetKind: 'STORY'; prompt: string; title: string | null; bodyText: string; aboutYear: number | null; isUncertain: boolean }
  export type ContactProposal = { targetKind: 'CONTACT'; type: string; rawValue: string; visibility: string }
  export type SuggestionProposal = (StoryProposal | ContactProposal) & { confidence: 'HIGH' | 'MEDIUM' | 'LOW' }

  export const ingestSuggestionRepo = {
    async createMany(tx: TenantTx, tenantId: string, recordingId: string, proposals: SuggestionProposal[]): Promise<IngestSuggestion[]>
    async get(tx: TenantTx, id: string): Promise<IngestSuggestion | undefined>
    async listForRecording(tx: TenantTx, recordingId: string): Promise<IngestSuggestion[]>
    async decryptedPayload(row: IngestSuggestion): Promise<Record<string, unknown>>
    async resolve(tx: TenantTx, id: string, status: 'ACCEPTED' | 'REJECTED', resolvedPayload: Record<string, unknown> | null, actor: Actor): Promise<IngestSuggestion>
  }
  ```
  `extractSuggestions` (Task 7) produces `SuggestionProposal[]`; the pipeline (Task 8) calls `createMany`; the review screen (Task 13) calls `listForRecording`/`decryptedPayload`/`resolve`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/ingest-suggestion-repo.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo, type SuggestionProposal } from '@/lib/db/repos/ingest-suggestions'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'suggestion-repo-t') RETURNING id`)
  return res.rows[0].id
}
async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`, [tenantId])
  return res.rows[0].id
}

describe('ingestSuggestionRepo', () => {
  let tenantId: string, recordingId: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantId = await makeTenant()
    const personId = await makePerson(tenantId)
    const sourceId = await makeSource(tenantId)
    recordingId = await withTenant(tenantId, (tx) => recordingRepo.create(tx, {
      tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: 60, createdBy: 'test-user',
    })).then((r) => r.id)
  })

  it('creates a mix of STORY and CONTACT suggestions, encrypting the contact value at rest', async () => {
    const proposals: SuggestionProposal[] = [
      { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null, isUncertain: false, confidence: 'HIGH' },
      { targetKind: 'CONTACT', type: 'PHONE_MOBILE', rawValue: '6175550148', visibility: 'MEMBERS', confidence: 'MEDIUM' },
    ]
    const rows = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, proposals))
    expect(rows).toHaveLength(2)

    const contactRow = rows.find((r) => r.targetKind === 'CONTACT')!
    // The raw phone number must never appear in the stored jsonb.
    expect(JSON.stringify(contactRow.proposedPayload)).not.toContain('6175550148')

    const decrypted = await ingestSuggestionRepo.decryptedPayload(contactRow)
    expect(decrypted.rawValue).toBe('6175550148')
  })

  it('resolve() marks status, resolvedBy, resolvedAt and stores resolvedPayload only when provided', async () => {
    const [row] = await withTenant(tenantId, (tx) => ingestSuggestionRepo.createMany(tx, tenantId, recordingId, [
      { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Original text', aboutYear: null, isUncertain: false, confidence: 'HIGH' },
    ]))

    const accepted = await withTenant(tenantId, (tx) => ingestSuggestionRepo.resolve(
      tx, row.id, 'ACCEPTED', { targetKind: 'STORY', prompt: 'FUN', title: null, bodyText: 'Edited text', aboutYear: null, isUncertain: false }, 'reviewer-1',
    ))
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.resolvedBy).toBe('reviewer-1')
    expect(accepted.resolvedAt).toBeTruthy()
    expect((accepted.resolvedPayload as { bodyText: string }).bodyText).toBe('Edited text')
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/ingest-suggestion-repo.test.ts`
Expected: FAIL — `Cannot find module '@/lib/db/repos/ingest-suggestions'`

- [ ] **Step 3: Write the implementation**

```ts
// src/lib/db/repos/ingest-suggestions.ts
import { eq } from 'drizzle-orm'
import { ingestSuggestion } from '../schema'
import type { TenantTx } from '../tenant'
import type { Actor } from './actor'
import { attribution } from './actor'
import { encryptContactValue, decryptContactValue } from '@/lib/crypto/contact-crypto'

export type IngestSuggestion = typeof ingestSuggestion.$inferSelect

export type StoryProposal = {
  targetKind: 'STORY'; prompt: string; title: string | null; bodyText: string
  aboutYear: number | null; isUncertain: boolean
}
export type ContactProposal = {
  targetKind: 'CONTACT'; type: string; rawValue: string; visibility: string
}
export type SuggestionProposal = (StoryProposal | ContactProposal) & { confidence: 'HIGH' | 'MEDIUM' | 'LOW' }

// A CONTACT proposal's rawValue must never sit in proposed_payload as
// plaintext — contact_method.value_encrypted is never plaintext, and a
// pre-approval suggestion holding the same kind of value is bound by the
// same invariant. Everything else in a payload is already non-sensitive
// free text (a story snippet, a contact type/visibility choice).
function sealPayload(p: SuggestionProposal): Record<string, unknown> {
  if (p.targetKind === 'CONTACT') {
    return { targetKind: 'CONTACT', type: p.type, visibility: p.visibility, encryptedValue: encryptContactValue(p.rawValue).toString('base64') }
  }
  return { targetKind: 'STORY', prompt: p.prompt, title: p.title, bodyText: p.bodyText, aboutYear: p.aboutYear, isUncertain: p.isUncertain }
}

export const ingestSuggestionRepo = {
  async createMany(tx: TenantTx, tenantId: string, recordingId: string, proposals: SuggestionProposal[]): Promise<IngestSuggestion[]> {
    if (proposals.length === 0) return []
    return tx.insert(ingestSuggestion).values(proposals.map((p) => ({
      tenantId, recordingId, targetKind: p.targetKind,
      proposedPayload: sealPayload(p), confidence: p.confidence,
    }))).returning()
  },

  async get(tx: TenantTx, id: string): Promise<IngestSuggestion | undefined> {
    const [row] = await tx.select().from(ingestSuggestion).where(eq(ingestSuggestion.id, id))
    return row
  },

  async listForRecording(tx: TenantTx, recordingId: string): Promise<IngestSuggestion[]> {
    return tx.select().from(ingestSuggestion).where(eq(ingestSuggestion.recordingId, recordingId))
  },

  // Decrypts a CONTACT row's value for display; returns a STORY row's
  // payload unchanged (nothing to decrypt).
  async decryptedPayload(row: IngestSuggestion): Promise<Record<string, unknown>> {
    const payload = row.proposedPayload as Record<string, unknown>
    if (payload.targetKind !== 'CONTACT') return payload
    const { encryptedValue, ...rest } = payload
    return { ...rest, rawValue: decryptContactValue(Buffer.from(encryptedValue as string, 'base64')) }
  },

  async resolve(
    tx: TenantTx, id: string, status: 'ACCEPTED' | 'REJECTED',
    resolvedPayload: Record<string, unknown> | null, actor: Actor,
  ): Promise<IngestSuggestion> {
    const { changedBy } = attribution(actor)
    const [row] = await tx.update(ingestSuggestion)
      .set({ status, resolvedPayload, resolvedBy: changedBy, resolvedAt: new Date() })
      .where(eq(ingestSuggestion.id, id))
      .returning()
    return row
  },
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/ingest-suggestion-repo.test.ts`
Expected: PASS, both tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/repos/ingest-suggestions.ts tests/ingest-suggestion-repo.test.ts
git commit -m "feat(db): ingestSuggestionRepo, encrypting CONTACT proposals at rest"
```

---

### Task 5: Widen `storyRepo` for audio provenance; add `sourceId` to `contactRepo.add`

**Files:**
- Modify: `src/lib/db/repos/stories.ts:10-12`
- Modify: `src/lib/db/repos/contacts.ts` (the `add` method and its input type)
- Modify: `src/lib/actions/contacts.ts` (`AddContactInput`, `addContactAction`)
- Test: `tests/story-repo.test.ts` (existing file, add a case)
- Test: a new small case in whatever existing contacts-repo test file covers `contactRepo.add` (locate it first — see Step 1)

**Interfaces:**
- Produces: `StoryCreate` now accepts optional `audioR2Key`/`transcript`; `contactRepo.add`'s input now accepts an optional `sourceId`; `AddContactInput`/`addContactAction` pass it through.

- [ ] **Step 1: Locate the existing contacts repo test file**

Run: `grep -rl "contactRepo.add" tests/`

Use whichever file that returns for Step 2's test addition (if more than one, use the one that already tests `.add()` directly rather than through the action layer).

- [ ] **Step 2: Write the failing tests**

Add to `tests/story-repo.test.ts`:

```ts
it('create() accepts audioR2Key and transcript for audio-ingest provenance', async () => {
  await withTenant(tenantId, async (tx) => {
    const row = await storyRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: personId, prompt: 'FUN',
      title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null, isUncertain: false,
      authorUserId: null, createdBy: 'test-user',
      audioR2Key: 'ingest/abc.webm', transcript: 'She loved bingo on Tuesdays.',
    })
    expect(row.audioR2Key).toBe('ingest/abc.webm')
    expect(row.transcript).toBe('She loved bingo on Tuesdays.')
  })
})
```

Add to the file found in Step 1 (adapt to its existing setup helpers):

```ts
it('add() stores an optional sourceId', async () => {
  await withTenant(tenantId, async (tx) => {
    const sourceId = /* insert a source row via adminQuery, type ORAL, same pattern other tests in this file already use */
    const row = await contactRepo.add(tx, {
      tenantId, personId, type: 'PHONE_MOBILE', rawValue: '6175550148', addedBy: 'test-user', sourceId,
    })
    expect(row.sourceId).toBe(sourceId)
  })
})
```

- [ ] **Step 3: Run both to verify they fail**

Run: `npx vitest run tests/story-repo.test.ts` — expect a TypeScript error / failure on the unknown `audioR2Key`/`transcript` keys.
Run the file found in Step 1 — expect a similar failure on unknown `sourceId` key.

- [ ] **Step 4: Widen `StoryCreate`**

In `src/lib/db/repos/stories.ts:10-12`, change:

```ts
export type StoryCreate = Pick<typeof story.$inferInsert,
  'tenantId' | 'subjectType' | 'subjectId' | 'prompt' | 'title' | 'bodyText'
  | 'aboutYear' | 'isUncertain' | 'authorUserId'> & CreatedBy
```

to:

```ts
export type StoryCreate = Pick<typeof story.$inferInsert,
  'tenantId' | 'subjectType' | 'subjectId' | 'prompt' | 'title' | 'bodyText'
  | 'aboutYear' | 'isUncertain' | 'authorUserId' | 'audioR2Key' | 'transcript'> & CreatedBy
```

No other change needed in that file — `.create()` already spreads `...input` into the insert.

- [ ] **Step 5: Add `sourceId` to `contactRepo.add`**

In `src/lib/db/repos/contacts.ts`, widen the input type of `add` to include an optional `sourceId?: string`, and pass it into the `.values({...})` call alongside the existing fields (`tenantId`, `personId`, `type`, `valueEncrypted`, `valueHash`, `visibility`, `addedBy`).

- [ ] **Step 6: Thread `sourceId` through the action layer**

In `src/lib/actions/contacts.ts`, add `sourceId?: string` to `AddContactInput`, and pass it through to `contactRepo.add` inside `addContactAction`.

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run tests/story-repo.test.ts` and the file from Step 1.
Expected: PASS.

- [ ] **Step 8: Run the full suite to check nothing else broke**

Run: `npm test`
Expected: all tests pass (widening a `Pick<>` type and adding an optional param cannot break an existing caller, but confirm).

- [ ] **Step 9: Commit**

```bash
git add src/lib/db/repos/stories.ts src/lib/db/repos/contacts.ts src/lib/actions/contacts.ts tests/story-repo.test.ts
git commit -m "feat(db): audio provenance on stories, optional sourceId on contacts"
```

---

### Task 6: New dependencies, env vars, and the R2 presigned-upload helper

**Files:**
- Modify: `package.json` (new dependencies)
- Modify: `.env.example`
- Create: `src/lib/ingest/presign.ts`
- Test: `tests/ingest-presign.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function presignAudioUpload(key: string, contentType: string): Promise<{ uploadUrl: string; expiresAt: Date }>
  ```
  Task 11 (ingest actions) calls this.

- [ ] **Step 1: Add dependencies**

Run: `npm install @aws-sdk/s3-request-presigner @anthropic-ai/sdk`

- [ ] **Step 2: Add env vars to `.env.example`**

Add, next to the existing `R2_*` block:

```
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
```

Note in a comment above them: these must also be set as Railway service variables on `web` before Task 8/9's code paths can run against production — this is a deploy-time step, not something `npm run db:migrate` or any script here handles.

- [ ] **Step 3: Write the failing test**

```ts
// tests/ingest-presign.test.ts
import { describe, it, expect } from 'vitest'
import { presignAudioUpload } from '@/lib/ingest/presign'

describe('presignAudioUpload', () => {
  it('returns a URL pointed at the configured R2 bucket and an expiry in the future', async () => {
    const { uploadUrl, expiresAt } = await presignAudioUpload('ingest/test-key.webm', 'audio/webm')
    expect(uploadUrl).toContain('ingest/test-key.webm')
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now())
  })
})
```

- [ ] **Step 4: Run it to verify it fails**

Run: `npx vitest run tests/ingest-presign.test.ts`
Expected: FAIL — `Cannot find module '@/lib/ingest/presign'`

- [ ] **Step 5: Write the implementation**

```ts
// src/lib/ingest/presign.ts
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { r2Client } from '@/lib/backup/r2'

const UPLOAD_TTL_SECONDS = 15 * 60

export async function presignAudioUpload(
  key: string, contentType: string,
): Promise<{ uploadUrl: string; expiresAt: Date }> {
  const bucket = process.env.R2_BUCKET!
  const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType })
  const uploadUrl = await getSignedUrl(r2Client(), command, { expiresIn: UPLOAD_TTL_SECONDS })
  return { uploadUrl, expiresAt: new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000) }
}
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `npx vitest run tests/ingest-presign.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json .env.example src/lib/ingest/presign.ts tests/ingest-presign.test.ts
git commit -m "feat(ingest): R2 presigned-upload helper, new deps for STT/LLM"
```

---

### Task 7: Transcription and extraction clients

**Files:**
- Create: `src/lib/ingest/transcribe.ts`
- Create: `src/lib/ingest/extract.ts`
- Test: `tests/ingest-transcribe.test.ts`
- Test: `tests/ingest-extract.test.ts`

**Interfaces:**
- Consumes: `getFromR2` (`@/lib/backup/r2.ts`), `storyPromptEnum`, `contactTypeEnum`, `contactVisibilityEnum` (`@/lib/db/schema`), `SuggestionProposal` (`@/lib/db/repos/ingest-suggestions`).
- Produces:
  ```ts
  // transcribe.ts
  export async function transcribeAudio(audioBuffer: Buffer, filename: string): Promise<{ text: string; durationSeconds: number }>

  // extract.ts
  export type ExistingRecordSummary = {
    storyEntries: { prompt: string; bodyText: string }[]
    contactTypesOnFile: string[]
  }
  export async function extractSuggestions(transcript: string, existing: ExistingRecordSummary): Promise<SuggestionProposal[]>
  ```
  Task 8 (pipeline) calls both.

- [ ] **Step 1: Write the failing test for transcription**

```ts
// tests/ingest-transcribe.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { transcribeAudio } from '@/lib/ingest/transcribe'

describe('transcribeAudio', () => {
  afterEach(() => vi.restoreAllMocks())

  it('posts the audio to Whisper and returns the transcript text and duration', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'She loved bingo on Tuesdays.', duration: 42.3 }),
    }))
    const result = await transcribeAudio(Buffer.from('fake audio bytes'), 'recording.webm')
    expect(result.text).toBe('She loved bingo on Tuesdays.')
    expect(result.durationSeconds).toBe(42)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/transcriptions',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('throws a plain-language error when the API call fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, text: async () => 'rate limited' }))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/transcription failed/i)
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/ingest-transcribe.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `transcribe.ts`**

```ts
// src/lib/ingest/transcribe.ts
export async function transcribeAudio(
  audioBuffer: Buffer, filename: string,
): Promise<{ text: string; durationSeconds: number }> {
  const form = new FormData()
  form.append('file', new Blob([audioBuffer]), filename)
  form.append('model', 'whisper-1')
  form.append('response_format', 'json')

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  })
  if (!response.ok) {
    throw new Error(`Transcription failed (${response.status}): ${await response.text()}`)
  }
  const data = await response.json() as { text: string; duration?: number }
  return { text: data.text, durationSeconds: Math.round(data.duration ?? 0) }
}
```

- [ ] **Step 4: Run the transcription test to verify it passes**

Run: `npx vitest run tests/ingest-transcribe.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing test for extraction**

```ts
// tests/ingest-extract.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { extractSuggestions } from '@/lib/ingest/extract'

const mockCreate = vi.fn()
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({ messages: { create: mockCreate } })),
}))

describe('extractSuggestions', () => {
  afterEach(() => vi.restoreAllMocks())

  it('maps a valid tool_use response into typed SuggestionProposal objects', async () => {
    mockCreate.mockResolvedValue({
      content: [{
        type: 'tool_use',
        input: {
          suggestions: [
            {
              targetKind: 'STORY', confidence: 'HIGH',
              storyPrompt: 'FUN', storyTitle: null, storyBody: 'Bingo on Tuesdays', storyAboutYear: null, storyIsUncertain: false,
              contactType: null, contactRawValue: null, contactVisibility: null,
            },
            {
              targetKind: 'CONTACT', confidence: 'MEDIUM',
              storyPrompt: null, storyTitle: null, storyBody: null, storyAboutYear: null, storyIsUncertain: null,
              contactType: 'PHONE_MOBILE', contactRawValue: '6175550148', contactVisibility: 'MEMBERS',
            },
          ],
        },
      }],
    })

    const result = await extractSuggestions('transcript text', { storyEntries: [], contactTypesOnFile: [] })

    expect(result).toEqual([
      { targetKind: 'STORY', confidence: 'HIGH', prompt: 'FUN', title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null, isUncertain: false },
      { targetKind: 'CONTACT', confidence: 'MEDIUM', type: 'PHONE_MOBILE', rawValue: '6175550148', visibility: 'MEMBERS' },
    ])
  })

  it('returns an empty array when Claude proposes nothing', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'tool_use', input: { suggestions: [] } }] })
    const result = await extractSuggestions('silence', { storyEntries: [], contactTypesOnFile: [] })
    expect(result).toEqual([])
  })
})
```

- [ ] **Step 6: Run it to verify it fails**

Run: `npx vitest run tests/ingest-extract.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 7: Implement `extract.ts`**

```ts
// src/lib/ingest/extract.ts
import Anthropic from '@anthropic-ai/sdk'
import { storyPromptEnum, contactTypeEnum, contactVisibilityEnum } from '@/lib/db/schema'
import type { SuggestionProposal } from '@/lib/db/repos/ingest-suggestions'

export type ExistingRecordSummary = {
  storyEntries: { prompt: string; bodyText: string }[]
  contactTypesOnFile: string[]
}

const TOOL = {
  name: 'propose_suggestions',
  description: 'Propose facts extracted from a transcript about one person, for a human to review before anything is saved.',
  input_schema: {
    type: 'object' as const,
    properties: {
      suggestions: {
        type: 'array' as const,
        items: {
          type: 'object' as const,
          additionalProperties: false,
          properties: {
            targetKind: { type: 'string', enum: ['STORY', 'CONTACT'] },
            confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
            storyPrompt: { type: ['string', 'null'], enum: [...storyPromptEnum.enumValues, null] },
            storyTitle: { type: ['string', 'null'] },
            storyBody: { type: ['string', 'null'] },
            storyAboutYear: { type: ['integer', 'null'] },
            storyIsUncertain: { type: ['boolean', 'null'] },
            contactType: { type: ['string', 'null'], enum: [...contactTypeEnum.enumValues, null] },
            contactRawValue: { type: ['string', 'null'] },
            contactVisibility: { type: ['string', 'null'], enum: [...contactVisibilityEnum.enumValues, null] },
          },
          required: [
            'targetKind', 'confidence', 'storyPrompt', 'storyTitle', 'storyBody', 'storyAboutYear',
            'storyIsUncertain', 'contactType', 'contactRawValue', 'contactVisibility',
          ],
        },
      },
    },
    required: ['suggestions'],
  },
  strict: true,
}

type RawSuggestion = {
  targetKind: 'STORY' | 'CONTACT'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  storyPrompt: string | null; storyTitle: string | null; storyBody: string | null
  storyAboutYear: number | null; storyIsUncertain: boolean | null
  contactType: string | null; contactRawValue: string | null; contactVisibility: string | null
}

function toProposal(r: RawSuggestion): SuggestionProposal {
  if (r.targetKind === 'CONTACT') {
    return {
      targetKind: 'CONTACT', confidence: r.confidence,
      type: r.contactType!, rawValue: r.contactRawValue!, visibility: r.contactVisibility!,
    }
  }
  return {
    targetKind: 'STORY', confidence: r.confidence,
    prompt: r.storyPrompt!, title: r.storyTitle, bodyText: r.storyBody!,
    aboutYear: r.storyAboutYear, isUncertain: r.storyIsUncertain ?? false,
  }
}

export async function extractSuggestions(
  transcript: string, existing: ExistingRecordSummary,
): Promise<SuggestionProposal[]> {
  const client = new Anthropic()
  const existingSummary = [
    existing.storyEntries.length > 0
      ? `Already recorded stories:\n${existing.storyEntries.map((e) => `- [${e.prompt}] ${e.bodyText}`).join('\n')}`
      : 'No stories recorded yet.',
    existing.contactTypesOnFile.length > 0
      ? `Contact types already on file: ${existing.contactTypesOnFile.join(', ')}`
      : 'No contact details recorded yet.',
  ].join('\n\n')

  const response = await client.messages.create({
    model: 'claude-opus-5',
    max_tokens: 4096,
    output_config: { effort: 'medium' },
    system: `You extract facts from a transcript of someone describing a family member, for a genealogy app. `
      + `Only propose a fact that is actually stated or clearly implied — never invent details. `
      + `Skip anything that exactly matches what's already recorded (shown below); a genuinely different `
      + `value for something already recorded is fine to propose. One transcript can yield several STORY `
      + `suggestions across different prompts if it covers more than one topic.\n\n${existingSummary}`,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'propose_suggestions' },
    messages: [{ role: 'user', content: transcript }],
  })

  const toolUse = response.content.find((b) => b.type === 'tool_use')
  if (!toolUse || toolUse.type !== 'tool_use') return []
  const input = toolUse.input as { suggestions: RawSuggestion[] }
  return input.suggestions.map(toProposal)
}
```

- [ ] **Step 8: Run the extraction test to verify it passes**

Run: `npx vitest run tests/ingest-extract.test.ts`
Expected: PASS, both tests.

- [ ] **Step 9: Commit**

```bash
git add src/lib/ingest/transcribe.ts src/lib/ingest/extract.ts tests/ingest-transcribe.test.ts tests/ingest-extract.test.ts
git commit -m "feat(ingest): Whisper transcription and Claude Opus 5 extraction clients"
```

---

### Task 8: Pipeline orchestrator

**Files:**
- Create: `src/lib/ingest/pipeline.ts`
- Test: `tests/ingest-pipeline.test.ts`

**Interfaces:**
- Consumes: `withTenant`, `recordingRepo`, `ingestSuggestionRepo`, `transcribeAudio`, `extractSuggestions`, `getFromR2` (`@/lib/backup/r2.ts`), `storyRepo.listForPerson`, `contactRepo._listForPersonUnfiltered` (for building `ExistingRecordSummary` — read-only, no decryption of values needed since only `type` is used).
- Produces:
  ```ts
  export async function runIngestPipeline(tenantId: string, recordingId: string): Promise<void>
  ```
  Task 11 (confirmRecordingAction) calls this, detached (not awaited).

- [ ] **Step 1: Write the failing test**

```ts
// tests/ingest-pipeline.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { adminQuery, resetDomainTables } from './helpers/db'

vi.mock('@/lib/backup/r2', () => ({ getFromR2: vi.fn().mockResolvedValue(Buffer.from('fake audio')) }))
vi.mock('@/lib/ingest/transcribe', () => ({ transcribeAudio: vi.fn() }))
vi.mock('@/lib/ingest/extract', () => ({ extractSuggestions: vi.fn() }))

import { transcribeAudio } from '@/lib/ingest/transcribe'
import { extractSuggestions } from '@/lib/ingest/extract'
import { runIngestPipeline } from '@/lib/ingest/pipeline'

async function makeTenant(): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 'pipeline-t') RETURNING id`)
  return res.rows[0].id
}
async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`, [tenantId])
  return res.rows[0].id
}

describe('runIngestPipeline', () => {
  let tenantId: string, recordingId: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantId = await makeTenant()
    const personId = await makePerson(tenantId)
    const sourceId = await makeSource(tenantId)
    recordingId = await withTenant(tenantId, (tx) => recordingRepo.create(tx, {
      tenantId, personId, sourceId, audioR2Key: 'ingest/a.webm', durationSeconds: null, createdBy: 'test-user',
    })).then((r) => r.id)
  })

  afterEach(() => vi.restoreAllMocks())

  it('happy path: transcribes, extracts, writes suggestions, and marks READY_FOR_REVIEW', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'She loved bingo.', durationSeconds: 30 })
    vi.mocked(extractSuggestions).mockResolvedValue([
      { targetKind: 'STORY', confidence: 'HIGH', prompt: 'FUN', title: null, bodyText: 'Bingo', aboutYear: null, isUncertain: false },
    ])

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('READY_FOR_REVIEW')
    expect(final!.transcript).toBe('She loved bingo.')

    const suggestions = await withTenant(tenantId, (tx) => ingestSuggestionRepo.listForRecording(tx, recordingId))
    expect(suggestions).toHaveLength(1)
  })

  it('zero suggestions is READY_FOR_REVIEW, not FAILED', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: '...', durationSeconds: 5 })
    vi.mocked(extractSuggestions).mockResolvedValue([])

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('READY_FOR_REVIEW')
  })

  it('a transcription failure marks the recording FAILED with the error message, never throws', async () => {
    vi.mocked(transcribeAudio).mockRejectedValue(new Error('Transcription failed (429): rate limited'))

    await expect(runIngestPipeline(tenantId, recordingId)).resolves.toBeUndefined()

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.errorMessage).toContain('rate limited')
  })

  it('an extraction failure marks the recording FAILED, preserving the transcript already written', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'partial transcript', durationSeconds: 10 })
    vi.mocked(extractSuggestions).mockRejectedValue(new Error('extraction exploded'))

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.transcript).toBe('partial transcript')
  })

  it('a recording over the 30-minute cap is marked FAILED without ever calling extractSuggestions', async () => {
    vi.mocked(transcribeAudio).mockResolvedValue({ text: 'a very long transcript', durationSeconds: 31 * 60 })

    await runIngestPipeline(tenantId, recordingId)

    const final = await withTenant(tenantId, (tx) => recordingRepo.get(tx, recordingId))
    expect(final!.status).toBe('FAILED')
    expect(final!.errorMessage).toMatch(/30-minute limit/i)
    expect(extractSuggestions).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/ingest-pipeline.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/lib/ingest/pipeline.ts
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { storyRepo } from '@/lib/db/repos/stories'
import { contactRepo } from '@/lib/db/repos/contacts'
import { getFromR2 } from '@/lib/backup/r2'
import { transcribeAudio } from './transcribe'
import { extractSuggestions } from './extract'

const MAX_RECORDING_SECONDS = 30 * 60

// The detached background task. Never called from a request context —
// see Task 11 — so it never calls requireMemberAction/runInTenant, only
// withTenant with a tenantId captured before the caller's action returned.
//
// Every step is caught here, unconditionally, and turns into a FAILED
// status rather than a thrown error: an unhandled rejection from a
// detached promise can crash the whole Node process, taking down the app
// for every tenant, not just failing this one recording.
export async function runIngestPipeline(tenantId: string, recordingId: string): Promise<void> {
  try {
    const recording = await withTenant(tenantId, async (tx) => {
      const row = await recordingRepo.get(tx, recordingId)
      await recordingRepo.markTranscribing(tx, recordingId)
      return row!
    })

    const audioBuffer = await getFromR2(recording.audioR2Key)
    const { text, durationSeconds } = await transcribeAudio(audioBuffer, recording.audioR2Key)

    // Client-side recording is capped at 30 minutes (RecordEntry.tsx,
    // Task 12), but a raw file upload skips that entirely — Whisper's own
    // reported duration is the only server-side signal available, so it's
    // checked here, after transcription (the point where a real duration
    // first exists), rather than pretending to bound it earlier.
    if (durationSeconds > MAX_RECORDING_SECONDS) {
      await withTenant(tenantId, (tx) => recordingRepo.markFailed(
        tx, recordingId, `Recording is longer than the 30-minute limit (${Math.round(durationSeconds / 60)} minutes).`,
      ))
      return
    }

    await withTenant(tenantId, (tx) => recordingRepo.markExtracting(tx, recordingId, text, durationSeconds))

    const existing = await withTenant(tenantId, async (tx) => {
      const stories = await storyRepo.listForPerson(tx, recording.personId)
      const contacts = await contactRepo._listForPersonUnfiltered(tx, recording.personId)
      return {
        storyEntries: stories.map((s) => ({ prompt: s.prompt, bodyText: s.bodyText ?? s.transcript ?? '' })),
        contactTypesOnFile: [...new Set(contacts.map((c) => c.type))],
      }
    })

    const proposals = await extractSuggestions(text, existing)

    await withTenant(tenantId, async (tx) => {
      await ingestSuggestionRepo.createMany(tx, tenantId, recordingId, proposals)
      await recordingRepo.markReadyForReview(tx, recordingId)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await withTenant(tenantId, (tx) => recordingRepo.markFailed(tx, recordingId, message))
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/ingest-pipeline.test.ts`
Expected: PASS, all 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/ingest/pipeline.ts tests/ingest-pipeline.test.ts
git commit -m "feat(ingest): pipeline orchestrator — transcribe, extract, write suggestions"
```

---

### Task 9: Stuck-recording sweep

**Files:**
- Create: `src/lib/ingest/sweep.ts`
- Create: `scripts/ingest-sweep.ts`
- Test: `tests/ingest-sweep.test.ts`

**Interfaces:**
- Consumes: `withTenant`, `recordingRepo`, `db` (plain handle, for the tenant-less `tenant` table listing — matching `fleetStats`'s pattern in `src/lib/admin/fleet.ts`).
- Produces:
  ```ts
  export async function sweepStuckRecordings(cutoffMinutes: number): Promise<{ tenantId: string; recordingId: string }[]>
  ```
  Returns what it marked FAILED, for the script's own logging. `scripts/ingest-sweep.ts` is the cron entrypoint (runs `sweepStuckRecordings(15)`).

- [ ] **Step 1: Write the failing test**

```ts
// tests/ingest-sweep.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { sweepStuckRecordings } from '@/lib/ingest/sweep'
import { adminQuery, resetDomainTables } from './helpers/db'

async function makeTenant(slug: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', $1) RETURNING id`, [slug])
  return res.rows[0].id
}
async function makePerson(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO person (tenant_id) VALUES ($1) RETURNING id`, [tenantId])
  return res.rows[0].id
}
async function makeSource(tenantId: string): Promise<string> {
  const res = await adminQuery(`INSERT INTO source (tenant_id, type, title) VALUES ($1, 'ORAL', 'x') RETURNING id`, [tenantId])
  return res.rows[0].id
}

describe('sweepStuckRecordings', () => {
  beforeEach(() => resetDomainTables())

  it('marks a stuck recording FAILED across tenants, and leaves a fresh one alone', async () => {
    const tenantA = await makeTenant('sweep-a')
    const tenantB = await makeTenant('sweep-b')
    const personA = await makePerson(tenantA)
    const sourceA = await makeSource(tenantA)
    const personB = await makePerson(tenantB)
    const sourceB = await makeSource(tenantB)

    const stuckId = await withTenant(tenantA, async (tx) => {
      const r = await recordingRepo.create(tx, { tenantId: tenantA, personId: personA, sourceId: sourceA, audioR2Key: 'a', durationSeconds: null, createdBy: 'u' })
      await recordingRepo.markTranscribing(tx, r.id)
      await tx.execute(sql`UPDATE recording SET updated_at = now() - interval '30 minutes' WHERE id = ${r.id}`)
      return r.id
    })
    const freshId = await withTenant(tenantB, async (tx) => {
      const r = await recordingRepo.create(tx, { tenantId: tenantB, personId: personB, sourceId: sourceB, audioR2Key: 'b', durationSeconds: null, createdBy: 'u' })
      await recordingRepo.markTranscribing(tx, r.id)
      return r.id
    })

    const swept = await sweepStuckRecordings(15)
    expect(swept.map((s) => s.recordingId)).toEqual([stuckId])

    const stuckAfter = await withTenant(tenantA, (tx) => recordingRepo.get(tx, stuckId))
    expect(stuckAfter!.status).toBe('FAILED')
    expect(stuckAfter!.errorMessage).toMatch(/timed out/i)

    const freshAfter = await withTenant(tenantB, (tx) => recordingRepo.get(tx, freshId))
    expect(freshAfter!.status).toBe('TRANSCRIBING')
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/ingest-sweep.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/lib/ingest/sweep.ts
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'

// `tenant` carries no RLS (infrastructure table), so a plain read here is
// correct and matches src/lib/admin/fleet.ts's fleetStats() precedent — one
// withTenant transaction per tenant, not a shared cross-tenant connection.
export async function sweepStuckRecordings(
  cutoffMinutes: number,
): Promise<{ tenantId: string; recordingId: string }[]> {
  const tenants = await db.select({ id: tenant.id }).from(tenant)
  const cutoff = new Date(Date.now() - cutoffMinutes * 60 * 1000)
  const swept: { tenantId: string; recordingId: string }[] = []

  for (const t of tenants) {
    await withTenant(t.id, async (tx) => {
      const stuck = await recordingRepo.listStuckSince(tx, cutoff)
      for (const r of stuck) {
        await recordingRepo.markFailed(tx, r.id, 'Processing timed out.')
        swept.push({ tenantId: t.id, recordingId: r.id })
      }
    })
  }
  return swept
}
```

```ts
// scripts/ingest-sweep.ts
import 'dotenv/config'
import { sweepStuckRecordings } from '@/lib/ingest/sweep'

async function main() {
  const swept = await sweepStuckRecordings(15)
  if (swept.length === 0) {
    console.log('ingest-sweep: nothing stuck.')
    return
  }
  console.log(`ingest-sweep: marked ${swept.length} recording(s) FAILED (timed out):`)
  for (const s of swept) console.log(`  tenant=${s.tenantId} recording=${s.recordingId}`)
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('ingest-sweep failed:', err)
  process.exit(1)
})
```

Add to `package.json` scripts: `"ingest:sweep": "tsx scripts/ingest-sweep.ts"`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/ingest-sweep.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/ingest/sweep.ts scripts/ingest-sweep.ts tests/ingest-sweep.test.ts package.json
git commit -m "feat(ingest): stuck-recording sweep, matching the backup-nightly cron idiom"
```

**Note for whoever deploys this:** this script needs a Railway cron schedule wired up (same pattern as the existing `backup` service's cron, per `docs/runbooks/`) — running it is an ops step outside this plan's code, flagged here so it doesn't get missed. Suggested cadence: every 5 minutes.

---

### Task 10: `paths.ts` — recording review route

**Files:**
- Modify: `src/lib/paths.ts`

**Interfaces:**
- Produces: `recordingReviewPath(slug: string, personId: string, recordingId: string): string`. Tasks 11-13 use this — nothing in this plan writes the route as a literal.

- [ ] **Step 1: Add the helper**

In `src/lib/paths.ts`, after `personInvitePath`:

```ts
export const recordingReviewPath = (slug: string, personId: string, recordingId: string) =>
  `${personPath(slug, personId)}/recordings/${seg(recordingId)}/review`
```

- [ ] **Step 2: Run the route-literal guard**

Run: `npx vitest run tests/route-literals.test.ts`
Expected: PASS (nothing yet references the new route as a literal, since no other file has been written).

- [ ] **Step 3: Commit**

```bash
git add src/lib/paths.ts
git commit -m "feat(paths): recordingReviewPath"
```

---

### Task 11: Ingest Server Actions — upload, confirm, retry, discard, resolve

**Files:**
- Create: `src/lib/actions/ingest.ts`
- Test: `tests/actions-ingest.test.ts`

**Interfaces:**
- Consumes: `wrapAction`, `runInTenant`, `ActionError`, `ActionResult` (`@/lib/actions/context`), `requireLivePerson` (`@/lib/actions/person`), `recordingRepo`, `ingestSuggestionRepo`, `presignAudioUpload`, `runIngestPipeline`, `assertRateLimit` (`@/lib/rate-limit`), `sourceRepo`-equivalent insert (there is no dedicated `sourceRepo` today — insert directly via `tx.insert(source)`, matching how `event`/`personName`'s `sourceId` is otherwise populated: `source` has no repo wrapper in this codebase, confirm via `grep -rn "sourceRepo" src/lib/db/repos/` before writing — if none exists, a plain `tx.insert(source).values(...).returning()` inline is consistent with house style, not a gap to fill).
- Produces:
  ```ts
  export async function mintUploadUrlAction(slug: string, contentType: string): Promise<ActionResult<{ uploadUrl: string; r2Key: string }>>
  export async function confirmRecordingAction(slug: string, input: { personId: string; r2Key: string }): Promise<ActionResult<{ recordingId: string }>>
  export async function retryRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>>
  export async function discardRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>>
  export async function resolveSuggestionAction(slug: string, input: {
    suggestionId: string; personId: string; decision: 'accept' | 'reject'; editedPayload?: Record<string, unknown>
  }): Promise<ActionResult<null>>
  ```
  Task 12/13's UI islands call these.

- [ ] **Step 1: Confirm there's no existing `sourceRepo`**

Run: `grep -rn "sourceRepo" src/lib/db/repos/`
Expected: no output — confirms a plain `tx.insert(source)` in `confirmRecordingAction` is the right call, not a missing abstraction to build first.

- [ ] **Step 2: Write the failing tests**

```ts
// tests/actions-ingest.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { adminQuery, resetDomainTables } from './helpers/db'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { storyRepo } from '@/lib/db/repos/stories'
import { contactRepo } from '@/lib/db/repos/contacts'

vi.mock('@/lib/ingest/pipeline', () => ({ runIngestPipeline: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/ingest/presign', () => ({ presignAudioUpload: vi.fn().mockResolvedValue({ uploadUrl: 'https://r2.example/put', expiresAt: new Date() }) }))

import { confirmRecordingAction, resolveSuggestionAction, mintUploadUrlAction } from '@/lib/actions/ingest'
import { runIngestPipeline } from '@/lib/ingest/pipeline'

// Assumes a test helper exists for seeding a tenant + a member session token,
// matching the pattern every other tests/actions-*.test.ts file already
// uses (e.g. tests/actions-story.test.ts) — reuse that helper rather than
// hand-rolling session/cookie setup here; check tests/actions-story.test.ts
// for its exact name and import path before writing this file.

describe('ingest actions', () => {
  beforeEach(() => resetDomainTables())

  it('mintUploadUrlAction rejects a non-audio content type', async () => {
    // Set up an authenticated member session, same helper used above.
    const result = await mintUploadUrlAction('slug', 'application/pdf')
    expect(result.ok).toBe(false)
  })

  it('confirmRecordingAction creates a source and a recording, and kicks off the pipeline', async () => {
    // ...seed tenant/member/person via the shared helper...
    const result = await confirmRecordingAction('slug', { personId: /* personId */ '', r2Key: 'ingest/x.webm' })
    expect(result.ok).toBe(true)
    expect(runIngestPipeline).toHaveBeenCalled()
  })

  it('confirmRecordingAction enforces the daily rate limit', async () => {
    // Call confirmRecordingAction 11 times for the same user; the 11th should return ok:false.
  })

  it('resolveSuggestionAction accept commits a STORY suggestion through storyRepo', async () => {
    // ...seed a recording + a STORY ingest_suggestion via ingestSuggestionRepo...
    const result = await resolveSuggestionAction('slug', {
      suggestionId: /* id */ '', personId: /* personId */ '', decision: 'accept',
    })
    expect(result.ok).toBe(true)
    // Assert storyRepo.listForPerson now returns the accepted story.
  })

  it('resolveSuggestionAction accept commits a CONTACT suggestion through contactRepo, decrypted correctly', async () => {
    // ...seed a CONTACT ingest_suggestion...
    const result = await resolveSuggestionAction('slug', {
      suggestionId: /* id */ '', personId: /* personId */ '', decision: 'accept',
    })
    expect(result.ok).toBe(true)
  })

  it('resolveSuggestionAction accept on a CONTACT suggestion is refused for a viewer without contact-write permission', async () => {
    // Seed a MEMBER session that mayWriteContactsOn refuses for this person; assert result.ok === false.
  })

  it('resolveSuggestionAction reject marks REJECTED without writing to any domain table', async () => {
    // ...
  })
})
```

Fill in the seeding helper calls by reading `tests/actions-story.test.ts` first — it already solves "seed an authenticated member session for an action-layer test" and this file must reuse that exact pattern, not invent a second one.

- [ ] **Step 3: Run it to verify it fails**

Run: `npx vitest run tests/actions-ingest.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 4: Write the implementation**

```ts
// src/lib/actions/ingest.ts
import { randomUUID } from 'node:crypto'
import { wrapAction, runInTenant, ActionError, type ActionResult } from './context'
import { requireLivePerson } from './person'
import { presignAudioUpload } from '@/lib/ingest/presign'
import { runIngestPipeline } from '@/lib/ingest/pipeline'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { storyRepo } from '@/lib/db/repos/stories'
import { contactRepo } from '@/lib/db/repos/contacts'
import { mayWriteContactsOn } from '@/lib/db/queries/contact-permissions'
import { assertRateLimit } from '@/lib/rate-limit'
import { source } from '@/lib/db/schema'

const MAX_RECORDING_SECONDS = 30 * 60
const DAILY_RECORDING_LIMIT = 10
const ALLOWED_CONTENT_TYPES = ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg']

export async function mintUploadUrlAction(
  slug: string, contentType: string,
): Promise<ActionResult<{ uploadUrl: string; r2Key: string }>> {
  return wrapAction(() => runInTenant(slug, async (_tx, ctx) => {
    if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
      throw new ActionError('That file type is not a supported audio format.')
    }
    // Rate-limiting lives on confirmRecordingAction, not here — minting a
    // URL costs nothing and may be abandoned before any upload happens;
    // the 10/day cap is about actual recordings, not attempts.
    const r2Key = `ingest/${ctx.tenantId}/${randomUUID()}`
    const { uploadUrl } = await presignAudioUpload(r2Key, contentType)
    return { uploadUrl, r2Key }
  }))
}

export async function confirmRecordingAction(
  slug: string, input: { personId: string; r2Key: string },
): Promise<ActionResult<{ recordingId: string }>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    await requireLivePerson(tx, input.personId)
    await assertRateLimit(`ingest:${ctx.user.id}`, DAILY_RECORDING_LIMIT, 24 * 60 * 60, ctx.tenantId)

    const [sourceRow] = await tx.insert(source).values({
      tenantId: ctx.tenantId, type: 'ORAL',
      title: `Audio recording, ${new Date().toISOString().slice(0, 10)}`,
      confidence: 'MEDIUM', createdBy: ctx.user.id,
    }).returning()

    const recording = await recordingRepo.create(tx, {
      tenantId: ctx.tenantId, personId: input.personId, sourceId: sourceRow.id,
      audioR2Key: input.r2Key, durationSeconds: null, createdBy: ctx.user.id,
    })

    // Detached on purpose — see src/lib/ingest/pipeline.ts's own header
    // comment. Not awaited: this action must return immediately so the
    // browser isn't holding a request open for the full transcribe+extract
    // duration.
    void runIngestPipeline(ctx.tenantId, recording.id)

    return { recordingId: recording.id }
  }))
}

export async function retryRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    const recording = await recordingRepo.get(tx, recordingId)
    if (!recording) throw new ActionError('Recording not found.')
    void runIngestPipeline(ctx.tenantId, recording.id)
    return null
  }))
}

export async function discardRecordingAction(slug: string, recordingId: string): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx) => {
    await recordingRepo.markFailed(tx, recordingId, 'Discarded by reviewer.')
    return null
  }))
}

export async function resolveSuggestionAction(
  slug: string,
  input: { suggestionId: string; personId: string; decision: 'accept' | 'reject'; editedPayload?: Record<string, unknown> },
): Promise<ActionResult<null>> {
  return wrapAction(() => runInTenant(slug, async (tx, ctx) => {
    await requireLivePerson(tx, input.personId)
    const suggestion = await ingestSuggestionRepo.get(tx, input.suggestionId)
    if (!suggestion) throw new ActionError('Suggestion not found.')

    if (input.decision === 'reject') {
      await ingestSuggestionRepo.resolve(tx, suggestion.id, 'REJECTED', null, ctx.user.id)
      return null
    }

    const payload = input.editedPayload
      ?? await ingestSuggestionRepo.decryptedPayload(suggestion)

    if (suggestion.targetKind === 'STORY') {
      const p = payload as { prompt: string; title: string | null; bodyText: string; aboutYear: number | null; isUncertain: boolean }
      await storyRepo.create(tx, {
        tenantId: ctx.tenantId, subjectType: 'PERSON', subjectId: input.personId,
        prompt: p.prompt as never, title: p.title, bodyText: p.bodyText, aboutYear: p.aboutYear,
        isUncertain: p.isUncertain, authorUserId: null, createdBy: ctx.user.id,
        audioR2Key: null, transcript: null,
      })
    } else {
      const viewer = { userId: ctx.user.id, role: ctx.role, personId: ctx.linkedPersonId }
      if (!mayWriteContactsOn(input.personId, viewer)) {
        throw new ActionError('You do not have permission to add a contact detail for this person.')
      }
      const p = payload as { type: string; rawValue: string; visibility: string }
      await contactRepo.add(tx, {
        tenantId: ctx.tenantId, personId: input.personId, type: p.type as never,
        rawValue: p.rawValue, visibility: p.visibility as never, addedBy: ctx.user.id,
        sourceId: suggestion.recordingId ? undefined : undefined, // see note below
      })
    }

    await ingestSuggestionRepo.resolve(tx, suggestion.id, 'ACCEPTED', input.editedPayload ?? null, ctx.user.id)
    return null
  }))
}
```

Note in the CONTACT branch: `sourceId` should be the recording's `source_id`, not omitted — fetch it via `recordingRepo.get(tx, suggestion.recordingId)` before the `contactRepo.add` call and pass `sourceId: recording.sourceId`. Fix this in Step 5's test-driven pass (write the assertion first, then correct the implementation) rather than leaving the placeholder above.

- [ ] **Step 5: Fix the `sourceId` wiring on the CONTACT branch and re-run**

Add an assertion to the CONTACT-accept test from Step 2 that the resulting `contact_method.source_id` equals the recording's `source_id`, then correct `resolveSuggestionAction`:

```ts
    } else {
      const viewer = { userId: ctx.user.id, role: ctx.role, personId: ctx.linkedPersonId }
      if (!mayWriteContactsOn(input.personId, viewer)) {
        throw new ActionError('You do not have permission to add a contact detail for this person.')
      }
      const recording = await recordingRepo.get(tx, suggestion.recordingId)
      const p = payload as { type: string; rawValue: string; visibility: string }
      await contactRepo.add(tx, {
        tenantId: ctx.tenantId, personId: input.personId, type: p.type as never,
        rawValue: p.rawValue, visibility: p.visibility as never, addedBy: ctx.user.id,
        sourceId: recording?.sourceId,
      })
    }
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/actions-ingest.test.ts`
Expected: PASS, all tests.

- [ ] **Step 7: Commit**

```bash
git add src/lib/actions/ingest.ts tests/actions-ingest.test.ts
git commit -m "feat(ingest): server actions — upload, confirm, retry, discard, resolve"
```

---

### Task 12: Record entry point and bottom sheet UI

**Files:**
- Create: `src/app/(authed)/t/[slug]/person/[id]/details/_components/RecordEntry.tsx` (client component)
- Create: `src/app/(authed)/t/[slug]/person/[id]/details/_components/RecordEntry.module.css`
- Create: `src/app/(authed)/t/[slug]/person/[id]/details/_components/actions.ts` additions (thin `'use server'` wrappers — see note)
- Modify: `src/app/(authed)/t/[slug]/person/[id]/details/page.tsx` (mount `RecordEntry`)
- Manual QA: add to `docs/QA-audio-ingest.md` (created in Task 15) rather than a new test file — no component-test harness exists.

**Interfaces:**
- Consumes: `mintUploadUrlAction`, `confirmRecordingAction`, `retryRecordingAction`, `discardRecordingAction` (`@/lib/actions/ingest`), `recordingReviewPath` (`@/lib/paths`).
- Produces: `<RecordEntry slug personId isRemoved />`, mounted once in `page.tsx` — no other component in this plan reaches into it.

- [ ] **Step 1: Add the thin server-action wrappers**

In `_components/actions.ts`, add (following the exact pattern already in that file — non-form actions here don't need the `useActionState` `(prevState, formData)` shape, since `RecordEntry` calls them directly, not via a `<form>`):

```ts
import { mintUploadUrlAction, confirmRecordingAction } from '@/lib/actions/ingest'

export async function requestUploadUrl(slug: string, contentType: string) {
  return mintUploadUrlAction(slug, contentType)
}

export async function confirmUpload(slug: string, personId: string, r2Key: string) {
  return confirmRecordingAction(slug, { personId, r2Key })
}
```

- [ ] **Step 2: Write `RecordEntry.tsx`**

```tsx
'use client'

import { useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { requestUploadUrl, confirmUpload } from './actions'
import { recordingReviewPath } from '@/lib/paths'
import styles from './RecordEntry.module.css'

const MAX_RECORDING_SECONDS = 30 * 60

export function RecordEntry({ slug, personId, isRemoved }: { slug: string; personId: string; isRemoved: boolean }) {
  const [open, setOpen] = useState(false)
  if (isRemoved) return null
  return (
    <>
      <button type="button" className={styles.cta} onClick={() => setOpen(true)}>
        <span className={styles.dot} aria-hidden="true" />
        Record or upload audio about this person
      </button>
      {open && <RecordSheet slug={slug} personId={personId} onClose={() => setOpen(false)} />}
    </>
  )
}

type SheetState = 'idle' | 'recording' | 'uploading' | 'processing' | 'error'

function RecordSheet({ slug, personId, onClose }: { slug: string; personId: string; onClose: () => void }) {
  const [state, setState] = useState<SheetState>('idle')
  const [seconds, setSeconds] = useState(0)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [canRecord] = useState(() => typeof window !== 'undefined' && 'MediaRecorder' in window
    && (MediaRecorder.isTypeSupported('audio/webm') || MediaRecorder.isTypeSupported('audio/mp4')))
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const router = useRouter()

  async function startRecording() {
    const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4'
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const recorder = new MediaRecorder(stream, { mimeType })
    chunksRef.current = []
    recorder.ondataavailable = (e) => chunksRef.current.push(e.data)
    recorder.onstop = () => uploadBlob(new Blob(chunksRef.current, { type: mimeType }), mimeType)
    recorder.start()
    recorderRef.current = recorder
    setState('recording')
    setSeconds(0)
    timerRef.current = setInterval(() => {
      setSeconds((s) => {
        if (s + 1 >= MAX_RECORDING_SECONDS) stopRecording()
        return s + 1
      })
    }, 1000)
  }

  function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current)
    recorderRef.current?.stop()
    recorderRef.current?.stream.getTracks().forEach((t) => t.stop())
  }

  async function uploadBlob(blob: Blob, contentType: string) {
    setState('uploading')
    const urlResult = await requestUploadUrl(slug, contentType)
    if (!urlResult.ok) {
      setErrorMessage(urlResult.error)
      setState('error')
      return
    }
    const putResponse = await fetch(urlResult.data.uploadUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': contentType } })
    if (!putResponse.ok) {
      setErrorMessage('The upload failed — check your connection and try again.')
      setState('error')
      return
    }
    setState('processing')
    const confirmResult = await confirmUpload(slug, personId, urlResult.data.r2Key)
    if (!confirmResult.ok) {
      setErrorMessage(confirmResult.error)
      setState('error')
      return
    }
    router.push(recordingReviewPath(slug, personId, confirmResult.data.recordingId))
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) uploadBlob(file, file.type || 'audio/mpeg')
  }

  return (
    <div className={styles.scrim} onClick={onClose}>
      <div className={styles.sheet} onClick={(e) => e.stopPropagation()}>
        <div className={styles.handle} />
        <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close">&times;</button>
        <h3 className={styles.title}>Tell us about this person</h3>
        <p className={styles.subtitle}>
          Put your phone on record and let someone talk — we&rsquo;ll sort it into the right sections for you to review.
        </p>

        {state === 'error' && <p className={styles.error} role="alert">{errorMessage}</p>}

        {(state === 'idle' || state === 'error') && (
          <>
            {canRecord && (
              <div className={styles.micZone}>
                <button type="button" className={styles.micBtn} onClick={startRecording}>Tap to record</button>
              </div>
            )}
            <div className={styles.divider}>or</div>
            <label className={styles.uploadBtn}>
              Upload a recording instead
              <input type="file" accept="audio/*" onChange={handleFileUpload} hidden />
            </label>
          </>
        )}

        {state === 'recording' && (
          <div className={styles.micZone}>
            <button type="button" className={styles.micBtnActive} onClick={stopRecording}>Stop</button>
            <div className={styles.timer}>{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</div>
          </div>
        )}

        {(state === 'uploading' || state === 'processing') && (
          <p className={styles.status}>{state === 'uploading' ? 'Uploading…' : 'Starting to process your recording…'}</p>
        )}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Write `RecordEntry.module.css`**

Match the app's design tokens (`src/app/ui/tokens.css`) — reuse `var(--color-*)`, `var(--space-*)`, `var(--radius-*)`, `var(--font-*)` exactly as every other module in this codebase does, not hardcoded hex values. Base the sheet/scrim/mic-button rules on the mockup CSS validated during brainstorming (bottom sheet: `position: fixed`, scrim `rgba` overlay, sheet slides from the bottom with `border-radius` only on the top two corners).

- [ ] **Step 3: Mount in `page.tsx`**

Add the import and render it once, right after `<TabBar .../>` (page.tsx:199) and before the per-tab panels — visible regardless of which tab is active, per the spec's "one entry point per person" decision:

```tsx
      <TabBar slug={slug} personId={id} active={active} counts={counts} />

      <RecordEntry slug={slug} personId={id} isRemoved={isRemoved} />

      {active === 'info' && (
```

- [ ] **Step 4: Manual verification**

Start the dev server (`npm run dev`), open a person's details page, and confirm: the CTA appears on all four tabs; tapping it opens the sheet; the mic button requests permission and records (desktop Chrome); the timer counts up; stopping triggers an upload; the file-upload fallback works with a short pre-recorded audio file. Full scripted QA lands in Task 15 — this is a sanity check before moving on, not the complete pass.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(authed)/t/[slug]/person/[id]/details/_components/RecordEntry.tsx" \
        "src/app/(authed)/t/[slug]/person/[id]/details/_components/RecordEntry.module.css" \
        "src/app/(authed)/t/[slug]/person/[id]/details/_components/actions.ts" \
        "src/app/(authed)/t/[slug]/person/[id]/details/page.tsx"
git commit -m "feat(ingest): record entry point and bottom sheet"
```

---

### Task 13: Review screen

**Files:**
- Create: `src/app/(authed)/t/[slug]/person/[id]/recordings/[recordingId]/review/page.tsx`
- Create: `src/app/(authed)/t/[slug]/person/[id]/recordings/[recordingId]/review/ReviewScreen.tsx` (client component)
- Create: `src/app/(authed)/t/[slug]/person/[id]/recordings/[recordingId]/review/review.module.css`

**Interfaces:**
- Consumes: `recordingRepo`, `ingestSuggestionRepo`, `resolveSuggestionAction`, `retryRecordingAction`, `discardRecordingAction` (via thin action wrappers in this same directory), `Field`, `Checkbox` (`@/app/ui/`), `Button` (`@/app/ui/Button`).

- [ ] **Step 1: Write the server component page**

```tsx
// page.tsx
import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { recordingRepo } from '@/lib/db/repos/recordings'
import { ingestSuggestionRepo } from '@/lib/db/repos/ingest-suggestions'
import { PageHeader } from '@/app/ui/PageHeader'
import { personDetailsPath } from '@/lib/paths'
import { ReviewScreen } from './ReviewScreen'

export default async function ReviewPage({
  params,
}: {
  params: Promise<{ slug: string; id: string; recordingId: string }>
}) {
  const user = await requireUser()
  const { slug, id, recordingId } = await params
  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  const { recording, suggestions } = await withTenant(membership.tenantId, async (tx) => {
    const rec = await recordingRepo.get(tx, recordingId)
    if (!rec || rec.personId !== id) return { recording: undefined, suggestions: [] }
    const rows = await ingestSuggestionRepo.listForRecording(tx, recordingId)
    const decrypted = await Promise.all(rows.map(async (r) => ({
      id: r.id, targetKind: r.targetKind, status: r.status, confidence: r.confidence,
      payload: await ingestSuggestionRepo.decryptedPayload(r),
    })))
    return { recording: rec, suggestions: decrypted }
  })

  if (!recording) notFound()

  return (
    <div>
      <PageHeader title="Review recording" back={personDetailsPath(slug, id)} />
      <ReviewScreen slug={slug} personId={id} recording={recording} suggestions={suggestions} />
    </div>
  )
}
```

- [ ] **Step 2: Add thin action wrappers**

```ts
// src/app/(authed)/t/[slug]/person/[id]/recordings/[recordingId]/review/actions.ts
'use server'
import { revalidatePath } from 'next/cache'
import { resolveSuggestionAction, retryRecordingAction, discardRecordingAction } from '@/lib/actions/ingest'
import { recordingReviewPath, personDetailsPath } from '@/lib/paths'

export async function resolve(
  slug: string, personId: string, recordingId: string,
  input: { suggestionId: string; decision: 'accept' | 'reject'; editedPayload?: Record<string, unknown> },
) {
  const result = await resolveSuggestionAction(slug, { ...input, personId })
  if (result.ok) revalidatePath(recordingReviewPath(slug, personId, recordingId))
  return result
}

export async function retry(slug: string, personId: string, recordingId: string) {
  const result = await retryRecordingAction(slug, recordingId)
  if (result.ok) revalidatePath(recordingReviewPath(slug, personId, recordingId))
  return result
}

export async function discard(slug: string, personId: string, recordingId: string) {
  const result = await discardRecordingAction(slug, recordingId)
  if (result.ok) revalidatePath(personDetailsPath(slug, personId))
  return result
}
```

- [ ] **Step 3: Write `ReviewScreen.tsx`**

```tsx
'use client'

import { useState, useEffect, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { resolve, retry, discard } from './actions'
import { personDetailsPath } from '@/lib/paths'
import styles from './review.module.css'

type Suggestion = {
  id: string; targetKind: 'STORY' | 'CONTACT'; status: 'PENDING' | 'ACCEPTED' | 'REJECTED'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'; payload: Record<string, unknown>
}
type Recording = { id: string; status: string; errorMessage: string | null }

export function ReviewScreen({
  slug, personId, recording, suggestions,
}: { slug: string; personId: string; recording: Recording; suggestions: Suggestion[] }) {
  const router = useRouter()

  if (recording.status === 'UPLOADED' || recording.status === 'TRANSCRIBING' || recording.status === 'EXTRACTING') {
    return <ProcessingState slug={slug} personId={personId} recordingId={recording.id} />
  }

  if (recording.status === 'FAILED') {
    return <FailedState slug={slug} personId={personId} recordingId={recording.id} errorMessage={recording.errorMessage} />
  }

  if (suggestions.length === 0) {
    return <p className={styles.empty}>Nothing usable was found in this recording.</p>
  }

  const pending = suggestions.filter((s) => s.status === 'PENDING').length
  return (
    <div className={styles.review}>
      <p className={styles.summary}>{suggestions.length} things found — {suggestions.length - pending} reviewed, {pending} left.</p>
      {suggestions.map((s) => (
        <SuggestionCard key={s.id} slug={slug} personId={personId} recordingId={recording.id} suggestion={s} />
      ))}
    </div>
  )
}

function ProcessingState({ recordingId }: { slug: string; personId: string; recordingId: string }) {
  // Polls by re-navigating to the same server-rendered route every few
  // seconds — this app has no websocket infrastructure anywhere, and a
  // full page re-fetch is consistent with that. useEffect (not a bare
  // setTimeout in the render body) so the timer is scheduled once per
  // mount and cleared on unmount/status change, instead of re-arming on
  // every re-render.
  const router = useRouter()
  useEffect(() => {
    const id = setTimeout(() => router.refresh(), 4000)
    return () => clearTimeout(id)
  }, [router, recordingId])
  return <p className={styles.status}>Processing your recording…</p>
}

function FailedState({
  slug, personId, recordingId, errorMessage,
}: { slug: string; personId: string; recordingId: string; errorMessage: string | null }) {
  const [pending, startTransition] = useTransition()
  const router = useRouter()
  return (
    <div className={styles.failed}>
      <p role="alert">{errorMessage ?? 'Something went wrong processing this recording.'}</p>
      <div className={styles.failedActions}>
        <Button type="button" variant="primary" disabled={pending} onClick={() => startTransition(async () => {
          await retry(slug, personId, recordingId)
          router.refresh()
        })}>
          {pending ? 'Retrying…' : 'Retry'}
        </Button>
        <Button type="button" variant="quiet" disabled={pending} onClick={() => startTransition(async () => {
          await discard(slug, personId, recordingId)
          router.push(personDetailsPath(slug, personId))
        })}>
          Discard
        </Button>
      </div>
    </div>
  )
}

function SuggestionCard({
  slug, personId, recordingId, suggestion,
}: { slug: string; personId: string; recordingId: string; suggestion: Suggestion }) {
  const [editing, setEditing] = useState(false)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  if (suggestion.status !== 'PENDING') {
    return (
      <div className={`${styles.card} ${styles.resolved}`}>
        <SuggestionSummary suggestion={suggestion} />
        <span className={suggestion.status === 'ACCEPTED' ? styles.acceptedTag : styles.rejectedTag}>
          {suggestion.status === 'ACCEPTED' ? '✓ Accepted' : '✕ Rejected'}
        </span>
      </div>
    )
  }

  function act(decision: 'accept' | 'reject', editedPayload?: Record<string, unknown>) {
    startTransition(async () => {
      await resolve(slug, personId, recordingId, { suggestionId: suggestion.id, decision, editedPayload })
      router.refresh()
    })
  }

  return (
    <div className={styles.card}>
      {!editing && <SuggestionSummary suggestion={suggestion} />}
      {editing && <SuggestionEditForm suggestion={suggestion} onSave={(p) => act('accept', p)} onCancel={() => setEditing(false)} />}
      {!editing && (
        <div className={styles.actions}>
          <Button type="button" variant="primary" disabled={pending} onClick={() => act('accept')}>Accept</Button>
          <Button type="button" variant="quiet" disabled={pending} onClick={() => setEditing(true)}>Edit</Button>
          <Button type="button" variant="danger" disabled={pending} onClick={() => act('reject')}>Reject</Button>
        </div>
      )}
    </div>
  )
}

function SuggestionSummary({ suggestion }: { suggestion: Suggestion }) {
  if (suggestion.targetKind === 'STORY') {
    const p = suggestion.payload as { prompt: string; bodyText: string }
    return <p className={styles.value}>{p.bodyText}</p>
  }
  const p = suggestion.payload as { type: string; rawValue: string }
  return <p className={styles.value}>{p.type}: {p.rawValue}</p>
}

function SuggestionEditForm({
  suggestion, onSave, onCancel,
}: { suggestion: Suggestion; onSave: (payload: Record<string, unknown>) => void; onCancel: () => void }) {
  const isStory = suggestion.targetKind === 'STORY'
  const storyPayload = suggestion.payload as { title: string | null; bodyText: string; aboutYear: number | null; isUncertain: boolean; prompt: string }
  const contactPayload = suggestion.payload as { type: string; rawValue: string; visibility: string }
  const [bodyText, setBodyText] = useState(isStory ? storyPayload.bodyText : '')
  const [rawValue, setRawValue] = useState(!isStory ? contactPayload.rawValue : '')

  return (
    <div className={styles.editBody}>
      {isStory ? (
        <Field label="Story">
          <textarea value={bodyText} onChange={(e) => setBodyText(e.target.value)} rows={4} />
        </Field>
      ) : (
        <Field label="Value">
          <input value={rawValue} onChange={(e) => setRawValue(e.target.value)} type="text" />
        </Field>
      )}
      <div className={styles.actions}>
        <Button type="button" variant="primary" onClick={() => onSave(
          isStory ? { ...storyPayload, bodyText } : { ...contactPayload, rawValue },
        )}>
          Save &amp; accept
        </Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel edit</Button>
      </div>
    </div>
  )
}
```

- [ ] **Step 4: Write `review.module.css`**

Match the card/group-bar visual language validated in the review-screen mockup during brainstorming — reuse `src/app/ui/tokens.css` variables throughout, same as every other module in this app.

- [ ] **Step 5: Manual verification**

With a completed recording from Task 12's manual check (or one seeded directly via `ingestSuggestionRepo.createMany` in a scratch script), open the review route and confirm: pending suggestions show Accept/Edit/Reject; Edit reveals the field and Save & accept commits it; Accept/Reject update the card to a resolved state on refresh; a FAILED recording shows Retry/Discard; Retry re-processes without re-uploading.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(authed)/t/[slug]/person/[id]/recordings/"
git commit -m "feat(ingest): review screen — field-by-field accept/edit/reject"
```

---

### Task 14: End-to-end action tests for the full accept/reject flow

**Files:**
- Modify: `tests/actions-ingest.test.ts` (fill in the placeholder seeding calls left in Task 11, Step 2, now that the review-screen action wrappers exist to confirm the shape end to end)

**Interfaces:**
- Consumes: everything from Tasks 3-11.

- [ ] **Step 1: Fill in the seeding helper in every placeholder test from Task 11**

Read `tests/actions-story.test.ts` for the exact session/member-seeding helper (its name and import path), and use it to complete every test in `tests/actions-ingest.test.ts` that was left with a `// ...seed...` comment. Each test should end up fully executable with no comments describing unwritten setup.

- [ ] **Step 2: Run the full suite**

Run: `npm test`
Expected: all tests pass, including the now-complete `tests/actions-ingest.test.ts`.

- [ ] **Step 3: Commit**

```bash
git add tests/actions-ingest.test.ts
git commit -m "test(ingest): complete the actions-ingest seeding, full suite green"
```

---

### Task 15: Manual QA doc

**Files:**
- Create: `docs/QA-audio-ingest.md`

**Interfaces:** none — documentation only.

- [ ] **Step 1: Write the QA doc, following `docs/QA-contacts.md`/`docs/QA-invites.md`'s existing format**

Read one of those two files first to match its exact structure (numbered checks, pass/fail columns, last-run date). Cover, at minimum:
- Desktop Chrome: record via mic, stop, upload completes, lands on review.
- Desktop Chrome: file-upload fallback (skip mic entirely).
- Mobile Safari (iOS): record via mic; if `MediaRecorder` support is flaky on the test device, confirm the upload fallback still works and is reachable without the mic path.
- Mobile Chrome (Android): same as above.
- Review screen: Accept a STORY suggestion → appears on the Stories tab. Accept a CONTACT suggestion → appears on Contacts, masked per the existing reveal rules, with an ORAL source visible if source citation is surfaced anywhere in the UI (Phase 1 doesn't require its own display — confirm it doesn't crash anything, not that it renders somewhere unspecced). Edit a suggestion before accepting → the edited text is what lands, not the original proposal. Reject a suggestion → confirm it never appears anywhere in the person's record.
- A recording that finds nothing → the "nothing usable was found" message, not an error state.
- Permissions: a MEMBER without contact-write access on a person can see a CONTACT suggestion card but Accept/Edit are unavailable or refused.
- A FAILED recording (simulate by killing network mid-transcription, or temporarily pointing `OPENAI_API_KEY` at a bad value) shows Retry and Discard; Retry succeeds without re-uploading.
- Rate limit: the 11th recording attempt in a day for one user is refused with a plain-language message.

- [ ] **Step 2: Run every check against the dev server, recording pass/fail and the date**

- [ ] **Step 3: Commit**

```bash
git add docs/QA-audio-ingest.md
git commit -m "docs: QA checklist for audio ingest"
```

---

## Self-Review Notes

**Spec coverage:** §2 (architecture/pipeline) → Tasks 1, 6, 8, 11. §3 (data model, including the eager-source-creation idempotency fix and CONTACT encryption) → Tasks 1, 4, 11. §4 (extraction: Whisper, Claude Opus 5 structured output, dedup context, guardrails) → Tasks 6, 7, 11. §5 (UI: entry point, bottom sheet, review cards) → Tasks 12, 13. §6 (permissions) → Task 11 (`mayWriteContactsOn` gate; STORY-add confirmed unrestricted for any member per `src/lib/db/queries/story-permissions.ts` — the spec's "mayEditStory" reference was for *editing* an existing story, not adding one; this plan uses the correct, verified predicate). §7 (error handling, sweep, idempotency) → Tasks 8, 9. §8 (testing) → every task's Test row, plus Task 15. §9 (phasing) → this plan implements Phase 1 only; every STORY/CONTACT-specific choice in Tasks 1-13 leaves room for Phase 2's NAME/EVENT/PERSON_FIELD kinds without a redesign (the `targetKind` enum and `ingest_suggestion` shape already anticipate them). §10 (open numbers) → constants pinned in Global Constraints, tunable.

**Placeholder scan:** the two "seed tenant/member" comments left in Task 11 Step 2 are resolved in Task 14 by reading and reusing an existing test helper — not left unresolved at plan's end. No other TBD/TODO remains.

**Type consistency:** `SuggestionProposal`/`StoryProposal`/`ContactProposal` (Task 4) are the same types `extractSuggestions` (Task 7) returns and `ingestSuggestionRepo.createMany` (Task 4) consumes. `Recording`/`RecordingCreate` (Task 3) match what Tasks 8, 9, 11 call. `recordingReviewPath` (Task 10) is the only place that route is composed; Tasks 12 and 13 both import it rather than re-deriving the string.
