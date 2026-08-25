# Phase 0: Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Multi-tenant genealogy schema with RLS, a GEDCOM 5.5.1 exporter proven by a test-only-parser round trip in CI, encrypted contact storage, revision capture, seed fixtures covering every genealogical edge case, and a verified backup/restore pipeline to Cloudflare R2.

**Architecture:** Single Next.js (App Router) service; all phase-0 work lives in `src/lib` (domain + db) and `scripts/` (ops), no UI. Postgres via Drizzle with hand-written SQL for recursive traversal; tenancy enforced twice — a repository layer that requires a tenant scope, and Postgres RLS keyed on a per-transaction setting. Backups run as a Railway cron service from the same repo.

**Tech Stack:** Next.js (App Router) + TypeScript strict, Drizzle ORM + `pg`, Postgres 16 (Docker locally, Railway prod), Vitest, `libphonenumber-js`, `@aws-sdk/client-s3` (R2), `tsx` for scripts, GitHub Actions CI, `parse-gedcom` as **devDependency only**.

## Global Constraints

Copied from the brief; every task implicitly includes these.

- Dates are ranges with qualifiers: `date_qualifier ENUM: EXACT|ABOUT|BEFORE|AFTER|BETWEEN|UNKNOWN`, `date_start DATE NULL`, `date_end DATE NULL`, `date_text TEXT NULL` — `date_text` preserved verbatim forever.
- Pedigree is a DAG, not a tree. No layout or query that assumes a single parent path. Recursive CTEs need a depth cap and visited-set guard.
- Facts belong to sources: assertions with `is_preferred`, never silent overwrite.
- Presumed living = no death event AND (birth date absent OR birth within last 100 years). `privacy_override ENUM: DEFAULT|ALWAYS_HIDE|ALWAYS_SHOW` on person.
- GEDCOM 5.5.1 **export only**. No import parser in production code — parser is a test-only dependency. CI fails if schema changes break export.
- Every domain table carries `tenant_id NOT NULL`; composite indexes lead on it. No code path reads a domain table without a tenant scope. RLS as second line of defence.
- Contact info: encrypted at rest with app-level key (separate from DB creds), excluded from GEDCOM/exports unconditionally, redacted in the revision log (change recorded, values never), phones normalized to E.164 before hashing.
- Soft delete only on person, event, union, media (`deleted_at`, `deleted_by`); merge is `merged_into_id`, never deletion. Revision table is append-only — no updates, no deletes, enforced in the DB.
- No placeholder files/stubs for later phases. Phase gate: stop after phase 0 and report; do not start phase 1.
- `user.email` unique globally; `google_sub` nullable.
- Storage: Cloudflare R2 (user-confirmed). Railway Postgres provisioned at END of phase 0 (user-confirmed); all dev/test against local Docker. Private GitHub repo + Actions CI (user-confirmed).
- Package manager: npm. Node 24.
- Per user's global CLAUDE.md: immediately before every git commit, output exactly one line `Skill candidate: <name> - <desc>` or `Skill candidate: none.`

**Deviations from the brief, decided here (raise, don't silently substitute):**

1. **Table `union` → `family_union`.** `UNION` is a reserved word in SQL; the recursive CTEs in this phase are hand-written SQL and quoting `"union"` everywhere is a standing footgun. Concept unchanged.
2. **`date_precision ENUM: DAY|MONTH|YEAR` added** to every date-fields group. GEDCOM must render "ABT 1850" (year) vs "ABT 12 JAN 1850" (day); a bare DATE column cannot distinguish "1850" from "Jan 1 1850". Without this column the round-trip test cannot preserve fixture dates. This is the brief's own "add the column and say why" clause.
3. **`is_living_computed` is an app-level function, not a generated column.** Postgres generated columns cannot reference other tables, and living-status depends on the `event` table. `computeLivingStatus()` in `src/lib/domain/living.ts` is the single source of truth.
4. **GEDCOM exporter has two modes.** `share` (default: living-person suppression applied) and `archive` (full data, used ONLY by the weekly backup export — a suppressed backup would silently lose data). Contact info is excluded from BOTH modes unconditionally.
5. **One-sided adoption in GEDCOM:** 5.5.1's `PEDI` is per-family, not per-parent. We emit `PEDI adopted` when either side is ADOPTED plus a `NOTE` recording the per-parent detail, so the round trip preserves the fact.

---

## File Structure

```
family-tree/
├── docker-compose.yml               # local Postgres 16
├── drizzle.config.ts
├── drizzle/                         # generated SQL migrations + custom RLS migration
├── .env.example  .env.test
├── .github/workflows/ci.yml  .github/dependabot.yml
├── scripts/
│   ├── bootstrap-db.ts              # create test/dev DB, roles, grants (runs as superuser)
│   ├── migrate.ts                   # drizzle migrator (MIGRATIONS_DATABASE_URL)
│   ├── seed.ts                      # seed fixture into dev DB
│   ├── backup-nightly.ts            # pg_dump | encrypt | R2, prune >30d; weekly GEDCOM+manifest on Sundays
│   └── restore-drill.ts             # fresh PG, restore, verify rows/decrypt/media keys
├── docs/runbooks/restore-drill.md
├── src/lib/
│   ├── crypto/contact-crypto.ts     # AES-256-GCM + HKDF + HMAC hash + E.164 normalize
│   ├── db/
│   │   ├── schema.ts                # ALL tables (single source of truth)
│   │   ├── client.ts                # pg Pool + drizzle — imported ONLY by tenant.ts, migrate, scripts, tests
│   │   ├── tenant.ts                # withTenant() — the only domain-data entry point
│   │   ├── repos/                   # person.ts, names.ts, unions.ts, events.ts, places.ts, sources.ts, contacts.ts
│   │   ├── revisions.ts             # diff + append revision rows (redaction-aware)
│   │   └── queries/traversal.ts     # recursive CTEs: ancestorsOf, descendantsOf
│   ├── domain/living.ts
│   ├── gedcom/
│   │   ├── date.ts                  # date fields → GEDCOM DATE string
│   │   ├── export.ts                # snapshot → GEDCOM text (pure)
│   │   └── snapshot.ts              # tenant-scoped data gather
│   └── fixtures/sullivan.ts         # the edge-case fixture, used by tests AND scripts/seed.ts
└── tests/
    ├── helpers/db.ts                # test DB lifecycle, truncate, admin connection
    ├── crypto.test.ts  schema.test.ts  rls-isolation.test.ts  repos-revisions.test.ts
    ├── living.test.ts  traversal.test.ts  gedcom-date.test.ts  gedcom-export.test.ts
    ├── gedcom-roundtrip.test.ts  dump-redaction.test.ts
    └── vitest.globalSetup.ts
```

---

### Task 1: Scaffold, local Postgres, CI, GitHub repo

**Files:**
- Create: Next.js scaffold (via create-next-app), `docker-compose.yml`, `.env.example`, `.env.test`, `vitest.config.ts`, `tests/smoke.test.ts`, `.github/workflows/ci.yml`, `.github/dependabot.yml`

**Interfaces:**
- Produces: `npm test` (vitest), `npm run dev` unused this phase; env var names `DATABASE_URL`, `MIGRATIONS_DATABASE_URL`, `CONTACT_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`.

- [ ] **Step 1: Scaffold Next.js in the current (empty) directory**

```bash
npx create-next-app@latest . --ts --eslint --app --src-dir --no-tailwind --import-alias "@/*" --use-npm
npm i drizzle-orm pg libphonenumber-js tsx @aws-sdk/client-s3
npm i -D drizzle-kit vitest @types/pg parse-gedcom dotenv
```

If `parse-gedcom` fails to install or its API doesn't match Task 11's usage, see the fallback parser in Task 11 — do not substitute a production import path.

- [ ] **Step 2: Local Postgres**

`docker-compose.yml`:

```yaml
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_PASSWORD: postgres
    ports:
      - "5433:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
volumes:
  pgdata:
```

Port 5433 to avoid colliding with any local Postgres. Run `docker compose up -d` and verify `docker compose exec db pg_isready`.

- [ ] **Step 3: Env files**

`.env.example` (committed, no real secrets):

```
# App role — RLS enforced, no DELETE grant
DATABASE_URL=postgres://app_rw:app_rw@localhost:5433/familytree
# Owner role — migrations, backups, test truncation
MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5433/familytree
# base64, 32 bytes. Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
CONTACT_ENCRYPTION_KEY=
BACKUP_ENCRYPTION_KEY=
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=
```

`.env.test` (committed — test-only throwaway keys, clearly marked):

```
# TEST-ONLY values. Never reuse outside tests.
DATABASE_URL=postgres://app_rw:app_rw@localhost:5433/familytree_test
MIGRATIONS_DATABASE_URL=postgres://postgres:postgres@localhost:5433/familytree_test
CONTACT_ENCRYPTION_KEY=dGVzdC1vbmx5LWtleS10ZXN0LW9ubHkta2V5LTEyMzQ=
BACKUP_ENCRYPTION_KEY=dGVzdC1vbmx5LWJhY2t1cC1rZXktMTIzNDU2Nzg5MDEy
```

Ensure `.gitignore` covers `.env` and `.env.local` (create-next-app default does).

- [ ] **Step 4: Vitest config + smoke test**

`vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/vitest.globalSetup.ts'],
    fileParallelism: false, // tests share one DB; serial keeps truncation sane
    testTimeout: 30_000,
  },
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
})
```

`tests/smoke.test.ts`:

```ts
import { describe, it, expect } from 'vitest'

describe('smoke', () => {
  it('runs', () => { expect(1 + 1).toBe(2) })
})
```

`tests/vitest.globalSetup.ts` (placeholder-free minimal version; Task 3 extends it):

```ts
import 'dotenv/config'
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.test', override: true })

export default async function setup() {}
```

Add npm scripts to `package.json`:

```json
"test": "vitest run",
"db:generate": "drizzle-kit generate",
"db:migrate": "tsx scripts/migrate.ts",
"db:bootstrap": "tsx scripts/bootstrap-db.ts",
"db:seed": "tsx scripts/seed.ts",
"backup:nightly": "tsx scripts/backup-nightly.ts",
"drill:restore": "tsx scripts/restore-drill.ts"
```

Run `npm test` → smoke passes. Run `npx tsc --noEmit` → clean.

- [ ] **Step 5: CI workflow + dependabot**

`.github/workflows/ci.yml`:

```yaml
name: ci
on:
  push: { branches: [main] }
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env: { POSTGRES_PASSWORD: postgres }
        ports: ['5433:5432']
        options: >-
          --health-cmd pg_isready --health-interval 5s
          --health-timeout 5s --health-retries 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - run: npx tsc --noEmit
      - run: npm run lint
      - name: Bootstrap DB (roles, grants, test database)
        run: npm run db:bootstrap
      - run: npm run db:migrate
        env: { NODE_ENV: test }
      - run: npm test
      - name: Secret scan
        uses: gitleaks/gitleaks-action@v2
        env: { GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }} }
```

Note: `db:bootstrap` and `db:migrate` read `.env.test`, which points at `localhost:5433` — matching the service port mapping above. GitHub runners ship `pg_dump`/`psql`; if the client major version is older than 16 and `pg_dump` errors, add `sudo apt-get install -y postgresql-client-16` with the PGDG repo.

`.github/dependabot.yml`:

```yaml
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule: { interval: weekly }
  - package-ecosystem: github-actions
    directory: /
    schedule: { interval: weekly }
```

- [ ] **Step 6: Git init, initial commit, private GitHub repo**

```bash
git init -b main
git add -A
git commit -m "chore: scaffold Next.js app, local Postgres, Vitest, CI"
gh repo create family-tree --private --source=. --push
```

Verify the Actions run goes green (bootstrap/migrate are no-ops until Task 3 — the scripts must exist by then; until then CI runs only tsc/lint/smoke, so temporarily guard: if `scripts/bootstrap-db.ts` doesn't exist yet, omit those two workflow steps in this commit and add them in Task 3's commit).

---

### Task 2: Contact crypto module

**Files:**
- Create: `src/lib/crypto/contact-crypto.ts`
- Test: `tests/crypto.test.ts`

**Interfaces:**
- Produces:
  - `encryptContactValue(plaintext: string): Buffer` — AES-256-GCM, layout `iv(12) || tag(16) || ciphertext`
  - `decryptContactValue(encrypted: Buffer): string` — throws `ContactCryptoError` on tamper/missing key
  - `normalizePhoneE164(raw: string, defaultCountry?: string): string` — throws `ContactCryptoError` if unparseable; default country `'US'`
  - `hashContactValue(normalized: string): string` — HMAC-SHA256 hex, key derived from master via HKDF
  - `class ContactCryptoError extends Error`

- [ ] **Step 1: Write failing tests**

`tests/crypto.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  encryptContactValue, decryptContactValue,
  normalizePhoneE164, hashContactValue, ContactCryptoError,
} from '@/lib/crypto/contact-crypto'

describe('contact crypto', () => {
  it('round-trips a value', () => {
    const buf = encryptContactValue('+15551234567')
    expect(decryptContactValue(buf)).toBe('+15551234567')
  })

  it('produces different ciphertext for same plaintext (random IV)', () => {
    expect(encryptContactValue('x').equals(encryptContactValue('x'))).toBe(false)
  })

  it('ciphertext does not contain plaintext', () => {
    const buf = encryptContactValue('+15551234567')
    expect(buf.toString('latin1')).not.toContain('5551234567')
  })

  it('throws on tampered ciphertext', () => {
    const buf = encryptContactValue('secret')
    buf[buf.length - 1] ^= 0xff
    expect(() => decryptContactValue(buf)).toThrow(ContactCryptoError)
  })

  it('normalizes US phone formats to one E.164 string', () => {
    expect(normalizePhoneE164('(555) 123-4567')).toBe('+15551234567')
    expect(normalizePhoneE164('555.123.4567')).toBe('+15551234567')
    expect(normalizePhoneE164('+1 555 123 4567')).toBe('+15551234567')
  })

  it('throws on garbage phone input', () => {
    expect(() => normalizePhoneE164('not a phone')).toThrow(ContactCryptoError)
  })

  it('hash is deterministic and not the plaintext', () => {
    const h = hashContactValue('+15551234567')
    expect(h).toBe(hashContactValue('+15551234567'))
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).not.toContain('555')
  })
})
```

- [ ] **Step 2: Run to verify failure** — `npm test -- tests/crypto.test.ts` → FAIL (module not found).

- [ ] **Step 3: Implement**

`src/lib/crypto/contact-crypto.ts`:

```ts
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { parsePhoneNumberFromString } from 'libphonenumber-js'

export class ContactCryptoError extends Error {}

const IV_LEN = 12
const TAG_LEN = 16

function masterKey(): Buffer {
  const raw = process.env.CONTACT_ENCRYPTION_KEY
  if (!raw) throw new ContactCryptoError('CONTACT_ENCRYPTION_KEY is not set')
  const key = Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new ContactCryptoError('CONTACT_ENCRYPTION_KEY must be 32 bytes base64')
  return key
}

function derive(label: 'enc' | 'hash'): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey(), Buffer.alloc(0), Buffer.from(`contact-${label}`), 32))
}

export function encryptContactValue(plaintext: string): Buffer {
  const iv = randomBytes(IV_LEN)
  const cipher = createCipheriv('aes-256-gcm', derive('enc'), iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ct])
}

export function decryptContactValue(encrypted: Buffer): string {
  if (encrypted.length < IV_LEN + TAG_LEN) throw new ContactCryptoError('ciphertext too short')
  const iv = encrypted.subarray(0, IV_LEN)
  const tag = encrypted.subarray(IV_LEN, IV_LEN + TAG_LEN)
  const ct = encrypted.subarray(IV_LEN + TAG_LEN)
  try {
    const decipher = createDecipheriv('aes-256-gcm', derive('enc'), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
  } catch {
    throw new ContactCryptoError('decryption failed: wrong key or tampered ciphertext')
  }
}

export function normalizePhoneE164(raw: string, defaultCountry: 'US' | string = 'US'): string {
  const parsed = parsePhoneNumberFromString(raw, defaultCountry as never)
  if (!parsed || !parsed.isValid()) {
    throw new ContactCryptoError(`cannot parse phone number: ${raw}`)
  }
  return parsed.number
}

export function hashContactValue(normalized: string): string {
  return createHmac('sha256', derive('hash')).update(normalized, 'utf8').digest('hex')
}
```

- [ ] **Step 4: Run tests** — `npm test -- tests/crypto.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: contact crypto (AES-256-GCM, HKDF, E.164 normalize, HMAC hash)"`

---

### Task 3: Full schema, migrations, DB bootstrap

**Files:**
- Create: `src/lib/db/schema.ts`, `src/lib/db/client.ts`, `scripts/bootstrap-db.ts`, `scripts/migrate.ts`, `drizzle.config.ts`, `tests/helpers/db.ts`
- Modify: `tests/vitest.globalSetup.ts`, `.github/workflows/ci.yml` (enable bootstrap+migrate steps if omitted in Task 1)
- Test: `tests/schema.test.ts`

**Interfaces:**
- Produces: every exported table/enum below (later tasks import from `@/lib/db/schema`); `db` and `pool` from `@/lib/db/client` (internal use only: tenant.ts, scripts, tests); `adminQuery(sql, params?)` and `resetDomainTables()` from `tests/helpers/db`.

- [ ] **Step 1: Write the schema**

`src/lib/db/schema.ts` — the single source of truth. Full content:

```ts
import {
  pgTable, pgEnum, uuid, text, boolean, timestamp, date, integer,
  jsonb, doublePrecision, customType, index, uniqueIndex,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// ---- enums ----
export const dateQualifierEnum = pgEnum('date_qualifier', ['EXACT', 'ABOUT', 'BEFORE', 'AFTER', 'BETWEEN', 'UNKNOWN'])
export const datePrecisionEnum = pgEnum('date_precision', ['DAY', 'MONTH', 'YEAR'])
export const sexEnum = pgEnum('sex_at_birth', ['M', 'F', 'U'])
export const privacyOverrideEnum = pgEnum('privacy_override', ['DEFAULT', 'ALWAYS_HIDE', 'ALWAYS_SHOW'])
export const nameTypeEnum = pgEnum('name_type', ['BIRTH', 'MARRIED', 'RELIGIOUS', 'NICKNAME', 'ANGLICIZED', 'ALTERNATE'])
export const unionTypeEnum = pgEnum('union_type', ['MARRIAGE', 'PARTNERSHIP', 'UNKNOWN'])
export const parentRelEnum = pgEnum('parent_relationship', ['BIOLOGICAL', 'ADOPTED', 'STEP', 'FOSTER', 'GUARDIAN', 'UNKNOWN'])
export const eventSubjectEnum = pgEnum('event_subject_type', ['PERSON', 'UNION'])
export const eventTypeEnum = pgEnum('event_type', ['BIRTH', 'DEATH', 'BURIAL', 'MARRIAGE', 'DIVORCE', 'IMMIGRATION', 'NATURALIZATION', 'RESIDENCE', 'MILITARY', 'OCCUPATION', 'EDUCATION', 'OTHER'])
export const sourceTypeEnum = pgEnum('source_type', ['DOCUMENT', 'PHOTO', 'ORAL', 'WEBSITE', 'RECORD'])
export const confidenceEnum = pgEnum('confidence', ['HIGH', 'MEDIUM', 'LOW', 'UNVERIFIED'])
export const membershipRoleEnum = pgEnum('membership_role', ['CURATOR', 'MEMBER'])
export const contactTypeEnum = pgEnum('contact_type', ['PHONE_MOBILE', 'PHONE_HOME', 'EMAIL', 'ADDRESS'])
export const contactVisibilityEnum = pgEnum('contact_visibility', ['MEMBERS', 'CURATORS', 'SELF'])
export const storySubjectEnum = pgEnum('story_subject_type', ['PERSON', 'UNION', 'NONE'])

// ---- infrastructure tables (no RLS; repo-layer scoped) ----
export const tenant = pgTable('tenant', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdBy: uuid('created_by'),
  plan: text('plan').notNull().default('free'), // placeholder per brief §13
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const appUser = pgTable('app_user', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull().unique(),
  googleSub: text('google_sub').unique(),
  passwordHash: text('password_hash'),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const membership = pgTable('membership', {
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  userId: uuid('user_id').notNull().references(() => appUser.id),
  role: membershipRoleEnum('role').notNull().default('MEMBER'),
  linkedPersonId: uuid('linked_person_id'),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  invitedBy: uuid('invited_by'),
}, (t) => [uniqueIndex('membership_pk').on(t.tenantId, t.userId)])

// ---- shared column groups ----
const auditCols = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}
const softDeleteCols = {
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
}

// ---- domain tables (all RLS'd, all tenant_id NOT NULL) ----
export const person = pgTable('person', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  sexAtBirth: sexEnum('sex_at_birth').notNull().default('U'),
  privacyOverride: privacyOverrideEnum('privacy_override').notNull().default('DEFAULT'),
  notes: text('notes'),
  mergedIntoId: uuid('merged_into_id'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('person_tenant_idx').on(t.tenantId, t.id)])

export const personName = pgTable('person_name', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  type: nameTypeEnum('type').notNull().default('BIRTH'),
  given: text('given'),
  middle: text('middle'),
  surname: text('surname'),
  suffix: text('suffix'),
  isPreferred: boolean('is_preferred').notNull().default(false),
  sourceId: uuid('source_id'),
  ...auditCols,
}, (t) => [index('person_name_tenant_idx').on(t.tenantId, t.personId)])

export const familyUnion = pgTable('family_union', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  partnerAId: uuid('partner_a_id').references(() => person.id),
  partnerBId: uuid('partner_b_id').references(() => person.id),
  type: unionTypeEnum('type').notNull().default('UNKNOWN'),
  isCurrent: boolean('is_current').notNull().default(true),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('family_union_tenant_idx').on(t.tenantId, t.id)])

export const childLink = pgTable('child_link', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  unionId: uuid('union_id').notNull().references(() => familyUnion.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  relationshipToParentA: parentRelEnum('relationship_to_parent_a').notNull().default('UNKNOWN'),
  relationshipToParentB: parentRelEnum('relationship_to_parent_b').notNull().default('UNKNOWN'),
  ...auditCols,
}, (t) => [
  index('child_link_tenant_union_idx').on(t.tenantId, t.unionId),
  index('child_link_tenant_person_idx').on(t.tenantId, t.personId),
])

export const place = pgTable('place', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  rawText: text('raw_text').notNull(),
  normalizedName: text('normalized_name'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  country: text('country'),
  ...auditCols,
}, (t) => [index('place_tenant_idx').on(t.tenantId, t.id)])

export const event = pgTable('event', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  subjectType: eventSubjectEnum('subject_type').notNull(),
  subjectId: uuid('subject_id').notNull(),
  type: eventTypeEnum('type').notNull(),
  dateQualifier: dateQualifierEnum('date_qualifier').notNull().default('UNKNOWN'),
  datePrecision: datePrecisionEnum('date_precision').notNull().default('DAY'),
  dateStart: date('date_start'),
  dateEnd: date('date_end'),
  dateText: text('date_text'),
  placeId: uuid('place_id').references(() => place.id),
  description: text('description'),
  isPreferred: boolean('is_preferred').notNull().default(false),
  sourceId: uuid('source_id'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('event_tenant_subject_idx').on(t.tenantId, t.subjectType, t.subjectId)])

export const source = pgTable('source', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  type: sourceTypeEnum('type').notNull(),
  title: text('title').notNull(),
  citation: text('citation'),
  url: text('url'),
  mediaId: uuid('media_id'),
  confidence: confidenceEnum('confidence').notNull().default('MEDIUM'),
  ...auditCols,
}, (t) => [index('source_tenant_idx').on(t.tenantId, t.id)])

export const media = pgTable('media', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  r2Key: text('r2_key').notNull(),
  mime: text('mime').notNull(),
  originalFilename: text('original_filename'),
  caption: text('caption'),
  takenDateQualifier: dateQualifierEnum('taken_date_qualifier').notNull().default('UNKNOWN'),
  takenDatePrecision: datePrecisionEnum('taken_date_precision').notNull().default('DAY'),
  takenDateStart: date('taken_date_start'),
  takenDateEnd: date('taken_date_end'),
  takenDateText: text('taken_date_text'),
  uploadedBy: uuid('uploaded_by'),
  exif: jsonb('exif'),
  ...auditCols, ...softDeleteCols,
}, (t) => [index('media_tenant_idx').on(t.tenantId, t.id)])

export const mediaTag = pgTable('media_tag', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  mediaId: uuid('media_id').notNull().references(() => media.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  boundingBox: jsonb('bounding_box'),
  taggedBy: uuid('tagged_by'),
  ...auditCols,
}, (t) => [index('media_tag_tenant_idx').on(t.tenantId, t.mediaId)])

export const story = pgTable('story', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  subjectType: storySubjectEnum('subject_type').notNull().default('NONE'),
  subjectId: uuid('subject_id'),
  title: text('title'),
  bodyText: text('body_text'),
  audioR2Key: text('audio_r2_key'),
  transcript: text('transcript'),
  authorUserId: uuid('author_user_id'),
  aboutYear: integer('about_year'),
  ...auditCols,
}, (t) => [index('story_tenant_idx').on(t.tenantId, t.id)])

export const contactMethod = pgTable('contact_method', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  personId: uuid('person_id').notNull().references(() => person.id),
  type: contactTypeEnum('type').notNull(),
  valueEncrypted: bytea('value_encrypted').notNull(),
  valueHash: text('value_hash').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  visibility: contactVisibilityEnum('visibility').notNull().default('MEMBERS'),
  exportOptOut: boolean('export_opt_out').notNull().default(false),
  suppressedAt: timestamp('suppressed_at', { withTimezone: true }),
  suppressedBy: uuid('suppressed_by'),
  addedBy: uuid('added_by'),
  ...auditCols,
}, (t) => [
  index('contact_tenant_person_idx').on(t.tenantId, t.personId),
  index('contact_tenant_hash_idx').on(t.tenantId, t.valueHash),
])

export const revision = pgTable('revision', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id').notNull().references(() => tenant.id),
  tableName: text('table_name').notNull(),
  recordId: uuid('record_id').notNull(),
  field: text('field').notNull(),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  redacted: boolean('redacted').notNull().default(false),
  changedBy: uuid('changed_by'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  reason: text('reason'),
}, (t) => [index('revision_tenant_record_idx').on(t.tenantId, t.tableName, t.recordId)])

// Every table RLS applies to. Used by the RLS migration generator and tests.
export const DOMAIN_TABLES = [
  'person', 'person_name', 'family_union', 'child_link', 'place', 'event',
  'source', 'media', 'media_tag', 'story', 'contact_method', 'revision',
] as const
```

Notes locked in here: `revision.redacted` marks contact-change rows whose values are nulled (brief §6.1); `story.subjectType` gains `NONE` because stories can attach to nothing; `membership.linked_person_id` and `source.media_id` are plain uuids (not FKs) to avoid circular references — enforced in the repo layer.

- [ ] **Step 2: DB client, drizzle config, migrator, bootstrap**

`src/lib/db/client.ts`:

```ts
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema'

// App-role pool. RLS is enforced on this connection; domain reads/writes
// must go through withTenant() in tenant.ts — never import this in app code.
export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool, { schema })
```

`drizzle.config.ts`:

```ts
import 'dotenv/config'
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './src/lib/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.MIGRATIONS_DATABASE_URL! },
})
```

`scripts/migrate.ts`:

```ts
import 'dotenv/config'
import * as dotenv from 'dotenv'
if (process.env.NODE_ENV === 'test') dotenv.config({ path: '.env.test', override: true })
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

async function main() {
  const pool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })
  await migrate(drizzle(pool), { migrationsFolder: './drizzle' })
  await pool.end()
  console.log('migrations applied')
}
main().catch((e) => { console.error(e); process.exit(1) })
```

`scripts/bootstrap-db.ts` — idempotent; creates databases and the app role with least-privilege grants (note: **no DELETE grant anywhere** — soft delete only; revision gets no UPDATE either):

```ts
import 'dotenv/config'
import { Client } from 'pg'

const ADMIN = process.env.MIGRATIONS_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres'

async function run(dbName: string) {
  const admin = new Client({ connectionString: ADMIN.replace(/\/[^/]*$/, '/postgres') })
  await admin.connect()
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName])
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${dbName}`)
  const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'app_rw'")
  if (role.rowCount === 0) await admin.query("CREATE ROLE app_rw LOGIN PASSWORD 'app_rw' NOSUPERUSER NOBYPASSRLS")
  await admin.end()

  const dbAdmin = new Client({ connectionString: ADMIN.replace(/\/[^/]*$/, `/${dbName}`) })
  await dbAdmin.connect()
  await dbAdmin.query('GRANT USAGE ON SCHEMA public TO app_rw')
  // Grants are re-applied after every migration via default privileges:
  await dbAdmin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO app_rw')
  await dbAdmin.query('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO app_rw')
  await dbAdmin.end()
  console.log(`bootstrapped ${dbName}`)
}

async function main() {
  await run('familytree')
  await run('familytree_test')
}
main().catch((e) => { console.error(e); process.exit(1) })
```

- [ ] **Step 3: Generate migration + write failing schema test**

```bash
npm run db:generate        # produces drizzle/0000_*.sql
NODE_ENV=test npm run db:bootstrap
NODE_ENV=test npm run db:migrate
```

`tests/helpers/db.ts`:

```ts
import { Pool } from 'pg'
import * as schemaModule from '@/lib/db/schema'

// Owner connection: bypasses app-role restrictions for setup/assertions.
export const adminPool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })

export async function adminQuery(text: string, params?: unknown[]) {
  return adminPool.query(text, params)
}

export async function resetDomainTables() {
  const tables = [...schemaModule.DOMAIN_TABLES, 'membership', 'tenant', 'app_user']
  await adminPool.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`)
}
```

`tests/vitest.globalSetup.ts` — replace with:

```ts
import * as dotenv from 'dotenv'
dotenv.config({ path: '.env.test', override: true })
import { execSync } from 'node:child_process'

export default async function setup() {
  execSync('npm run db:bootstrap', { stdio: 'inherit', env: { ...process.env } })
  execSync('npm run db:migrate', { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' } })
}
```

`tests/schema.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { adminQuery } from './helpers/db'
import { DOMAIN_TABLES } from '@/lib/db/schema'

describe('schema invariants', () => {
  it('every domain table has tenant_id NOT NULL', async () => {
    for (const table of DOMAIN_TABLES) {
      const res = await adminQuery(
        `SELECT is_nullable FROM information_schema.columns
         WHERE table_name = $1 AND column_name = 'tenant_id'`, [table])
      expect(res.rowCount, `${table} missing tenant_id`).toBe(1)
      expect(res.rows[0].is_nullable, `${table}.tenant_id nullable`).toBe('NO')
    }
  })

  it('every domain table has a composite index leading on tenant_id', async () => {
    for (const table of DOMAIN_TABLES) {
      const res = await adminQuery(
        `SELECT count(*)::int AS n FROM pg_indexes
         WHERE tablename = $1 AND indexdef LIKE '%(tenant_id%'`, [table])
      expect(res.rows[0].n, `${table} lacks tenant-leading index`).toBeGreaterThan(0)
    }
  })

  it('event has range-with-qualifier date fields, no bare mandatory date', async () => {
    const res = await adminQuery(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'event'`)
    const cols = res.rows.map((r) => r.column_name)
    for (const c of ['date_qualifier', 'date_precision', 'date_start', 'date_end', 'date_text']) {
      expect(cols).toContain(c)
    }
  })

  it('app_rw has no DELETE privilege on any domain table', async () => {
    for (const table of DOMAIN_TABLES) {
      const res = await adminQuery(
        `SELECT has_table_privilege('app_rw', $1, 'DELETE') AS can_delete`, [table])
      expect(res.rows[0].can_delete, `${table} deletable by app_rw`).toBe(false)
    }
  })
})
```

- [ ] **Step 4: Run** — `npm test -- tests/schema.test.ts`. Fix migration/bootstrap until PASS. Then run FULL suite to catch regressions.

- [ ] **Step 5: Enable the CI bootstrap/migrate steps** (if omitted in Task 1), commit:

```bash
git add -A && git commit -m "feat: full multi-tenant schema, migrations, least-privilege DB roles"
git push
```

Verify CI green before continuing.

---

### Task 4: RLS + tenant-scoped repository entry point + isolation tests

**Files:**
- Create: `drizzle/` custom migration (via `drizzle-kit generate --custom --name rls`), `src/lib/db/tenant.ts`
- Test: `tests/rls-isolation.test.ts`

**Interfaces:**
- Produces:
  - `withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>` — opens a transaction on the app-role pool, sets `app.tenant_id` via `set_config(..., true)` (transaction-local), runs `fn`.
  - `type TenantTx` — the drizzle transaction type; all repos (Task 5) take it as first arg.

- [ ] **Step 1: Write the RLS migration**

`npx drizzle-kit generate --custom --name rls` then fill the generated SQL file:

```sql
-- RLS on every domain table: policy keys on transaction-local app.tenant_id.
-- FORCE applies it to the table owner too; superuser (backups) still bypasses.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'person','person_name','family_union','child_link','place','event',
    'source','media','media_tag','story','contact_method','revision'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)
         WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

-- revision is append-only for everyone, including the owner.
CREATE OR REPLACE FUNCTION forbid_revision_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'revision table is append-only';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER revision_no_update BEFORE UPDATE OR DELETE ON revision
  FOR EACH ROW EXECUTE FUNCTION forbid_revision_mutation();

-- app_rw gets no UPDATE on revision either (INSERT/SELECT only).
REVOKE UPDATE ON revision FROM app_rw;
```

- [ ] **Step 2: Write `src/lib/db/tenant.ts`**

```ts
import { sql } from 'drizzle-orm'
import { db } from './client'

type Db = typeof db
export type TenantTx = Parameters<Parameters<Db['transaction']>[0]>[0]

export async function withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  if (!tenantId) throw new Error('withTenant requires a tenant id')
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`)
    return fn(tx)
  })
}
```

- [ ] **Step 3: Write failing isolation tests**

`tests/rls-isolation.test.ts` — two tenants with deliberately colliding names:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { person, personName, tenant } from '@/lib/db/schema'
import { adminQuery, resetDomainTables } from './helpers/db'
import { db } from '@/lib/db/client'

async function makeTenant(slug: string): Promise<string> {
  const res = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ($1, $2) RETURNING id`, [`The ${slug} Family`, slug])
  return res.rows[0].id
}

async function addPerson(tenantId: string, given: string, surname: string): Promise<string> {
  return withTenant(tenantId, async (tx) => {
    const [p] = await tx.insert(person).values({ tenantId }).returning()
    await tx.insert(personName).values({
      tenantId, personId: p.id, type: 'BIRTH', given, surname, isPreferred: true,
    })
    return p.id
  })
}

describe('cross-tenant isolation', () => {
  let tenantA: string, tenantB: string

  beforeEach(async () => {
    await resetDomainTables()
    tenantA = await makeTenant('sullivan-a')
    tenantB = await makeTenant('sullivan-b')
    // deliberately colliding names across tenants
    await addPerson(tenantA, 'James', 'Sullivan')
    await addPerson(tenantB, 'James', 'Sullivan')
  })

  it('withTenant(A) sees only tenant A rows', async () => {
    const rows = await withTenant(tenantA, (tx) => tx.select().from(person))
    expect(rows).toHaveLength(1)
    expect(rows.every((r) => r.tenantId === tenantA)).toBe(true)
  })

  it('RLS blocks reads with no tenant setting (belt and braces)', async () => {
    const res = await db.execute(sql`SELECT count(*)::int AS n FROM person`)
    expect((res.rows[0] as { n: number }).n).toBe(0)
  })

  it('RLS blocks writing a row for another tenant inside a scope', async () => {
    await expect(
      withTenant(tenantA, (tx) => tx.insert(person).values({ tenantId: tenantB })),
    ).rejects.toThrow(/row-level security|policy/i)
  })

  it('app role cannot DELETE even inside a valid scope', async () => {
    await expect(
      withTenant(tenantA, (tx) => tx.execute(sql`DELETE FROM person`)),
    ).rejects.toThrow(/permission denied/i)
  })
})
```

- [ ] **Step 4: Run fail → migrate → run pass**

```bash
npm test -- tests/rls-isolation.test.ts   # FAIL (policies absent)
NODE_ENV=test npm run db:migrate
npm test                                   # full suite PASS
```

- [ ] **Step 5: Commit** — `git commit -am "feat: row-level security, append-only revision guard, withTenant scope"` and push; CI green.

---

### Task 5: Repositories with revision capture

**Files:**
- Create: `src/lib/db/revisions.ts`, `src/lib/db/repos/person.ts`, `src/lib/db/repos/names.ts`, `src/lib/db/repos/unions.ts`, `src/lib/db/repos/events.ts`, `src/lib/db/repos/places.ts`, `src/lib/db/repos/sources.ts`, `src/lib/db/repos/contacts.ts`, `src/lib/db/repos/index.ts`
- Test: `tests/repos-revisions.test.ts`

**Interfaces:**
- Consumes: `withTenant`, `TenantTx` (Task 4); crypto (Task 2); schema tables (Task 3).
- Produces (all functions take `tx: TenantTx` first; `actor?: string` is a user id or undefined for system):
  - `recordRevisions(tx, opts: { tenantId, tableName, recordId, before, after, changedBy?, reason?, redact?: boolean }): Promise<void>` — one revision row per changed field; when `redact` is true, `old_value`/`new_value` are null and `redacted` true.
  - `personRepo.create(tx, { tenantId, sexAtBirth?, notes?, privacyOverride?, createdBy? }) → Person`
  - `personRepo.update(tx, id, patch, actor?) → Person` (captures revisions)
  - `personRepo.softDelete(tx, id, actor?) → void` (sets deleted_at/by, captures revision)
  - `personRepo.list(tx) → Person[]` (excludes soft-deleted)
  - `nameRepo.add(tx, { tenantId, personId, type, given?, middle?, surname?, suffix?, isPreferred?, sourceId?, createdBy? }) → PersonName`
  - `unionRepo.create(tx, { tenantId, partnerAId?, partnerBId?, type?, createdBy? }) → FamilyUnion`
  - `unionRepo.addChild(tx, { tenantId, unionId, personId, relationshipToParentA?, relationshipToParentB?, createdBy? }) → ChildLink`
  - `eventRepo.create(tx, { tenantId, subjectType, subjectId, type, dateQualifier?, datePrecision?, dateStart?, dateEnd?, dateText?, placeId?, description?, isPreferred?, sourceId?, createdBy? }) → Event`
  - `eventRepo.update(tx, id, patch, actor?) → Event` (captures revisions)
  - `placeRepo.create(tx, { tenantId, rawText, normalizedName?, country?, createdBy? }) → Place`
  - `sourceRepo.create(tx, { tenantId, type, title, citation?, url?, confidence?, createdBy? }) → Source`
  - `contactRepo.add(tx, { tenantId, personId, type, rawValue, visibility?, addedBy? }) → ContactMethod` — normalizes phone types to E.164, encrypts, hashes; never stores plaintext
  - `contactRepo.update(tx, id, rawValue, actor?) → ContactMethod` — revision row is REDACTED
  - `contactRepo.reveal(tx, id) → string` — decrypts one value (phase-1 audit logging will wrap this; phase 0 keeps decryption here so nothing else touches crypto)
  - `contactRepo.listForPerson(tx, personId) → ContactMethod[]` — excludes `suppressed_at IS NOT NULL`
  - Types: `Person`, `PersonName`, `FamilyUnion`, `ChildLink`, `Event`, `Place`, `Source`, `ContactMethod` = drizzle `$inferSelect` of each table, re-exported from `repos/index.ts`.

- [ ] **Step 1: Write failing tests**

`tests/repos-revisions.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { personRepo, eventRepo, contactRepo } from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(`INSERT INTO tenant (name, slug) VALUES ('T', 't') RETURNING id`)
  tenantId = res.rows[0].id
})

describe('revision capture', () => {
  it('update writes one revision row per changed field with old and new values', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId, notes: 'original' })
      await personRepo.update(tx, p.id, { notes: 'corrected', sexAtBirth: 'F' })
      const revs = await adminQuery(
        `SELECT field, old_value, new_value FROM revision WHERE record_id = $1 ORDER BY field`, [p.id])
      expect(revs.rows.map((r) => r.field)).toEqual(['notes', 'sex_at_birth'])
      expect(revs.rows[0].old_value).toBe('original')
      expect(revs.rows[0].new_value).toBe('corrected')
    })
  })

  it('soft delete sets deleted_at, hides from list, writes a revision', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId })
      await personRepo.softDelete(tx, p.id)
      expect(await personRepo.list(tx)).toHaveLength(0)
      const revs = await adminQuery(
        `SELECT 1 FROM revision WHERE record_id = $1 AND field = 'deleted_at'`, [p.id])
      expect(revs.rowCount).toBe(1)
    })
  })

  it('no-op update writes no revision rows', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId, notes: 'same' })
      await personRepo.update(tx, p.id, { notes: 'same' })
      const revs = await adminQuery(`SELECT 1 FROM revision WHERE record_id = $1`, [p.id])
      expect(revs.rowCount).toBe(0)
    })
  })
})

describe('contact repo', () => {
  it('stores no plaintext, round-trips through reveal, dedupes by hash', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId })
      const c = await contactRepo.add(tx, {
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '(555) 123-4567',
      })
      expect(await contactRepo.reveal(tx, c.id)).toBe('+15551234567')
      const raw = await adminQuery(`SELECT value_encrypted, value_hash FROM contact_method WHERE id = $1`, [c.id])
      expect(Buffer.from(raw.rows[0].value_encrypted).toString('latin1')).not.toContain('5551234567')
      const dup = await contactRepo.add(tx, {
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '555-123-4567',
      })
      expect(dup.valueHash).toBe(c.valueHash)
    })
  })

  it('contact update revision is redacted: change recorded, values absent', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId })
      const c = await contactRepo.add(tx, {
        tenantId, personId: p.id, type: 'PHONE_MOBILE', rawValue: '555-123-4567',
      })
      await contactRepo.update(tx, c.id, '555-999-8888')
      const revs = await adminQuery(
        `SELECT old_value, new_value, redacted FROM revision WHERE record_id = $1`, [c.id])
      expect(revs.rowCount).toBeGreaterThan(0)
      for (const r of revs.rows) {
        expect(r.redacted).toBe(true)
        expect(r.old_value).toBeNull()
        expect(r.new_value).toBeNull()
      }
    })
  })

  it('suppressed contacts are absent from list', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId })
      const c = await contactRepo.add(tx, {
        tenantId, personId: p.id, type: 'EMAIL', rawValue: 'aunt@example.com',
      })
      await adminQuery(`UPDATE contact_method SET suppressed_at = now() WHERE id = $1`, [c.id])
      expect(await contactRepo.listForPerson(tx, p.id)).toHaveLength(0)
    })
  })

  it('revision table rejects UPDATE even from admin', async () => {
    await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { tenantId, notes: 'a' })
      await personRepo.update(tx, p.id, { notes: 'b' })
    })
    await expect(
      adminQuery(`UPDATE revision SET reason = 'tamper'`),
    ).rejects.toThrow(/append-only/)
  })
})
```

- [ ] **Step 2: Run to verify failure** — module-not-found failures expected.

- [ ] **Step 3: Implement**

`src/lib/db/revisions.ts`:

```ts
import { revision } from './schema'
import type { TenantTx } from './tenant'

type Rec = Record<string, unknown>

// camelCase (drizzle) → snake_case (revision.field stores DB column names)
const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

const SKIP_FIELDS = new Set(['updatedAt', 'createdAt'])

export async function recordRevisions(tx: TenantTx, opts: {
  tenantId: string; tableName: string; recordId: string;
  before: Rec; after: Rec; changedBy?: string; reason?: string; redact?: boolean;
}): Promise<void> {
  const rows = []
  for (const key of Object.keys(opts.after)) {
    if (SKIP_FIELDS.has(key)) continue
    const oldV = opts.before[key]
    const newV = opts.after[key]
    if (JSON.stringify(oldV ?? null) === JSON.stringify(newV ?? null)) continue
    rows.push({
      tenantId: opts.tenantId,
      tableName: opts.tableName,
      recordId: opts.recordId,
      field: toSnake(key),
      oldValue: opts.redact ? null : (oldV ?? null),
      newValue: opts.redact ? null : (newV ?? null),
      redacted: opts.redact ?? false,
      changedBy: opts.changedBy,
      reason: opts.reason,
    })
  }
  if (rows.length > 0) await tx.insert(revision).values(rows)
}
```

`src/lib/db/repos/person.ts` (the pattern; other repos follow it):

```ts
import { and, eq, isNull } from 'drizzle-orm'
import { person } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'

export type Person = typeof person.$inferSelect
export type PersonCreate = Pick<typeof person.$inferInsert,
  'tenantId' | 'sexAtBirth' | 'notes' | 'privacyOverride' | 'createdBy'>
export type PersonPatch = Partial<Pick<Person, 'sexAtBirth' | 'notes' | 'privacyOverride' | 'mergedIntoId'>>

export const personRepo = {
  async create(tx: TenantTx, input: PersonCreate): Promise<Person> {
    const [row] = await tx.insert(person).values(input).returning()
    return row
  },

  async get(tx: TenantTx, id: string): Promise<Person | undefined> {
    const [row] = await tx.select().from(person).where(eq(person.id, id))
    return row
  },

  async update(tx: TenantTx, id: string, patch: PersonPatch, actor?: string): Promise<Person> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const [after] = await tx.update(person)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(person.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: before as Record<string, unknown>,
      after: patch as Record<string, unknown>, changedBy: actor,
    })
    return after
  },

  async softDelete(tx: TenantTx, id: string, actor?: string): Promise<void> {
    const before = await this.get(tx, id)
    if (!before) throw new Error(`person ${id} not found in tenant scope`)
    const deletedAt = new Date()
    await tx.update(person).set({ deletedAt, deletedBy: actor }).where(eq(person.id, id))
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'person', recordId: id,
      before: { deletedAt: null }, after: { deletedAt: deletedAt.toISOString() }, changedBy: actor,
    })
  },

  async list(tx: TenantTx): Promise<Person[]> {
    return tx.select().from(person).where(isNull(person.deletedAt))
  },
}
```

Note on `recordRevisions` diffing: pass `before` as the full row and `after` as **only the patch** — the loop iterates `after`'s keys, so untouched fields produce no rows. In `update`, compare against `before[key]`; drizzle returns `Date` objects for timestamps — the `JSON.stringify` comparison handles those uniformly.

`src/lib/db/repos/contacts.ts`:

```ts
import { and, eq, isNull } from 'drizzle-orm'
import { contactMethod } from '../schema'
import type { TenantTx } from '../tenant'
import { recordRevisions } from '../revisions'
import {
  encryptContactValue, decryptContactValue, hashContactValue, normalizePhoneE164,
} from '@/lib/crypto/contact-crypto'

export type ContactMethod = typeof contactMethod.$inferSelect

function normalize(type: ContactMethod['type'], rawValue: string): string {
  if (type === 'PHONE_MOBILE' || type === 'PHONE_HOME') return normalizePhoneE164(rawValue)
  if (type === 'EMAIL') return rawValue.trim().toLowerCase()
  return rawValue.trim()
}

export const contactRepo = {
  async add(tx: TenantTx, input: {
    tenantId: string; personId: string; type: ContactMethod['type'];
    rawValue: string; visibility?: ContactMethod['visibility']; addedBy?: string;
  }): Promise<ContactMethod> {
    const value = normalize(input.type, input.rawValue)
    const [row] = await tx.insert(contactMethod).values({
      tenantId: input.tenantId, personId: input.personId, type: input.type,
      valueEncrypted: encryptContactValue(value),
      valueHash: hashContactValue(value),
      visibility: input.visibility ?? 'MEMBERS',
      addedBy: input.addedBy, createdBy: input.addedBy,
    }).returning()
    return row
  },

  async update(tx: TenantTx, id: string, rawValue: string, actor?: string): Promise<ContactMethod> {
    const [before] = await tx.select().from(contactMethod).where(eq(contactMethod.id, id))
    if (!before) throw new Error(`contact ${id} not found in tenant scope`)
    const value = normalize(before.type, rawValue)
    const [after] = await tx.update(contactMethod).set({
      valueEncrypted: encryptContactValue(value),
      valueHash: hashContactValue(value),
      updatedAt: new Date(),
    }).where(eq(contactMethod.id, id)).returning()
    await recordRevisions(tx, {
      tenantId: before.tenantId, tableName: 'contact_method', recordId: id,
      before: { valueHash: before.valueHash }, after: { valueHash: after.valueHash },
      changedBy: actor, redact: true,
    })
    return after
  },

  async reveal(tx: TenantTx, id: string): Promise<string> {
    const [row] = await tx.select().from(contactMethod)
      .where(and(eq(contactMethod.id, id), isNull(contactMethod.suppressedAt)))
    if (!row) throw new Error(`contact ${id} not found in tenant scope`)
    return decryptContactValue(Buffer.from(row.valueEncrypted))
  },

  async listForPerson(tx: TenantTx, personId: string): Promise<ContactMethod[]> {
    return tx.select().from(contactMethod).where(and(
      eq(contactMethod.personId, personId), isNull(contactMethod.suppressedAt),
    ))
  },
}
```

Remaining repos (`names.ts`, `unions.ts`, `events.ts`, `places.ts`, `sources.ts`) follow the `personRepo` pattern exactly: `create` = insert+returning; `eventRepo.update` mirrors `personRepo.update` (full before row, patch-only after, `recordRevisions` with tableName `'event'`); `unionRepo.addChild` inserts into `child_link`. `repos/index.ts` re-exports everything:

```ts
export { personRepo, type Person, type PersonCreate, type PersonPatch } from './person'
export { nameRepo, type PersonName } from './names'
export { unionRepo, type FamilyUnion, type ChildLink } from './unions'
export { eventRepo, type Event, type EventCreate } from './events'
export { placeRepo, type Place } from './places'
export { sourceRepo, type Source } from './sources'
export { contactRepo, type ContactMethod } from './contacts'
```

- [ ] **Step 4: Run** — `npm test -- tests/repos-revisions.test.ts` → PASS, then full suite.

- [ ] **Step 5: Commit** — `git commit -am "feat: tenant-scoped repositories with revision capture and encrypted contacts"`; push, CI green.

---

### Task 6: Seed fixture — the Sullivan family

**Files:**
- Create: `src/lib/fixtures/sullivan.ts`, `scripts/seed.ts`
- Test: extend nothing yet — the fixture is exercised by Tasks 7–12; add only `tests/fixture.test.ts` sanity checks.

**Interfaces:**
- Consumes: all repos (Task 5), `withTenant`.
- Produces: `seedSullivanFixture(): Promise<SullivanRefs>` where `SullivanRefs = { tenantId: string; people: Record<PersonKey, string>; unions: Record<UnionKey, string> }` with `PersonKey = 'patrick'|'nora'|'james'|'maryOBrien'|'robert'|'kate'|'ellen'|'daniel'|'bridget'|'george'|'francis'|'alice'|'thomas'|'margaret'|'joseph'|'liam'|'emma'|'mia'` and `UnionKey = 'patrickNora'|'bridgetUnknown'|'jamesMary'|'robertKate'|'ellenDaniel'|'ellenGeorge'|'thomasMargaret'|'josephLine'|'liamEmma'`.

The cast, covering every brief-mandated edge case:

| Requirement | Fixture realization |
|---|---|
| "abt. 1850" date | Patrick Sullivan, b. ABOUT/YEAR 1850, `date_text` `"abt. 1850"` |
| BETWEEN date | Patrick⚭Nora marriage, BETWEEN/YEAR 1870–1874, text `"between 1870 and 1874"` |
| BEFORE date | Nora's death, BEFORE/YEAR 1900, text `"before 1900"` |
| AFTER date | Daniel's death, AFTER/DAY 1901-03-31, text `"after the 1901 census"` |
| UNKNOWN date | Bridget's birth, UNKNOWN, text `"born at sea, year unknown"` |
| Unknown father | Bridget's union `bridgetUnknown` has `partner_b_id NULL`; son Daniel |
| Remarriage, children from both unions | Ellen ⚭ Daniel (son Francis), Daniel dies, Ellen ⚭ George (daughter Alice) |
| One-sided adoption | Francis in `ellenGeorge` union: rel-to-A (Ellen) BIOLOGICAL, rel-to-B (George) ADOPTED |
| Cousin marriage | Thomas (son of James) ⚭ Margaret (daughter of Robert) — first cousins, shared grandparents Patrick & Nora; child Joseph |
| Three name variants | Joseph: BIRTH "Seosamh Ó Súilleabháin", ANGLICIZED "Joseph Sullivan" (preferred), NICKNAME "Joe" |
| Conflicting assertion | Thomas's birth: preferred EXACT/DAY 1923-05-11 + non-preferred EXACT/YEAR 1924 with ORAL source "As told by Aunt Mary", confidence MEDIUM |
| Living minor | Mia Sullivan, b. 2015-06-01, no death, child of Liam ⚭ Emma |
| Living adults + contacts | Liam (b. 1990), Emma (b. 1991) — Emma has PHONE_MOBILE `+15551234567` and EMAIL `emma@example.com` |
| Place with raw text | Patrick's birth at place raw_text `"Ballydehob, Co. Cork, Ireland"` |

- [ ] **Step 1: Write `src/lib/fixtures/sullivan.ts`**

```ts
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import {
  personRepo, nameRepo, unionRepo, eventRepo, placeRepo, sourceRepo, contactRepo,
} from '@/lib/db/repos'
import type { TenantTx } from '@/lib/db/tenant'

export type SullivanRefs = {
  tenantId: string
  people: Record<string, string>
  unions: Record<string, string>
}

// Tenant creation is an infrastructure write (no RLS): direct insert.
async function createTenant(): Promise<string> {
  const [t] = await db.insert(tenant).values({
    name: 'Sullivan Family', slug: `sullivan-${crypto.randomUUID().slice(0, 8)}`,
  }).returning()
  return t.id
}

async function addPerson(tx: TenantTx, tenantId: string, opts: {
  given: string; surname: string; sex: 'M' | 'F' | 'U'
}): Promise<string> {
  const p = await personRepo.create(tx, { tenantId, sexAtBirth: opts.sex })
  await nameRepo.add(tx, {
    tenantId, personId: p.id, type: 'BIRTH',
    given: opts.given, surname: opts.surname, isPreferred: true,
  })
  return p.id
}

export async function seedSullivanFixture(): Promise<SullivanRefs> {
  const tenantId = await createTenant()
  return withTenant(tenantId, async (tx) => {
    const people: Record<string, string> = {}
    const unions: Record<string, string> = {}

    // --- Generation 0 ---
    people.patrick = await addPerson(tx, tenantId, { given: 'Patrick', surname: 'Sullivan', sex: 'M' })
    people.nora = await addPerson(tx, tenantId, { given: 'Honora', surname: 'Kelly', sex: 'F' })

    const ballydehob = await placeRepo.create(tx, { tenantId, rawText: 'Ballydehob, Co. Cork, Ireland' })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.patrick, type: 'BIRTH',
      dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01',
      dateText: 'abt. 1850', placeId: ballydehob.id, isPreferred: true,
    })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.patrick, type: 'DEATH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1917-03-04', isPreferred: true,
    })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.nora, type: 'DEATH',
      dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01',
      dateText: 'before 1900', isPreferred: true,
    })

    unions.patrickNora = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.patrick, partnerBId: people.nora, type: 'MARRIAGE',
    })).id
    await eventRepo.create(tx, {
      tenantId, subjectType: 'UNION', subjectId: unions.patrickNora, type: 'MARRIAGE',
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR',
      dateStart: '1870-01-01', dateEnd: '1874-12-31',
      dateText: 'between 1870 and 1874', isPreferred: true,
    })

    // --- Generation 1: James, Robert, Ellen (children of Patrick & Nora) ---
    for (const [key, given, sex] of [['james', 'James', 'M'], ['robert', 'Robert', 'M'], ['ellen', 'Ellen', 'F']] as const) {
      people[key] = await addPerson(tx, tenantId, { given, surname: 'Sullivan', sex })
      await unionRepo.addChild(tx, {
        tenantId, unionId: unions.patrickNora, personId: people[key],
        relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
      })
    }

    // --- Unknown father: Bridget → Daniel ---
    people.bridget = await addPerson(tx, tenantId, { given: 'Bridget', surname: 'Walsh', sex: 'F' })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.bridget, type: 'BIRTH',
      dateQualifier: 'UNKNOWN', dateText: 'born at sea, year unknown', isPreferred: true,
    })
    people.daniel = await addPerson(tx, tenantId, { given: 'Daniel', surname: 'Walsh', sex: 'M' })
    unions.bridgetUnknown = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.bridget, partnerBId: null, type: 'UNKNOWN',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.bridgetUnknown, personId: people.daniel,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
    })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.daniel, type: 'DEATH',
      dateQualifier: 'AFTER', datePrecision: 'DAY', dateStart: '1901-03-31',
      dateText: 'after the 1901 census', isPreferred: true,
    })

    // --- Ellen's two marriages (remarriage with children from both) ---
    people.francis = await addPerson(tx, tenantId, { given: 'Francis', surname: 'Walsh', sex: 'M' })
    unions.ellenDaniel = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.ellen, partnerBId: people.daniel, type: 'MARRIAGE', 
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.ellenDaniel, personId: people.francis,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })

    people.george = await addPerson(tx, tenantId, { given: 'George', surname: 'Baker', sex: 'M' })
    people.alice = await addPerson(tx, tenantId, { given: 'Alice', surname: 'Baker', sex: 'F' })
    unions.ellenGeorge = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.ellen, partnerBId: people.george, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.ellenGeorge, personId: people.alice,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    // One-sided adoption: George adopts Francis; Ellen remains biological parent.
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.ellenGeorge, personId: people.francis,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'ADOPTED',
    })

    // --- Cousin marriage setup ---
    people.maryOBrien = await addPerson(tx, tenantId, { given: 'Mary', surname: "O'Brien", sex: 'F' })
    people.kate = await addPerson(tx, tenantId, { given: 'Kate', surname: 'Byrne', sex: 'F' })
    people.thomas = await addPerson(tx, tenantId, { given: 'Thomas', surname: 'Sullivan', sex: 'M' })
    people.margaret = await addPerson(tx, tenantId, { given: 'Margaret', surname: 'Sullivan', sex: 'F' })

    unions.jamesMary = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.james, partnerBId: people.maryOBrien, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.jamesMary, personId: people.thomas,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    unions.robertKate = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.robert, partnerBId: people.kate, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.robertKate, personId: people.margaret,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })

    // Conflicting birth assertions for Thomas
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.thomas, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1923-05-11', isPreferred: true,
    })
    const auntMary = await sourceRepo.create(tx, {
      tenantId, type: 'ORAL', title: 'As told by Aunt Mary', confidence: 'MEDIUM',
    })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.thomas, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1924-01-01',
      isPreferred: false, sourceId: auntMary.id,
    })
    // Thomas and Margaret both died (so Joseph's parents' generation is closed)
    for (const key of ['margaret'] as const) {
      await eventRepo.create(tx, {
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'BIRTH',
        dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1925-01-01', isPreferred: true,
      })
    }
    for (const key of ['thomas', 'margaret'] as const) {
      await eventRepo.create(tx, {
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'DEATH',
        dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '2001-01-01', isPreferred: true,
      })
    }

    // First cousins marry: Thomas ⚭ Margaret → Joseph
    unions.thomasMargaret = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.thomas, partnerBId: people.margaret, type: 'MARRIAGE',
    })).id
    people.joseph = await addPerson(tx, tenantId, { given: 'Seosamh', surname: 'Ó Súilleabháin', sex: 'M' })
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.thomasMargaret, personId: people.joseph,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    // Joseph's three name variants (BIRTH added by addPerson; demote it, prefer ANGLICIZED)
    await nameRepo.add(tx, {
      tenantId, personId: people.joseph, type: 'ANGLICIZED',
      given: 'Joseph', surname: 'Sullivan', isPreferred: true,
    })
    await nameRepo.add(tx, {
      tenantId, personId: people.joseph, type: 'NICKNAME', given: 'Joe', isPreferred: false,
    })
    await eventRepo.create(tx, {
      tenantId, subjectType: 'PERSON', subjectId: people.joseph, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1948-01-01', isPreferred: true,
    })

    // --- Living generation ---
    people.liam = await addPerson(tx, tenantId, { given: 'Liam', surname: 'Sullivan', sex: 'M' })
    people.emma = await addPerson(tx, tenantId, { given: 'Emma', surname: 'Chen', sex: 'F' })
    people.mia = await addPerson(tx, tenantId, { given: 'Mia', surname: 'Sullivan', sex: 'F' })
    unions.josephLine = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.joseph, partnerBId: null, type: 'UNKNOWN',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.josephLine, personId: people.liam,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
    })
    unions.liamEmma = (await unionRepo.create(tx, {
      tenantId, partnerAId: people.liam, partnerBId: people.emma, type: 'PARTNERSHIP',
    })).id
    await unionRepo.addChild(tx, {
      tenantId, unionId: unions.liamEmma, personId: people.mia,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    for (const [key, dateStart] of [['liam', '1990-01-01'], ['emma', '1991-01-01'], ['mia', '2015-06-01']] as const) {
      await eventRepo.create(tx, {
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'BIRTH',
        dateQualifier: 'EXACT', datePrecision: key === 'mia' ? 'DAY' : 'YEAR',
        dateStart, isPreferred: true,
      })
    }
    await contactRepo.add(tx, {
      tenantId, personId: people.emma, type: 'PHONE_MOBILE', rawValue: '+1 555 123 4567',
    })
    await contactRepo.add(tx, {
      tenantId, personId: people.emma, type: 'EMAIL', rawValue: 'emma@example.com',
    })

    return { tenantId, people, unions }
  })
}
```

Fix within Step 1 as written: `addPerson` marks the BIRTH name preferred, and Joseph then gets a second preferred name. Add to `nameRepo` an `add` behavior: when inserting with `isPreferred: true`, clear `is_preferred` on the person's other names first (single UPDATE). This is the assertion-preference pattern phase 1 will reuse.

`scripts/seed.ts`:

```ts
import 'dotenv/config'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { pool } from '@/lib/db/client'

seedSullivanFixture()
  .then((refs) => { console.log(`seeded tenant ${refs.tenantId}: ${Object.keys(refs.people).length} people`) })
  .finally(() => pool.end())
```

(`tsx` needs the `@` alias for scripts: add `"tsconfig-paths"` style resolution or use relative imports in scripts — simplest is relative imports in `scripts/*.ts`: `../src/lib/...`. Use relative imports in all scripts.)

- [ ] **Step 2: Sanity test**

`tests/fixture.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { personRepo } from '@/lib/db/repos'
import { resetDomainTables, adminQuery } from './helpers/db'

describe('sullivan fixture', () => {
  beforeEach(resetDomainTables)

  it('seeds 18 people with all edge cases present', async () => {
    const refs = await seedSullivanFixture()
    expect(Object.keys(refs.people)).toHaveLength(18)
    const n = await withTenant(refs.tenantId, async (tx) => (await personRepo.list(tx)).length)
    expect(n).toBe(18)
    // exactly one union with a null partner_b (unknown father) plus joseph's line
    const nulls = await adminQuery(
      `SELECT count(*)::int AS n FROM family_union WHERE tenant_id = $1 AND partner_b_id IS NULL`, [refs.tenantId])
    expect(nulls.rows[0].n).toBe(2)
    // joseph has three names
    const names = await adminQuery(
      `SELECT count(*)::int AS n FROM person_name WHERE person_id = $1`, [refs.people.joseph])
    expect(names.rows[0].n).toBe(3)
    // exactly one preferred name per person
    const multi = await adminQuery(
      `SELECT person_id FROM person_name WHERE tenant_id = $1 AND is_preferred
       GROUP BY person_id HAVING count(*) > 1`, [refs.tenantId])
    expect(multi.rowCount).toBe(0)
  })
})
```

- [ ] **Step 3: Run fail → implement `nameRepo` preferred-clearing → run pass.** Full suite green.

- [ ] **Step 4: Commit** — `git commit -am "feat: Sullivan seed fixture covering all genealogical edge cases"`; push.

---

### Task 7: Living-status domain module

**Files:**
- Create: `src/lib/domain/living.ts`
- Test: `tests/living.test.ts`

**Interfaces:**
- Consumes: `Event`, `Person` types from repos.
- Produces:
  - `computeLivingStatus(input: { person: Pick<Person, 'privacyOverride'>; events: Pick<Event, 'type' | 'dateStart' | 'deletedAt' | 'subjectId'>[]; today: Date }): LivingStatus`
  - `type LivingStatus = { presumedLiving: boolean; isMinor: boolean; suppress: boolean; hideEntirely: boolean }`
  - Rules: death event (non-deleted) ⇒ not living. Else birth absent OR birth `date_start` within 100 years of `today` ⇒ presumed living. `isMinor` = presumed living AND birth within 18 years (birth absent ⇒ NOT minor). `suppress` = presumedLiving unless `privacyOverride === 'ALWAYS_SHOW'`; `privacyOverride === 'ALWAYS_HIDE'` ⇒ `suppress` and `hideEntirely` both true regardless of living.

- [ ] **Step 1: Failing tests**

`tests/living.test.ts` (pure unit — no DB):

```ts
import { describe, it, expect } from 'vitest'
import { computeLivingStatus } from '@/lib/domain/living'

const TODAY = new Date('2026-08-05')
const birth = (dateStart: string | null) =>
  ({ type: 'BIRTH' as const, dateStart, deletedAt: null, subjectId: 'x' })
const death = () => ({ type: 'DEATH' as const, dateStart: null, deletedAt: null, subjectId: 'x' })
const person = (privacyOverride: 'DEFAULT' | 'ALWAYS_HIDE' | 'ALWAYS_SHOW' = 'DEFAULT') => ({ privacyOverride })

describe('computeLivingStatus', () => {
  it('death event means not living, not suppressed', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('1850-01-01'), death()], today: TODAY })
    expect(s).toEqual({ presumedLiving: false, isMinor: false, suppress: false, hideEntirely: false })
  })

  it('no death + recent birth = living, suppressed', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('1990-01-01')], today: TODAY })
    expect(s.presumedLiving).toBe(true)
    expect(s.suppress).toBe(true)
  })

  it('no death + no birth = presumed living (conservative)', () => {
    expect(computeLivingStatus({ person: person(), events: [], today: TODAY }).presumedLiving).toBe(true)
  })

  it('no death + birth 100+ years ago = presumed dead', () => {
    expect(computeLivingStatus({ person: person(), events: [birth('1920-01-01')], today: TODAY }).presumedLiving).toBe(false)
  })

  it('minor: born within 18 years', () => {
    const s = computeLivingStatus({ person: person(), events: [birth('2015-06-01')], today: TODAY })
    expect(s.isMinor).toBe(true)
  })

  it('soft-deleted death event does not count', () => {
    const deleted = { ...death(), deletedAt: new Date() }
    expect(computeLivingStatus({ person: person(), events: [birth('1990-01-01'), deleted], today: TODAY }).presumedLiving).toBe(true)
  })

  it('ALWAYS_SHOW disables suppression for a living person', () => {
    const s = computeLivingStatus({ person: person('ALWAYS_SHOW'), events: [birth('1990-01-01')], today: TODAY })
    expect(s.suppress).toBe(false)
  })

  it('ALWAYS_HIDE hides entirely even when long dead', () => {
    const s = computeLivingStatus({ person: person('ALWAYS_HIDE'), events: [birth('1850-01-01'), death()], today: TODAY })
    expect(s.suppress).toBe(true)
    expect(s.hideEntirely).toBe(true)
  })
})
```

- [ ] **Step 2: Run fail. Step 3: Implement**

`src/lib/domain/living.ts`:

```ts
type EventLike = { type: string; dateStart: string | null; deletedAt: Date | null; subjectId: string }
type PersonLike = { privacyOverride: 'DEFAULT' | 'ALWAYS_HIDE' | 'ALWAYS_SHOW' }

export type LivingStatus = {
  presumedLiving: boolean
  isMinor: boolean
  suppress: boolean
  hideEntirely: boolean
}

function yearsAgo(dateStart: string, today: Date): number {
  return (today.getTime() - new Date(dateStart).getTime()) / (365.25 * 24 * 3600 * 1000)
}

export function computeLivingStatus(input: {
  person: PersonLike; events: EventLike[]; today: Date
}): LivingStatus {
  const active = input.events.filter((e) => e.deletedAt === null)
  const hasDeath = active.some((e) => e.type === 'DEATH' || e.type === 'BURIAL')
  const birthDate = active.find((e) => e.type === 'BIRTH' && e.dateStart !== null)?.dateStart ?? null

  const presumedLiving = !hasDeath && (birthDate === null || yearsAgo(birthDate, input.today) < 100)
  const isMinor = presumedLiving && birthDate !== null && yearsAgo(birthDate, input.today) < 18

  const hideEntirely = input.person.privacyOverride === 'ALWAYS_HIDE'
  const suppress = hideEntirely ||
    (presumedLiving && input.person.privacyOverride !== 'ALWAYS_SHOW')

  return { presumedLiving, isMinor, suppress, hideEntirely }
}
```

- [ ] **Step 4: Run pass, full suite. Step 5: Commit** — `git commit -am "feat: living-status computation with privacy override"`.

---

### Task 8: Recursive traversal (DAG-safe)

**Files:**
- Create: `src/lib/db/queries/traversal.ts`
- Test: `tests/traversal.test.ts`

**Interfaces:**
- Consumes: `TenantTx`, fixture (Task 6).
- Produces:
  - `ancestorsOf(tx: TenantTx, personId: string, maxDepth?: number): Promise<TraversalRow[]>` (default maxDepth 12)
  - `descendantsOf(tx: TenantTx, personId: string, maxDepth?: number): Promise<TraversalRow[]>`
  - `type TraversalRow = { id: string; depth: number }` — deduplicated (a pedigree-collapse ancestor appears once, at its minimum depth), excludes the start person, excludes soft-deleted people.

- [ ] **Step 1: Failing tests**

`tests/traversal.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { withTenant } from '@/lib/db/tenant'
import { ancestorsOf, descendantsOf } from '@/lib/db/queries/traversal'
import { resetDomainTables } from './helpers/db'

let refs: SullivanRefs
beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
})

describe('recursive traversal on a DAG', () => {
  it('terminates on the cousin-marriage fixture and dedupes shared ancestors', async () => {
    const started = Date.now()
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.joseph))
    expect(Date.now() - started).toBeLessThan(2000)
    const ids = rows.map((r) => r.id)
    // Patrick & Nora reachable via BOTH parents (thomas→james, margaret→robert) — appear once
    expect(ids.filter((id) => id === refs.people.patrick)).toHaveLength(1)
    expect(ids.filter((id) => id === refs.people.nora)).toHaveLength(1)
    // both parents and all four grandparents present
    for (const key of ['thomas', 'margaret', 'james', 'maryOBrien', 'robert', 'kate']) {
      expect(ids).toContain(refs.people[key])
    }
    expect(ids).not.toContain(refs.people.joseph)
  })

  it('ancestor depths are minimum path lengths', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.joseph))
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.depth]))
    expect(byId[refs.people.thomas]).toBe(1)
    expect(byId[refs.people.patrick]).toBe(3)
  })

  it('descendants of Patrick include both cousin branches and the living minor', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => descendantsOf(tx, refs.people.patrick))
    const ids = rows.map((r) => r.id)
    for (const key of ['james', 'robert', 'ellen', 'thomas', 'margaret', 'joseph', 'liam', 'mia']) {
      expect(ids).toContain(refs.people[key])
    }
    expect(ids.filter((id) => id === refs.people.joseph)).toHaveLength(1)
  })

  it('adopted children are included in descendants (Francis under Ellen⚭George)', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => descendantsOf(tx, refs.people.george))
    expect(rows.map((r) => r.id)).toContain(refs.people.francis)
  })

  it('respects depth cap', async () => {
    const rows = await withTenant(refs.tenantId, (tx) => ancestorsOf(tx, refs.people.mia, 1))
    const ids = rows.map((r) => r.id)
    expect(ids).toContain(refs.people.liam)
    expect(ids).not.toContain(refs.people.joseph)
  })
})
```

- [ ] **Step 2: Run fail. Step 3: Implement**

`src/lib/db/queries/traversal.ts`:

```ts
import { sql } from 'drizzle-orm'
import type { TenantTx } from '../tenant'

export type TraversalRow = { id: string; depth: number }

// Both queries: depth cap + path-array visited guard (cycle-proof even on
// malformed data), DISTINCT ON minimum depth, soft-deleted excluded.
// RLS scopes every referenced table to the current tenant.

export async function ancestorsOf(tx: TenantTx, personId: string, maxDepth = 12): Promise<TraversalRow[]> {
  const res = await tx.execute(sql`
    WITH RECURSIVE anc AS (
      SELECT p.id, 0 AS depth, ARRAY[p.id] AS path
      FROM person p WHERE p.id = ${personId} AND p.deleted_at IS NULL
      UNION ALL
      SELECT parent.id, anc.depth + 1, anc.path || parent.id
      FROM anc
      JOIN child_link cl ON cl.person_id = anc.id
      JOIN family_union fu ON fu.id = cl.union_id AND fu.deleted_at IS NULL
      JOIN person parent
        ON (parent.id = fu.partner_a_id OR parent.id = fu.partner_b_id)
       AND parent.deleted_at IS NULL
      WHERE anc.depth < ${maxDepth}
        AND NOT parent.id = ANY(anc.path)
    )
    SELECT DISTINCT ON (id) id, depth FROM anc
    WHERE depth > 0
    ORDER BY id, depth ASC
  `)
  return res.rows as TraversalRow[]
}

export async function descendantsOf(tx: TenantTx, personId: string, maxDepth = 12): Promise<TraversalRow[]> {
  const res = await tx.execute(sql`
    WITH RECURSIVE des AS (
      SELECT p.id, 0 AS depth, ARRAY[p.id] AS path
      FROM person p WHERE p.id = ${personId} AND p.deleted_at IS NULL
      UNION ALL
      SELECT child.id, des.depth + 1, des.path || child.id
      FROM des
      JOIN family_union fu
        ON (fu.partner_a_id = des.id OR fu.partner_b_id = des.id)
       AND fu.deleted_at IS NULL
      JOIN child_link cl ON cl.union_id = fu.id
      JOIN person child ON child.id = cl.person_id AND child.deleted_at IS NULL
      WHERE des.depth < ${maxDepth}
        AND NOT child.id = ANY(des.path)
    )
    SELECT DISTINCT ON (id) id, depth FROM des
    WHERE depth > 0
    ORDER BY id, depth ASC
  `)
  return res.rows as TraversalRow[]
}
```

- [ ] **Step 4: Run pass, full suite. Step 5: Commit** — `git commit -am "feat: DAG-safe recursive ancestor/descendant queries"`.

---

### Task 9: GEDCOM date rendering

**Files:**
- Create: `src/lib/gedcom/date.ts`
- Test: `tests/gedcom-date.test.ts`

**Interfaces:**
- Produces: `renderGedcomDate(f: DateFields): string | null` where `DateFields = { dateQualifier: 'EXACT'|'ABOUT'|'BEFORE'|'AFTER'|'BETWEEN'|'UNKNOWN'; datePrecision: 'DAY'|'MONTH'|'YEAR'; dateStart: string | null; dateEnd: string | null; dateText: string | null }`. Returns the value for a `2 DATE` line, or null when nothing renderable (no dates AND no text). UNKNOWN or missing structured dates with `dateText` present → GEDCOM interpreted-phrase form `(text)`.

- [ ] **Step 1: Failing tests**

`tests/gedcom-date.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { renderGedcomDate } from '@/lib/gedcom/date'

const f = (over: object) => ({
  dateQualifier: 'EXACT' as const, datePrecision: 'DAY' as const,
  dateStart: null, dateEnd: null, dateText: null, ...over,
})

describe('renderGedcomDate', () => {
  it('EXACT day', () => {
    expect(renderGedcomDate(f({ dateStart: '1917-03-04' }))).toBe('4 MAR 1917')
  })
  it('EXACT year precision', () => {
    expect(renderGedcomDate(f({ datePrecision: 'YEAR', dateStart: '1924-01-01' }))).toBe('1924')
  })
  it('EXACT month precision', () => {
    expect(renderGedcomDate(f({ datePrecision: 'MONTH', dateStart: '1924-06-01' }))).toBe('JUN 1924')
  })
  it('ABOUT year', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01' }))).toBe('ABT 1850')
  })
  it('BEFORE year', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01' }))).toBe('BEF 1900')
  })
  it('AFTER day', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'AFTER', dateStart: '1901-03-31' }))).toBe('AFT 31 MAR 1901')
  })
  it('BETWEEN years', () => {
    expect(renderGedcomDate(f({
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR', dateStart: '1870-01-01', dateEnd: '1874-12-31',
    }))).toBe('BET 1870 AND 1874')
  })
  it('UNKNOWN with text becomes an interpreted phrase', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'UNKNOWN', dateText: 'born at sea, year unknown' })))
      .toBe('(born at sea, year unknown)')
  })
  it('nothing renderable returns null', () => {
    expect(renderGedcomDate(f({ dateQualifier: 'UNKNOWN' }))).toBeNull()
  })
})
```

- [ ] **Step 2: Run fail. Step 3: Implement**

`src/lib/gedcom/date.ts`:

```ts
export type DateFields = {
  dateQualifier: 'EXACT' | 'ABOUT' | 'BEFORE' | 'AFTER' | 'BETWEEN' | 'UNKNOWN'
  datePrecision: 'DAY' | 'MONTH' | 'YEAR'
  dateStart: string | null
  dateEnd: string | null
  dateText: string | null
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function part(iso: string, precision: DateFields['datePrecision']): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (precision === 'YEAR') return String(y)
  if (precision === 'MONTH') return `${MONTHS[m - 1]} ${y}`
  return `${d} ${MONTHS[m - 1]} ${y}`
}

export function renderGedcomDate(f: DateFields): string | null {
  if (f.dateQualifier === 'UNKNOWN' || f.dateStart === null) {
    return f.dateText ? `(${f.dateText})` : null
  }
  const start = part(f.dateStart, f.datePrecision)
  switch (f.dateQualifier) {
    case 'EXACT': return start
    case 'ABOUT': return `ABT ${start}`
    case 'BEFORE': return `BEF ${start}`
    case 'AFTER': return `AFT ${start}`
    case 'BETWEEN': {
      if (f.dateEnd === null) return `AFT ${start}`
      return `BET ${start} AND ${part(f.dateEnd, f.datePrecision)}`
    }
  }
}
```

- [ ] **Step 4: Run pass. Step 5: Commit** — `git commit -am "feat: GEDCOM date rendering with precision support"`.

---

### Task 10: GEDCOM exporter

**Files:**
- Create: `src/lib/gedcom/snapshot.ts`, `src/lib/gedcom/export.ts`
- Test: `tests/gedcom-export.test.ts`

**Interfaces:**
- Consumes: repos, `computeLivingStatus`, `renderGedcomDate`, fixture.
- Produces:
  - `gatherSnapshot(tx: TenantTx): Promise<GedcomSnapshot>` — all non-deleted persons, names, unions, child links, events, places, sources for the current tenant scope. **Never reads `contact_method`.**
  - `type GedcomSnapshot = { persons: Person[]; names: PersonName[]; unions: FamilyUnion[]; childLinks: ChildLink[]; events: Event[]; places: Place[]; sources: Source[] }`
  - `buildGedcom(snapshot: GedcomSnapshot, opts: { mode: 'share' | 'archive'; today: Date }): string` — pure function.
  - `exportTenantGedcom(tenantId: string, opts?: { mode?: 'share' | 'archive'; today?: Date }): Promise<string>` — `withTenant` wrapper; **default mode `'share'`**.

Exporter rules (locked here, tested in Step 1 and Task 11):
- Xrefs `@I1@…`/`@F1@…`/`@S1@…` assigned in `created_at, id` order — deterministic.
- Header: `0 HEAD` / `1 SOUR FAMILYTREE` / `1 GEDC` / `2 VERS 5.5.1` / `2 FORM LINEAGE-LINKED` / `1 CHAR UTF-8` / `1 SUBM @SUB1@`; `0 @SUB1@ SUBM` / `1 NAME Family Tree Export`; trailer `0 TRLR`.
- INDI: every NAME variant emitted (preferred first) as `1 NAME given /surname/` (+ `2 TYPE married|aka|religious|immigrant` for MARRIED/NICKNAME/RELIGIOUS/ANGLICIZED — GEDCOM 5.5.1 has no ANGLICIZED type; use `immigrant`… no: use `2 TYPE aka` for both NICKNAME and ALTERNATE, `2 TYPE birth` for BIRTH when not preferred, `2 TYPE married` for MARRIED, `2 TYPE religious` for RELIGIOUS, and ANGLICIZED as `2 TYPE aka` with `2 NOTE anglicized`). `1 SEX M|F|U`.
- Person events: BIRT, DEAT, BURI, IMMI, NATU, RESI, EVEN (for MILITARY/OCCUPATION→OCCU, EDUCATION→EDUC, OTHER→EVEN). All preferred AND non-preferred events are emitted (GEDCOM permits repeats; preferred first). `2 DATE`, `2 PLAC` (from place `raw_text`), `2 SOUR @Sn@` when sourced, `3 QUAY` mapping UNVERIFIED→0, LOW→1, MEDIUM→2, HIGH→3.
- FAM per union: `1 HUSB`/`1 WIFE` (partner with sex M→HUSB, F→WIFE; both U → partner_a as HUSB), `1 CHIL` per child link; union MARRIAGE/DIVORCE events as `1 MARR`/`1 DIV` with dates/places. Child's INDI gets `1 FAMC @Fn@` (+ `2 PEDI adopted|foster` when either side is ADOPTED/FOSTER; `2 NOTE` with per-parent detail e.g. `parent_a: BIOLOGICAL, parent_b: ADOPTED`) and parents get `1 FAMS @Fn@`.
- SOUR records: `0 @Sn@ SOUR` / `1 TITL {title}` / `1 NOTE {citation}` when present.
- Living suppression (`mode: 'share'`): for persons with `suppress` true — emit INDI with names, SEX, FAMC/FAMS but NO events, NO places. For `hideEntirely` — additionally replace all names with one `1 NAME Private /Private/`. In `mode: 'archive'`, nothing is suppressed.
- Any line value gets CONT/CONC continuation if over 200 chars; newlines in values become CONT.

- [ ] **Step 1: Failing tests**

`tests/gedcom-export.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { exportTenantGedcom } from '@/lib/gedcom/export'
import { resetDomainTables } from './helpers/db'

let refs: SullivanRefs
let share: string
let archive: string
const TODAY = new Date('2026-08-05')

beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
  share = await exportTenantGedcom(refs.tenantId, { mode: 'share', today: TODAY })
  archive = await exportTenantGedcom(refs.tenantId, { mode: 'archive', today: TODAY })
})

describe('gedcom exporter', () => {
  it('emits valid envelope', () => {
    expect(share.startsWith('0 HEAD')).toBe(true)
    expect(share).toContain('2 VERS 5.5.1')
    expect(share.trimEnd().endsWith('0 TRLR')).toBe(true)
  })

  it('emits all 18 people in both modes', () => {
    expect(share.match(/^0 @I\d+@ INDI$/gm)).toHaveLength(18)
    expect(archive.match(/^0 @I\d+@ INDI$/gm)).toHaveLength(18)
  })

  it('renders qualified dates', () => {
    expect(archive).toContain('2 DATE ABT 1850')
    expect(archive).toContain('2 DATE BET 1870 AND 1874')
    expect(archive).toContain('2 DATE BEF 1900')
    expect(archive).toContain('2 DATE AFT 31 MAR 1901')
    expect(archive).toContain('2 DATE (born at sea, year unknown)')
  })

  it('emits conflicting birth assertions (both 1923 and 1924 for Thomas)', () => {
    expect(archive).toContain('2 DATE 11 MAY 1923')
    expect(archive).toContain('2 DATE 1924')
  })

  it('emits all three of Joseph name variants', () => {
    expect(archive).toContain('1 NAME Joseph /Sullivan/')
    expect(archive).toContain('1 NAME Seosamh /Ó Súilleabháin/')
    expect(archive).toContain('1 NAME Joe //')
  })

  it('share mode suppresses living people dates; archive does not', () => {
    expect(archive).toContain('2 DATE 1 JUN 2015') // Mia's birth
    expect(share).not.toContain('2 DATE 1 JUN 2015')
    expect(share).not.toContain('2 DATE 1990')      // Liam
  })

  it('unknown-father union yields a FAM with WIFE and no HUSB', () => {
    const fams = archive.split(/^0 /m).filter((b) => b.includes(' FAM'))
    const bridgetFam = fams.find((b) => b.includes('1 WIFE') && !b.includes('1 HUSB') && b.includes('1 CHIL'))
    expect(bridgetFam).toBeDefined()
  })

  it('one-sided adoption emits PEDI adopted with per-parent note', () => {
    expect(archive).toContain('2 PEDI adopted')
    expect(archive).toMatch(/2 NOTE parent_a: BIOLOGICAL, parent_b: ADOPTED/)
  })

  it('sources emitted with QUAY', () => {
    expect(archive).toContain('1 TITL As told by Aunt Mary')
    expect(archive).toContain('3 QUAY 2')
  })

  it('place raw text preserved', () => {
    expect(archive).toContain('2 PLAC Ballydehob, Co. Cork, Ireland')
  })

  it('contact info appears in NEITHER mode', () => {
    for (const out of [share, archive]) {
      expect(out).not.toContain('555')
      expect(out).not.toContain('emma@example.com')
    }
  })
})
```

- [ ] **Step 2: Run fail. Step 3: Implement**

`src/lib/gedcom/snapshot.ts`:

```ts
import { isNull } from 'drizzle-orm'
import {
  person, personName, familyUnion, childLink, event, place, source,
} from '@/lib/db/schema'
import type { TenantTx } from '@/lib/db/tenant'
import type {
  Person, PersonName, FamilyUnion, ChildLink, Event, Place, Source,
} from '@/lib/db/repos'

export type GedcomSnapshot = {
  persons: Person[]; names: PersonName[]; unions: FamilyUnion[];
  childLinks: ChildLink[]; events: Event[]; places: Place[]; sources: Source[];
}

// Deliberately never touches contact_method.
export async function gatherSnapshot(tx: TenantTx): Promise<GedcomSnapshot> {
  return {
    persons: await tx.select().from(person).where(isNull(person.deletedAt)),
    names: await tx.select().from(personName),
    unions: await tx.select().from(familyUnion).where(isNull(familyUnion.deletedAt)),
    childLinks: await tx.select().from(childLink),
    events: await tx.select().from(event).where(isNull(event.deletedAt)),
    places: await tx.select().from(place),
    sources: await tx.select().from(source),
  }
}
```

`src/lib/gedcom/export.ts` — core structure (implement fully; ~200 lines):

```ts
import { withTenant } from '@/lib/db/tenant'
import { computeLivingStatus } from '@/lib/domain/living'
import { renderGedcomDate } from './date'
import { gatherSnapshot, type GedcomSnapshot } from './snapshot'
import type { Event, FamilyUnion, Person } from '@/lib/db/repos'

const QUAY = { UNVERIFIED: 0, LOW: 1, MEDIUM: 2, HIGH: 3 } as const
const PERSON_EVENT_TAG: Record<string, string> = {
  BIRTH: 'BIRT', DEATH: 'DEAT', BURIAL: 'BURI', IMMIGRATION: 'IMMI',
  NATURALIZATION: 'NATU', RESIDENCE: 'RESI', MILITARY: 'EVEN',
  OCCUPATION: 'OCCU', EDUCATION: 'EDUC', OTHER: 'EVEN',
}
const NAME_TYPE_TAG: Record<string, string | null> = {
  BIRTH: 'birth', MARRIED: 'married', RELIGIOUS: 'religious',
  NICKNAME: 'aka', ANGLICIZED: 'aka', ALTERNATE: 'aka',
}

function byCreated<T extends { createdAt: Date; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
}

// Emit one line, folding long values into CONC/CONT per GEDCOM 5.5.1.
function line(out: string[], level: number, tag: string, value?: string) {
  if (value === undefined || value === '') { out.push(`${level} ${tag}`); return }
  const segments = value.split('\n')
  segments.forEach((seg, i) => {
    let tagNow = i === 0 ? tag : 'CONT'
    let levelNow = i === 0 ? level : level + 1
    while (seg.length > 200) {
      out.push(`${levelNow} ${tagNow} ${seg.slice(0, 200)}`)
      seg = seg.slice(200); tagNow = 'CONC'; levelNow = i === 0 ? level + 1 : levelNow
    }
    out.push(`${levelNow} ${tagNow} ${seg}`)
  })
}

export function buildGedcom(snap: GedcomSnapshot, opts: { mode: 'share' | 'archive'; today: Date }): string {
  const out: string[] = []
  const iRef = new Map<string, string>()
  const fRef = new Map<string, string>()
  const sRef = new Map<string, string>()
  byCreated(snap.persons).forEach((p, i) => iRef.set(p.id, `@I${i + 1}@`))
  byCreated(snap.unions).forEach((u, i) => fRef.set(u.id, `@F${i + 1}@`))
  byCreated(snap.sources).forEach((s, i) => sRef.set(s.id, `@S${i + 1}@`))

  const placeById = new Map(snap.places.map((p) => [p.id, p]))
  const eventsBySubject = new Map<string, Event[]>()
  for (const e of snap.events) {
    const list = eventsBySubject.get(e.subjectId) ?? []
    list.push(e); eventsBySubject.set(e.subjectId, list)
  }
  const status = (p: Person) => computeLivingStatus({
    person: p, events: (eventsBySubject.get(p.id) ?? []), today: opts.today,
  })

  // HEAD
  line(out, 0, 'HEAD'); line(out, 1, 'SOUR', 'FAMILYTREE'); line(out, 1, 'GEDC')
  line(out, 2, 'VERS', '5.5.1'); line(out, 2, 'FORM', 'LINEAGE-LINKED')
  line(out, 1, 'CHAR', 'UTF-8'); line(out, 1, 'SUBM', '@SUB1@')
  line(out, 0, '@SUB1@ SUBM'); line(out, 1, 'NAME', 'Family Tree Export')

  const emitEvent = (level: number, tag: string, e: Event) => {
    line(out, level, tag, tag === 'EVEN' ? (e.description ?? undefined) : undefined)
    const d = renderGedcomDate(e)
    if (d) line(out, level + 1, 'DATE', d)
    const pl = e.placeId ? placeById.get(e.placeId) : undefined
    if (pl) line(out, level + 1, 'PLAC', pl.rawText)
    if (e.sourceId && sRef.has(e.sourceId)) {
      line(out, level + 1, 'SOUR', sRef.get(e.sourceId))
      const src = snap.sources.find((s) => s.id === e.sourceId)!
      line(out, level + 2, 'QUAY', String(QUAY[src.confidence]))
    }
  }

  // INDI records
  for (const p of byCreated(snap.persons)) {
    const st = status(p)
    const suppress = opts.mode === 'share' && st.suppress
    line(out, 0, `${iRef.get(p.id)!.slice(0, -1)}@ INDI`.replace('@@', '@')) // "@I1@ INDI"
    // names
    const names = snap.names.filter((n) => n.personId === p.id)
      .sort((a, b) => Number(b.isPreferred) - Number(a.isPreferred))
    if (opts.mode === 'share' && st.hideEntirely) {
      line(out, 1, 'NAME', 'Private /Private/')
    } else {
      for (const n of names) {
        line(out, 1, 'NAME', `${n.given ?? ''} /${n.surname ?? ''}/`.trim())
        const t = NAME_TYPE_TAG[n.type]
        if (t && !(n.isPreferred && n.type === 'BIRTH')) line(out, 2, 'TYPE', t)
        if (n.type === 'ANGLICIZED') line(out, 2, 'NOTE', 'anglicized')
      }
    }
    line(out, 1, 'SEX', p.sexAtBirth)
    // events (skip entirely when suppressed)
    if (!suppress) {
      const evs = (eventsBySubject.get(p.id) ?? [])
        .sort((a, b) => Number(b.isPreferred) - Number(a.isPreferred))
      for (const e of evs) emitEvent(1, PERSON_EVENT_TAG[e.type] ?? 'EVEN', e)
    }
    // family links
    for (const cl of snap.childLinks.filter((c) => c.personId === p.id)) {
      if (!fRef.has(cl.unionId)) continue
      line(out, 1, 'FAMC', fRef.get(cl.unionId))
      const rels = [cl.relationshipToParentA, cl.relationshipToParentB]
      if (rels.includes('ADOPTED')) line(out, 2, 'PEDI', 'adopted')
      else if (rels.includes('FOSTER')) line(out, 2, 'PEDI', 'foster')
      if (rels.some((r) => r !== 'BIOLOGICAL')) {
        line(out, 2, 'NOTE', `parent_a: ${cl.relationshipToParentA}, parent_b: ${cl.relationshipToParentB}`)
      }
    }
    for (const u of snap.unions.filter((u) => u.partnerAId === p.id || u.partnerBId === p.id)) {
      line(out, 1, 'FAMS', fRef.get(u.id))
    }
  }

  // FAM records
  const personById = new Map(snap.persons.map((p) => [p.id, p]))
  const husbWife = (u: FamilyUnion): { husb?: string; wife?: string } => {
    const a = u.partnerAId ? personById.get(u.partnerAId) : undefined
    const b = u.partnerBId ? personById.get(u.partnerBId) : undefined
    const out2: { husb?: string; wife?: string } = {}
    for (const p of [a, b]) {
      if (!p) continue
      if (p.sexAtBirth === 'F' && !out2.wife) out2.wife = iRef.get(p.id)
      else if (!out2.husb) out2.husb = iRef.get(p.id)
      else out2.wife = iRef.get(p.id)
    }
    return out2
  }
  for (const u of byCreated(snap.unions)) {
    line(out, 0, `${fRef.get(u.id)} FAM`.replace(/^@/, '@')) // "@F1@ FAM" — see note below
    const hw = husbWife(u)
    if (hw.husb) line(out, 1, 'HUSB', hw.husb)
    if (hw.wife) line(out, 1, 'WIFE', hw.wife)
    for (const cl of snap.childLinks.filter((c) => c.unionId === u.id)) {
      if (iRef.has(cl.personId)) line(out, 1, 'CHIL', iRef.get(cl.personId))
    }
    const anyPartnerSuppressed = [u.partnerAId, u.partnerBId].some((id) => {
      const p = id ? personById.get(id) : undefined
      return p && opts.mode === 'share' && status(p).suppress
    })
    if (!anyPartnerSuppressed) {
      for (const e of (eventsBySubject.get(u.id) ?? [])) {
        emitEvent(1, e.type === 'MARRIAGE' ? 'MARR' : e.type === 'DIVORCE' ? 'DIV' : 'EVEN', e)
      }
    }
  }

  // SOUR records
  for (const s of byCreated(snap.sources)) {
    line(out, 0, `${sRef.get(s.id)} SOUR`)
    line(out, 1, 'TITL', s.title)
    if (s.citation) line(out, 1, 'NOTE', s.citation)
    if (s.url) line(out, 1, 'NOTE', s.url)
  }

  line(out, 0, 'TRLR')
  return out.join('\n') + '\n'
}

export async function exportTenantGedcom(
  tenantId: string,
  opts?: { mode?: 'share' | 'archive'; today?: Date },
): Promise<string> {
  const snapshot = await withTenant(tenantId, gatherSnapshot)
  return buildGedcom(snapshot, { mode: opts?.mode ?? 'share', today: opts?.today ?? new Date() })
}
```

Implementation note: record-open lines must render exactly as `0 @I1@ INDI` / `0 @F1@ FAM` / `0 @S1@ SOUR` — write a small helper `record(out, xref, tag)` pushing `` `0 ${xref} ${tag}` `` instead of the string surgery shown inline above, and use it in all three places.

- [ ] **Step 4: Run pass, full suite. Step 5: Commit** — `git commit -am "feat: GEDCOM 5.5.1 exporter with share/archive modes and living suppression"`.

---

### Task 11: Round-trip verification (test-only parser)

**Files:**
- Test: `tests/gedcom-roundtrip.test.ts`, optionally `tests/helpers/gedcom-parse.ts`

**Interfaces:**
- Consumes: `exportTenantGedcom` archive mode, fixture refs.

- [ ] **Step 1: Parser availability check.** Try `parse-gedcom` (devDependency from Task 1): `import { parse } from 'parse-gedcom'`. If its output shape doesn't expose level/tag/value trees usably, DELETE the dependency and write `tests/helpers/gedcom-parse.ts` instead — a test-only line parser (this satisfies the brief's intent: no production import path):

```ts
export type GNode = { level: number; xref: string | null; tag: string; value: string; children: GNode[] }

export function parseGedcom(text: string): GNode[] {
  const roots: GNode[] = []
  const stack: GNode[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    const m = raw.match(/^(\d+)\s+(@[^@]+@)?\s*(\w+)\s?(.*)$/)
    if (!m) throw new Error(`unparseable GEDCOM line: ${raw}`)
    const node: GNode = {
      level: Number(m[1]), xref: m[2] ?? null, tag: m[3], value: m[4] ?? '', children: [],
    }
    // CONC/CONT fold back into the parent value
    if (node.tag === 'CONC' || node.tag === 'CONT') {
      const parent = stack[node.level - 1]
      parent.value += (node.tag === 'CONT' ? '\n' : '') + node.value
      continue
    }
    if (node.level === 0) roots.push(node)
    else stack[node.level - 1].children.push(node)
    stack[node.level] = node
  }
  return roots
}
```

- [ ] **Step 2: Write the round-trip test** — this is THE CI gate the brief demands: every fixture fact must survive export → parse.

`tests/gedcom-roundtrip.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { exportTenantGedcom } from '@/lib/gedcom/export'
import { parseGedcom, type GNode } from './helpers/gedcom-parse'
import { resetDomainTables } from './helpers/db'

let refs: SullivanRefs
let tree: GNode[]

const find = (nodes: GNode[], tag: string) => nodes.filter((n) => n.tag === tag)
const child = (n: GNode, tag: string) => n.children.find((c) => c.tag === tag)
const indiByName = (name: string) =>
  find(tree, 'INDI').find((i) => i.children.some((c) => c.tag === 'NAME' && c.value === name))

beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
  tree = parseGedcom(await exportTenantGedcom(refs.tenantId, { mode: 'archive', today: new Date('2026-08-05') }))
})

describe('GEDCOM round trip preserves every fixture fact', () => {
  it('18 INDI, 9 FAM, 1 SOUR', () => {
    expect(find(tree, 'INDI')).toHaveLength(18)
    expect(find(tree, 'FAM')).toHaveLength(9)
    expect(find(tree, 'SOUR').filter((s) => s.xref)).toHaveLength(1)
  })

  it('Patrick: ABT 1850 birth in Ballydehob, exact death', () => {
    const p = indiByName('Patrick /Sullivan/')!
    const birt = child(p, 'BIRT')!
    expect(child(birt, 'DATE')!.value).toBe('ABT 1850')
    expect(child(birt, 'PLAC')!.value).toBe('Ballydehob, Co. Cork, Ireland')
    expect(child(child(p, 'DEAT')!, 'DATE')!.value).toBe('4 MAR 1917')
  })

  it('marriage BET 1870 AND 1874 on Patrick⚭Nora FAM', () => {
    const fams = find(tree, 'FAM')
    const marr = fams.map((f) => child(f, 'MARR')).filter(Boolean)
    expect(marr.some((m) => child(m!, 'DATE')?.value === 'BET 1870 AND 1874')).toBe(true)
  })

  it('Thomas keeps BOTH conflicting birth years, sourced one carries QUAY 2', () => {
    const t = indiByName('Thomas /Sullivan/')!
    const births = t.children.filter((c) => c.tag === 'BIRT')
    expect(births).toHaveLength(2)
    const dates = births.map((b) => child(b, 'DATE')!.value).sort()
    expect(dates).toEqual(['11 MAY 1923', '1924'])
    const sourced = births.find((b) => child(b, 'SOUR'))!
    expect(child(child(sourced, 'SOUR')!, 'QUAY')!.value).toBe('2')
  })

  it('unknown father: FAM with WIFE + CHIL and no HUSB', () => {
    const fam = find(tree, 'FAM').find((f) => !child(f, 'HUSB') && child(f, 'WIFE') && child(f, 'CHIL'))
    expect(fam).toBeDefined()
  })

  it('Ellen appears as spouse in two FAMs with a child in each (remarriage)', () => {
    const ellen = indiByName('Ellen /Sullivan/')!
    const fams = ellen.children.filter((c) => c.tag === 'FAMS')
    expect(fams).toHaveLength(2)
    for (const f of fams) {
      const fam = find(tree, 'FAM').find((x) => x.xref === f.value)!
      expect(child(fam, 'CHIL')).toBeDefined()
    }
  })

  it('Francis has two FAMC, one with PEDI adopted and per-parent note', () => {
    const francis = indiByName('Francis /Walsh/')!
    const famcs = francis.children.filter((c) => c.tag === 'FAMC')
    expect(famcs).toHaveLength(2)
    const adopted = famcs.find((f) => child(f, 'PEDI')?.value === 'adopted')!
    expect(child(adopted, 'NOTE')!.value).toBe('parent_a: BIOLOGICAL, parent_b: ADOPTED')
  })

  it('cousin marriage: Thomas⚭Margaret FAM exists; Joseph traces to Patrick via both parents', () => {
    const joseph = indiByName('Joseph /Sullivan/')!
    const famc = joseph.children.find((c) => c.tag === 'FAMC')!
    const fam = find(tree, 'FAM').find((x) => x.xref === famc.value)!
    expect(child(fam, 'HUSB')).toBeDefined()
    expect(child(fam, 'WIFE')).toBeDefined()
  })

  it('Joseph carries all three name variants', () => {
    const joseph = indiByName('Joseph /Sullivan/')!
    const names = joseph.children.filter((c) => c.tag === 'NAME').map((n) => n.value)
    expect(names).toContain('Joseph /Sullivan/')
    expect(names).toContain('Seosamh /Ó Súilleabháin/')
    expect(names).toContain('Joe //')
  })

  it('living minor Mia present with birth intact in archive mode', () => {
    const mia = indiByName('Mia /Sullivan/')!
    expect(child(child(mia, 'BIRT')!, 'DATE')!.value).toBe('1 JUN 2015')
  })

  it('oral source round-trips with title', () => {
    const src = find(tree, 'SOUR').find((s) => s.xref)!
    expect(child(src, 'TITL')!.value).toBe('As told by Aunt Mary')
  })

  it('no contact data anywhere in the file', () => {
    const flat = JSON.stringify(tree)
    expect(flat).not.toContain('555')
    expect(flat).not.toContain('emma@example.com')
  })
})
```

- [ ] **Step 3: Run fail → fix exporter bugs the parser surfaces → run pass.** Expect a real debugging loop here (xref formatting, name-value trailing spaces, FAM counts). Full suite green.

- [ ] **Step 4: Commit** — `git commit -am "test: GEDCOM round-trip gate — every fixture fact survives export"`; push; **verify CI green — this is the brief's 'schema change breaks export ⇒ build fails' guarantee.**

---

### Task 12: Backup pipeline + dump-redaction test

**Files:**
- Create: `scripts/backup-nightly.ts`, `src/lib/backup/r2.ts`
- Test: `tests/dump-redaction.test.ts`

**Interfaces:**
- Consumes: `exportTenantGedcom` (archive mode), crypto env keys.
- Produces:
  - `r2Client(): S3Client` and `uploadToR2(key: string, body: Buffer | string): Promise<void>`, `listR2(prefix: string): Promise<{ key: string; lastModified: Date }[]>`, `deleteR2(key: string): Promise<void>` in `src/lib/backup/r2.ts` (uses `R2_ACCOUNT_ID` endpoint `https://{account}.r2.cloudflarestorage.com`, `forcePathStyle: true`).
  - `scripts/backup-nightly.ts` — runs `pg_dump -Fc` on `MIGRATIONS_DATABASE_URL`, encrypts with AES-256-GCM using `BACKUP_ENCRYPTION_KEY` (same iv||tag||ct layout as contact crypto, streamed is unnecessary at this scale — buffer is fine), uploads to `backups/nightly/{ISO-date}.dump.enc`, prunes `backups/nightly/` objects older than 30 days, and on Sundays additionally exports per-tenant `backups/weekly/{date}/{tenant-slug}.ged` (archive mode) plus `media-manifest.json` (all media rows: id, tenant, r2_key, mime).

- [ ] **Step 1: Dump-redaction test first** (works locally with no R2):

`tests/dump-redaction.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { seedSullivanFixture } from '@/lib/fixtures/sullivan'
import { resetDomainTables } from './helpers/db'

function pgDumpAvailable(): boolean {
  try { execFileSync('pg_dump', ['--version']); return true } catch { return false }
}

describe.skipIf(!pgDumpAvailable())('database dump redaction', () => {
  let dump: string

  beforeAll(async () => {
    await resetDomainTables()
    await seedSullivanFixture()
    dump = execFileSync('pg_dump', [
      '--dbname', process.env.MIGRATIONS_DATABASE_URL!, '--format', 'plain',
    ], { maxBuffer: 256 * 1024 * 1024 }).toString('latin1')
  })

  it('contains no plaintext phone or email', () => {
    expect(dump).not.toContain('5551234567')
    expect(dump).not.toContain('emma@example.com')
  })

  it('does contain genealogical data (sanity: dump is real)', () => {
    expect(dump).toContain('Sullivan')
    expect(dump).toContain('Ballydehob')
  })
})
```

Local note: `pg_dump` comes from `brew install libpq && brew link --force libpq` (or the test self-skips with a logged warning); CI runners always have it, so the guarantee holds in CI unconditionally.

- [ ] **Step 2: Run (should PASS already — contacts were encrypted in Task 5; if it fails, that's a real leak to fix).**

- [ ] **Step 3: Implement `src/lib/backup/r2.ts`**

```ts
import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3'

export function r2Client(): S3Client {
  const account = process.env.R2_ACCOUNT_ID
  if (!account) throw new Error('R2_ACCOUNT_ID is not set')
  return new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  })
}

const bucket = () => {
  const b = process.env.R2_BUCKET
  if (!b) throw new Error('R2_BUCKET is not set')
  return b
}

export async function uploadToR2(key: string, body: Buffer | string): Promise<void> {
  await r2Client().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body }))
}

export async function listR2(prefix: string): Promise<{ key: string; lastModified: Date }[]> {
  const res = await r2Client().send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefix }))
  return (res.Contents ?? []).map((o) => ({ key: o.Key!, lastModified: o.LastModified! }))
}

export async function deleteR2(key: string): Promise<void> {
  await r2Client().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }))
}
```

- [ ] **Step 4: Implement `scripts/backup-nightly.ts`** (relative imports):

```ts
import 'dotenv/config'
import { execFileSync } from 'node:child_process'
import { createCipheriv, randomBytes } from 'node:crypto'
import { uploadToR2, listR2, deleteR2 } from '../src/lib/backup/r2'
import { exportTenantGedcom } from '../src/lib/gedcom/export'
import { db, pool } from '../src/lib/db/client'
import { tenant, media } from '../src/lib/db/schema'

function encryptBackup(plain: Buffer): Buffer {
  const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY!, 'base64')
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ct])
}

async function main() {
  const now = new Date()
  const stamp = now.toISOString().slice(0, 10)

  console.log('nightly: pg_dump')
  const dump = execFileSync('pg_dump', [
    '--dbname', process.env.MIGRATIONS_DATABASE_URL!, '--format', 'custom',
  ], { maxBuffer: 2 * 1024 * 1024 * 1024 })
  await uploadToR2(`backups/nightly/${stamp}.dump.enc`, encryptBackup(dump))
  console.log(`nightly: uploaded backups/nightly/${stamp}.dump.enc (${dump.length} bytes plain)`)

  const cutoff = now.getTime() - 30 * 24 * 3600 * 1000
  for (const obj of await listR2('backups/nightly/')) {
    if (obj.lastModified.getTime() < cutoff) {
      await deleteR2(obj.key)
      console.log(`nightly: pruned ${obj.key}`)
    }
  }

  if (now.getUTCDay() === 0) {
    console.log('weekly: GEDCOM + media manifest')
    // Weekly export is an owner-level operation; RLS-scoped exportTenantGedcom
    // handles per-tenant scoping internally.
    const tenants = await db.select().from(tenant)
    for (const t of tenants) {
      const ged = await exportTenantGedcom(t.id, { mode: 'archive', today: now })
      await uploadToR2(`backups/weekly/${stamp}/${t.slug}.ged`, ged)
    }
    const mediaRows = await db.select().from(media)
    await uploadToR2(`backups/weekly/${stamp}/media-manifest.json`,
      JSON.stringify(mediaRows.map((m) => ({ id: m.id, tenantId: m.tenantId, r2Key: m.r2Key, mime: m.mime })), null, 2))
  }

  await pool.end()
}
main().catch((e) => { console.error('backup failed:', e); process.exit(1) })
```

Caveat to fix during implementation: `db` in `scripts` context uses `DATABASE_URL` (app role, RLS-scoped) — the weekly tenant listing and media manifest must use an owner connection. Give `client.ts` no changes; instead create the owner pool inline in the script from `MIGRATIONS_DATABASE_URL` and query `tenant`/`media` through it, and keep `exportTenantGedcom` on the app pool as designed.

- [ ] **Step 5: Manual smoke** — with no R2 creds set, run `npx tsx scripts/backup-nightly.ts` → expect the actionable error `R2_ACCOUNT_ID is not set` AFTER a successful pg_dump log line (proves dump path works). Full test suite green.

- [ ] **Step 6: Commit** — `git commit -am "feat: nightly encrypted pg_dump to R2 with 30-day retention and weekly GEDCOM export"`; push.

---

### Task 13: Provision Railway + R2, deploy the cron, first real backup

This task is interactive (accounts, tokens). Follow the `use-railway` / `railway-cli` skills for Railway specifics; confirm target service before deploying (user rule).

- [ ] **Step 1 (user handoff):** Ask the user to create a Cloudflare R2 bucket (`family-tree-backups`) and an API token with Object Read & Write scoped to that bucket, plus enable R2 versioning. Provide exact click path in the message.
- [ ] **Step 2:** Create Railway project (`family-tree`), provision Postgres. Run `scripts/bootstrap-db.ts` and migrations against it (`MIGRATIONS_DATABASE_URL` from Railway). Confirm service names with the user before first deploy.
- [ ] **Step 3:** Create a `backup` service from this repo with cron schedule `0 7 * * *`, start command `npx tsx scripts/backup-nightly.ts`, env vars: `MIGRATIONS_DATABASE_URL` (Railway PG), `DATABASE_URL` (app role on Railway PG — create `app_rw` there via bootstrap), `BACKUP_ENCRYPTION_KEY` (freshly generated 32-byte key), `R2_*` (from step 1). Generate the production `CONTACT_ENCRYPTION_KEY` now too and set it — it must exist before any phase-1 data does.
- [ ] **Step 4:** Trigger the cron once manually; verify an object lands in `backups/nightly/` in R2.
- [ ] **Step 5 (key escrow):** Per brief 6.3 — the backup + contact keys must live somewhere independent of Railway AND R2. Tell the user to store both keys (and the R2 token) in their password manager, and confirm before proceeding. **Do not write keys to the repo or to R2.**
- [ ] **Step 6:** Commit any config artifacts (e.g., `railway.json` if used): `git commit -am "chore: railway backup cron configuration"`.

---

### Task 14: Restore drill + runbook — phase 0 exit

**Files:**
- Create: `scripts/restore-drill.ts`, `docs/runbooks/restore-drill.md`

**Interfaces:**
- Consumes: R2 helpers, backup layout from Task 12.
- Produces: `scripts/restore-drill.ts` — given `DRILL_DATABASE_URL` (a fresh empty Postgres) and R2 env: downloads the latest `backups/nightly/*.dump.enc`, decrypts with `BACKUP_ENCRYPTION_KEY`, `pg_restore`s into the drill DB, then verifies and prints a report:
  1. Row counts per table, drill vs. source, printed side by side; non-matching tables flagged.
  2. Spot-check: for 3 sample people, compare preferred name + birth event fields byte-for-byte.
  3. Decrypt one contact record from the drill DB with `CONTACT_ENCRYPTION_KEY` and confirm plaintext matches a `reveal` from the source DB.
  4. Resolve every `media.r2_key` in the drill DB against the bucket via `listR2` (phase 0: zero rows — the script must say "0 media keys to verify (vacuous pass)" rather than silently passing).
  5. Print total elapsed seconds — **this number is the recovery objective; record it in the runbook.**

- [ ] **Step 1: Write the script** (structure mirrors backup-nightly: download via GetObjectCommand — add `getFromR2(key): Promise<Buffer>` to `r2.ts`; decrypt = inverse of `encryptBackup`; `pg_restore --clean --if-exists --no-owner --dbname $DRILL_DATABASE_URL`; comparisons via two `pg` Clients).
- [ ] **Step 2: Write `docs/runbooks/restore-drill.md`:** prerequisites (fresh PG, envs incl. escrowed keys), exact command (`DRILL_DATABASE_URL=... npx tsx scripts/restore-drill.ts`), what each check proves, quarterly cadence, and a log table (date | operator | elapsed | result) with the first row filled in by Step 3.
- [ ] **Step 3: RUN THE DRILL for real** against a fresh local Docker Postgres (`docker compose exec db createdb drill` or a second container), using the real R2 nightly object from Task 13. All five checks must pass. Record elapsed time in the runbook.
- [ ] **Step 4: Commit** — `git commit -am "feat: restore drill script and runbook; first drill executed"`; push; CI green.

- [ ] **Step 5: PHASE GATE — stop and report.** Summarize: what shipped, test counts, the drill's elapsed time, CI status, and the phase-1 entry conditions (brief §11). **Do not begin phase 1 without explicit human confirmation.**

---

## Self-Review (performed)

- **Spec coverage:** §2.1 dates → Task 3 schema + Task 9 renderer + fixture dates. §2.2 DAG → Task 8 path-guarded CTEs + cousin fixture. §2.3 assertions → `is_preferred` on events/names, conflicting-birth fixture, both emitted in GEDCOM (Task 10/11). §2.4 living suppression → Task 7 + share-mode tests. §2.5 export-only GEDCOM + CI gate → Tasks 10–11 (parser is test-only; fallback keeps it out of production). §4 tenancy → Tasks 3–4. §6.1 contact rules in phase-0 scope (encryption, redacted revisions, export exclusion, suppression, E.164+hash) → Tasks 2, 5, 10–12. §6.3 backups/restore/escrow → Tasks 12–14. §7 all tables incl. media/media_tag/story (schema only — no UI, no upload paths; used by phase 2) → Task 3. §11 fixture list → Task 6 table maps each requirement to a fixture row. Out-of-phase-0 items correctly absent: invites, auth, UI, vCard, share links, audit-logged reveals (reveal exists; per-read audit rows land with auth in phase 1 when there is an authenticated reader to attribute).
- **Placeholder scan:** no TBDs. Two spots direct the implementer to replace inline string surgery with a `record()` helper and to add `getFromR2` — both specified concretely.
- **Type consistency:** `TenantTx` defined Task 4, consumed 5/6/8/10. `SullivanRefs` keys used in Tasks 8/10/11 match Task 6's cast. `renderGedcomDate` takes the event date-field subset (names match schema camelCase). `DOMAIN_TABLES` drives schema tests, RLS migration list matches it.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-08-05-phase-0-foundation.md`. Two execution options:

**1. Subagent-Driven (recommended)** — fresh subagent per task, review between tasks, fast iteration

**2. Inline Execution** — execute tasks in this session using executing-plans, batch execution with checkpoints
