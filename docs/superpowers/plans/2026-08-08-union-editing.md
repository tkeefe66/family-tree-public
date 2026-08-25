# Union Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every union an editable page at `/union/[id]` so divorce, marriage corrections, and marking a union married are all reachable — closing the two gaps in `docs/GATE-person-profile.md`.

**Architecture:** One page per couple, one `<form>`, one save, one transaction. A single orchestrating action (`_updateUnionDetails`) writes the union's type first and its marriage/divorce events second, because `_setUnionEvent` asserts against the union's *stored* type. `_setUnionEvent` itself changes from create-only to upsert-the-preferred-event, with blank-both meaning soft-delete. No schema change; no migration.

**Tech Stack:** Next.js 16.3 (this repo's modified build — see `AGENTS.md`), React 19 Server Actions, Drizzle ORM, Postgres 18.4 with RLS, Vitest.

## Global Constraints

Copied from `docs/superpowers/specs/2026-08-08-union-editing-design.md`. Every task's requirements implicitly include these.

- **Branch, not `main`.** Railway autodeploys every push to `main`. Create `feat/union-editing` before Task 1.
- **Zero `any`.** Type assertions are the sanctioned escape.
- **Soft delete only.** `app_rw` has no DELETE grant.
- **`revision` is append-only.**
- **Every client-supplied id is verified through a tenant-scoped read before any write.** FK checks bypass RLS.
- **No direct db access from `src/app/**`** — enforced by `tests/import-boundary.test.ts`.
- **Never `Promise.all` two queries sharing one `tx`** — a transaction is bound to one pg connection.
- **Client components import _types only_ from server modules.** A value export crossing the `'use client'` boundary is `undefined` at runtime with no compile error.
- **No migration in this plan.** Never run `drizzle-kit push` or `introspect` against production.
- **Vacuous tests are the known failure mode here.** For every assertion ask: *would this fail if I deleted the behavior it names?* Verify by applying the mutation, not by reading the test. Scope assertions by `record_id` and `field`, never a bare `count(*)`.
- Baseline before starting: **53 files / 509 tests**, `tsc` clean, `npm run lint` 0 errors (1 known pre-existing warning in `tests/rls-isolation.test.ts` — leave it).

## File Structure

**Created:**

| File | Responsibility |
|---|---|
| `src/lib/db/queries/union.ts` | `getUnionEditBundle` — the union page's single read. Kept out of `profile.ts` (already ~560 lines, person-shaped) because this is union-shaped and changes with the union page. |
| `src/app/(authed)/union/labels.ts` | Display strings for the union page — plain module, no directive, imported by both the server page and the client form island. Same reasoning as `person/labels.ts`. |
| `src/app/(authed)/union/[id]/page.tsx` | Server component: guard, read, render. |
| `src/app/(authed)/union/[id]/page.module.css` | Page-local styles. |
| `src/app/(authed)/union/[id]/_components/actions.ts` | Route-local `'use server'` layer. |
| `src/app/(authed)/union/[id]/_components/UnionForm.tsx` | The client form island. |
| `tests/union-edit.test.ts` | Action-layer tests for Tasks 1–3. |
| `tests/union-queries.test.ts` | Query-layer tests for Task 4. |
| `tests/union-form-action.test.ts` | Task 5's Server Action tests — untrusted parse, absent-vs-blank, revalidation. |
| `tests/add-fact-options.test.ts` | Task 8's two-list assertions. |

**Modified:**

| File | Change |
|---|---|
| `src/lib/actions/family.ts` | `_setUnionEvent` becomes an upsert; add `_updateUnion` and `_updateUnionDetails`. |
| `src/lib/db/queries/profile.ts:72-77` | `FocusBundle.unions` gains `unionId`. |
| `src/app/(authed)/person/[id]/page.tsx:173-179` | The `⚭` line becomes a link; drop the index-as-key. |
| `src/app/(authed)/person/[id]/details/labels.ts` | Add `ADD_FACT_TYPE_ORDER`. |
| `src/app/(authed)/person/[id]/details/_components/AddFactForm.tsx:42` | Use the new list. |

---

### Task 0: Branch

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/union-editing
git status --short   # expect clean
```

- [ ] **Step 2: Confirm the baseline is green before changing anything**

Run: `npm test -- --run`
Expected: 53 files, 509 tests, all passing. If not, stop and report — do not build on a red baseline.

---

### Task 1: `_setUnionEvent` becomes an upsert with soft-delete-on-clear

Today its only write is `eventRepo.create`, and blank-date-and-place returns `{ eventId: null }` without touching anything. Correcting a date must revise the existing assertion, and clearing it must retract that assertion — not stack a second row.

**Files:**
- Modify: `src/lib/actions/family.ts:227-261`
- Test: `tests/union-edit.test.ts` (create)

**Interfaces:**
- Consumes: `unionRepo.get`, `eventRepo.create/update/softDelete`, `placeRepo.findOrCreate`, `dateFieldsFor`, `pickPreferred` (from `@/lib/db/queries/profile`).
- Produces: `_setUnionEvent(ctx, tx, { unionId, type, date?, placeText? }): Promise<{ eventId: string | null }>` — unchanged signature, new semantics. Also exports `findLiveUnionEvent(tx, unionId, type): Promise<Event | null>`, used by Task 3's guard.

- [ ] **Step 1: Write the failing tests**

Create `tests/union-edit.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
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

/** Live (not soft-deleted) union events of one type, newest info first. */
const liveEvents = (unionId: string, type: string) => adminQuery(
  `SELECT e.id, e.date_text, e.place_id, e.is_preferred, p.raw_text AS place
     FROM event e LEFT JOIN place p ON p.id = e.place_id
    WHERE e.subject_type = 'UNION' AND e.subject_id = $1
      AND e.type = $2 AND e.deleted_at IS NULL
    ORDER BY e.created_at`, [unionId, type])

async function marriedCouple(): Promise<string> {
  const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
    personId: fixture.people.joseph,
    spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
    unionType: 'MARRIAGE',
    marriedOn: { text: '1962' }, marriedAtText: "St Mary's, Boston",
  }))
  return out.unionId
}

describe('_setUnionEvent corrects in place', () => {
  it('updates the existing preferred event rather than creating a second one', async () => {
    const unionId = await marriedCouple()
    const before = await liveEvents(unionId, 'MARRIAGE')
    expect(before.rows).toHaveLength(1)
    const originalId = before.rows[0].id

    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' }, placeText: "St Mary's, Boston",
    }))

    const after = await liveEvents(unionId, 'MARRIAGE')
    // The id is the assertion. A create-and-demote implementation also leaves
    // exactly one LIVE preferred row, so a count alone would pass against it.
    expect(after.rows).toHaveLength(1)
    expect(after.rows[0].id).toBe(originalId)
    expect(after.rows[0].date_text).toBe('1963')
  })

  it('records the correction as a revision on that event, not a new insert', async () => {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id

    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1963' },
    }))

    const revs = await adminQuery(
      `SELECT old_value, new_value FROM revision
        WHERE table_name = 'event' AND record_id = $1 AND field = 'date_text'`, [eventId])
    expect(revs.rows).toHaveLength(1)
    expect(revs.rows[0].new_value).toBe('1963')
  })

  it('clears the place when the place is submitted blank', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].place_id).toBeNull()
  })
})

describe('_setUnionEvent clears by soft-deleting', () => {
  it('soft-deletes the event when both date and place are blank', async () => {
    const unionId = await marriedCouple()
    const eventId = (await liveEvents(unionId, 'MARRIAGE')).rows[0].id

    const out = await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '  ' }, placeText: '  ',
    }))
    expect(out.eventId).toBeNull()

    expect((await liveEvents(unionId, 'MARRIAGE')).rows).toHaveLength(0)
    // Soft, not hard — app_rw has no DELETE grant and nothing is destroyed.
    const row = await adminQuery(
      `SELECT deleted_at, deleted_by FROM event WHERE id = $1`, [eventId])
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].deleted_at).not.toBeNull()
    expect(row.rows[0].deleted_by).toBe(ctx.user.id)
  })

  it('is a no-op when there was nothing recorded to clear', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    const before = await adminQuery(`SELECT count(*)::int AS n FROM event`)
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    const after = await adminQuery(`SELECT count(*)::int AS n FROM event`)
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })
})

describe('_setUnionEvent still creates when nothing exists', () => {
  it('records a marriage on a union that had none — the write-once gap', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' },
    }))
    const rows = (await liveEvents(out.unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1962')
    expect(rows[0].is_preferred).toBe(true)
  })

  it('re-records after a clear by creating a fresh event', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId, type: 'MARRIAGE', date: { text: '1970' },
    }))
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1970')
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: FAIL. The correction tests fail with 2 live MARRIAGE rows (create-only stacks a second); the clear tests fail because `deleted_at` is still null.

- [ ] **Step 3: Rewrite `_setUnionEvent`**

In `src/lib/actions/family.ts`, add the import (top of file, with the other `@/lib` imports):

```ts
import { event } from '@/lib/db/schema'
import { pickPreferred } from '@/lib/db/queries/profile'
import type { Event } from '@/lib/db/repos'
```

`event` joins the existing `import { familyUnion, childLink } from '@/lib/db/schema'` — make it `import { familyUnion, childLink, event } from '@/lib/db/schema'` rather than a second import line. Same for `Event` on the existing `@/lib/db/repos` import.

Then replace the body of `_setUnionEvent` (lines 227-261) and add the finder above it:

```ts
/** The union's live, preferred event of one type — the row the union page
 * edits. Unions can already carry several MARRIAGE assertions (loadUnionEvents
 * runs them through pickPreferred), and the non-preferred ones are competing
 * claims, not mess: this touches only the one the profile actually displays.
 * Exported for _updateUnionDetails, whose type-change guard asks the same
 * question ("is there a marriage recorded here?") before allowing a departure
 * from MARRIAGE. */
export async function findLiveUnionEvent(
  tx: TenantTx, unionId: string, type: 'MARRIAGE' | 'DIVORCE',
): Promise<Event | null> {
  const rows = await tx.select().from(event).where(and(
    eq(event.subjectType, 'UNION'),
    eq(event.subjectId, unionId),
    eq(event.type, type),
    isNull(event.deletedAt),
  )).orderBy(event.createdAt)
  return pickPreferred(rows)
}

async function _setUnionEvent(
  ctx: MemberCtx, tx: TenantTx, input: SetUnionEventInput,
): Promise<{ eventId: string | null }> {
  // FK checks bypass RLS: event.subjectId is polymorphic, not FK-backed at
  // all, so nothing but this read stops a caller from attaching an event to
  // another tenant's union (T5 brief). unionRepo.get is scoped by `tx`'s RLS
  // to ctx.tenantId, so a foreign unionId simply returns undefined here.
  const union = await unionRepo.get(tx, input.unionId)
  if (!union) throw new ActionError('That family is not in this tree.')

  // The same rule _addSpouse applies, enforced against the union's OWN type
  // rather than a caller-supplied one. Naming type: 'MARRIAGE' here IS the
  // claim, so a MARRIAGE event on a PARTNERSHIP is refused whether or not a
  // date came with it — and refused before any write, so a refusal scaffolds
  // no place row on its way out.
  if (input.type === 'MARRIAGE') assertMarriageAllowedOn(union.type)

  const existing = await findLiveUnionEvent(tx, union.id, input.type)
  const dateText = input.date?.text ?? ''
  const placeText = input.placeText?.trim() ?? ''

  // Capture-first at creation, retraction afterwards. Blank-both means "no
  // such fact": with nothing recorded that is simply no event (never one full
  // of UNKNOWNs), and with something recorded it is a retraction — soft, since
  // app_rw has no DELETE grant and a revision must survive to undo.
  if (dateText.trim() === '' && placeText === '') {
    if (existing) await eventRepo.softDelete(tx, existing.id, ctx.user.id)
    return { eventId: null }
  }

  const place = placeText === '' ? undefined : await placeRepo.findOrCreate(tx, {
    tenantId: ctx.tenantId, rawText: placeText, createdBy: ctx.user.id,
  })

  // Correction revises the assertion that exists; it never stacks a second
  // one. eventRepo.create with isPreferred would clear the sibling's flag and
  // LOOK right on the page, while leaving a demoted ghost row behind and a
  // history that reads like two weddings.
  //
  // placeId is `?? null`, not `?? undefined`: a cleared place must null the
  // column. `undefined` would be dropped from the patch and silently keep the
  // old place attached to a date the user just changed.
  if (existing) {
    await eventRepo.update(tx, existing.id, {
      ...dateFieldsFor(dateText), placeId: place?.id ?? null,
    }, ctx.user.id, crypto.randomUUID())
    return { eventId: existing.id }
  }

  const row = await eventRepo.create(tx, {
    tenantId: ctx.tenantId, subjectType: 'UNION', subjectId: union.id, type: input.type,
    ...dateFieldsFor(dateText), placeId: place?.id,
    isPreferred: true, createdBy: ctx.user.id,
  })
  return { eventId: row.id }
}
```

The `crypto.randomUUID()` groupId matches `eventRepo.update`'s contract: it tags only the five date-field revisions so they undo as one action, leaving the `placeId` revision independently undoable. `eventRepo.softDelete` generates its own group.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: PASS, all 7.

- [ ] **Step 5: Run the pre-existing union tests — this changed shared behavior**

Run: `npm test -- --run tests/union-events.test.ts tests/profile-marital.test.ts`
Expected: PASS. These call `_setUnionEvent` on unions with no prior event, which still takes the create branch.

- [ ] **Step 6: Prove the correction test is not vacuous**

Temporarily revert the `if (existing)` branch to always `eventRepo.create`, re-run `tests/union-edit.test.ts`, and confirm *"updates the existing preferred event rather than creating a second one"* fails on the id assertion. Restore the branch.

Run: `npm test -- --run tests/union-edit.test.ts`
Expected after restoring: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/actions/family.ts tests/union-edit.test.ts
git commit -m "feat: _setUnionEvent corrects in place and clears by soft delete"
```

---

### Task 2: `_updateUnion` — type and ended-state, with the departure-keyed refusal

The union's own columns. The refusal keys off *leaving* `MARRIAGE` while a live MARRIAGE event exists — not off the destination, because `MARRIAGE → UNKNOWN` produces the same contradiction as `MARRIAGE → PARTNERSHIP` and the picker offers both.

**Files:**
- Modify: `src/lib/actions/family.ts` (append after `_setUnionEvent`)
- Test: `tests/union-edit.test.ts` (append)

**Interfaces:**
- Consumes: `findLiveUnionEvent` (Task 1), `unionRepo.get/update`.
- Produces: `_updateUnion(ctx, tx, { unionId, type?, isCurrent? }): Promise<void>` and the exported constant `LEAVE_MARRIAGE_MESSAGE`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/union-edit.test.ts` (add `_updateUnion` and `LEAVE_MARRIAGE_MESSAGE` to the existing `@/lib/actions/family` import, and `ActionError` to the `@/lib/actions/context` import):

```ts
const unionRow = (unionId: string) => adminQuery(
  `SELECT type, is_current FROM family_union WHERE id = $1`, [unionId])

describe('union type changes', () => {
  it('allows PARTNERSHIP → MARRIAGE — the gap being fixed', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    expect((await unionRow(out.unionId)).rows[0].type).toBe('MARRIAGE')
  })

  // Both destinations. A test that only covers PARTNERSHIP passes against a
  // destination-keyed guard, which is the hole this rule was rewritten to close.
  for (const nextType of ['PARTNERSHIP', 'UNKNOWN'] as const) {
    it(`refuses MARRIAGE → ${nextType} while a marriage is recorded`, async () => {
      const unionId = await marriedCouple()
      await expect(
        withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, type: nextType })),
      ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)
      // Refused means nothing moved.
      expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
      const revs = await adminQuery(
        `SELECT count(*)::int AS n FROM revision
          WHERE table_name = 'family_union' AND record_id = $1 AND field = 'type'`, [unionId])
      expect(revs.rows[0].n).toBe(0)
    })

    it(`allows MARRIAGE → ${nextType} once the marriage is cleared`, async () => {
      const unionId = await marriedCouple()
      await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
        unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
      }))
      await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, type: nextType }))
      expect((await unionRow(unionId)).rows[0].type).toBe(nextType)
    })
  }

  it('allows MARRIAGE → MARRIAGE (no departure) with a marriage recorded', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  it('refuses a union from another tenant and writes nothing', async () => {
    const other = await seedSullivanFixture()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
        unionId: other.unions.ellenDaniel, type: 'MARRIAGE',
      })),
    ).rejects.toThrow(ActionError)
    const revs = await adminQuery(
      `SELECT count(*)::int AS n FROM revision
        WHERE table_name = 'family_union' AND record_id = $1`, [other.unions.ellenDaniel])
    expect(revs.rows[0].n).toBe(0)
  })

  it('refuses a soft-deleted union', async () => {
    const unionId = await marriedCouple()
    await adminQuery(`UPDATE family_union SET deleted_at = now() WHERE id = $1`, [unionId])
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, { unionId, isCurrent: false })),
    ).rejects.toThrow(ActionError)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: FAIL — `_updateUnion is not a function` / `LEAVE_MARRIAGE_MESSAGE` is not exported.

- [ ] **Step 3: Implement `_updateUnion`**

Append to `src/lib/actions/family.ts` after `setUnionEventAction`:

```ts
// ---- updateUnion ----

/** Refusing rather than dropping, for the same reason assertMarriageAllowedOn
 * refuses: silently retracting a recorded wedding is data loss the user never
 * asked for. Named so the message lives in exactly one place — the union form
 * shows it verbatim and the test asserts on it. */
export const LEAVE_MARRIAGE_MESSAGE =
  'Clear the marriage date and place before changing this to something other than a marriage.'

export type UpdateUnionInput = {
  unionId: string
  type?: FamilyUnion['type']
  isCurrent?: boolean
}

/** The union's own columns. The type rule keys off LEAVING 'MARRIAGE', not off
 * where it lands: assertMarriageAllowedOn refuses a MARRIAGE event on any
 * non-MARRIAGE union, so 'UNKNOWN' contradicts a recorded wedding exactly as
 * 'PARTNERSHIP' does, and the union page's picker offers both. A
 * destination-keyed rule would leave the enum a hole to walk through. */
async function _updateUnion(
  ctx: MemberCtx, tx: TenantTx, input: UpdateUnionInput,
): Promise<void> {
  const union = await unionRepo.get(tx, input.unionId)
  if (!union) throw new ActionError('That family is not in this tree.')
  if (union.deletedAt !== null) throw new ActionError('That family has been removed.')

  const leavingMarriage = input.type !== undefined
    && union.type === 'MARRIAGE' && input.type !== 'MARRIAGE'
  if (leavingMarriage && await findLiveUnionEvent(tx, union.id, 'MARRIAGE')) {
    throw new ActionError(LEAVE_MARRIAGE_MESSAGE)
  }

  // Only what actually moved: unionRepo.update records a revision per changed
  // column, and writing a column to the value it already holds would put a
  // no-op entry in Activity for every save.
  const patch: { type?: FamilyUnion['type']; isCurrent?: boolean } = {}
  if (input.type !== undefined && input.type !== union.type) patch.type = input.type
  if (input.isCurrent !== undefined && input.isCurrent !== union.isCurrent) {
    patch.isCurrent = input.isCurrent
  }
  if (Object.keys(patch).length === 0) return

  await unionRepo.update(tx, union.id, patch, ctx.user.id)
}

export async function updateUnionAction(input: UpdateUnionInput): Promise<ActionResult<void>> {
  return wrapAction(() => runInTenant((tx, ctx) => _updateUnion(ctx, tx, input)))
}
```

Note `unionRepo.get` does **not** filter `deletedAt` (see `repos/unions.ts:22`), which is why the removed-union refusal is explicit here.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the departure rule is not vacuous**

Temporarily change the guard to `input.type === 'PARTNERSHIP'` (destination-keyed, the old rule) and re-run. Expected: the `UNKNOWN` refusal test fails. Restore.

Run: `npm test -- --run tests/union-edit.test.ts`
Expected after restoring: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/family.ts tests/union-edit.test.ts
git commit -m "feat: _updateUnion with a departure-keyed marriage refusal"
```

---

### Task 3: `_updateUnionDetails` — one transaction, type first, divorce ends the union

The orchestrator the page posts to. Type is written **before** the marriage event because `_setUnionEvent` asserts against the union's stored type — reversed, marking an `UNKNOWN` union married and dating the wedding in one submit would be refused on a union the user had just marked married.

**Files:**
- Modify: `src/lib/actions/family.ts` (append)
- Test: `tests/union-edit.test.ts` (append)

**Interfaces:**
- Consumes: `_updateUnion` (Task 2), `_setUnionEvent` (Task 1).
- Produces:

```ts
// Both fields required, not optional. Task 1's review found that an omitted
// placeText and an explicitly-blanked one both collapsed to '' and nulled a
// recorded place, so a date-only correction silently destroyed the wedding
// venue. SetUnionEventInput.placeText was made required in response; this
// mirrors it, and follows eventRepo's stated preference for making a future
// caller a compile error rather than a silent invariant break.
export type UnionEventPatch = { date: DateInput; placeText: string }
export type UpdateUnionDetailsInput = {
  unionId: string
  type: FamilyUnion['type']
  isCurrent: boolean
  marriage?: UnionEventPatch   // absent = leave alone; present = full patch
  divorce?: UnionEventPatch
}
export async function updateUnionDetailsAction(
  input: UpdateUnionDetailsInput,
): Promise<ActionResult<void>>
```

- [ ] **Step 1: Write the failing tests**

Append to `tests/union-edit.test.ts` (add `_updateUnionDetails` to the family import):

```ts
describe('_updateUnionDetails', () => {
  // The headline gap. fixture.unions.bridgetUnknown is precisely the shape:
  // type UNKNOWN with partner_b_id NULL, scaffolded by recording Daniel's
  // parentage — a union that today can never be marked married at all. It is
  // also the empty-partner-slot case the page header has to survive, so one
  // fixture covers both.
  it('marks a scaffolded UNKNOWN union married and dates the wedding in one call', async () => {
    const unionId = fixture.unions.bridgetUnknown
    expect((await unionRow(unionId)).rows[0].type).toBe('UNKNOWN')

    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      marriage: { date: { text: '1962' }, placeText: 'Cork' },
    }))

    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
    const rows = (await liveEvents(unionId, 'MARRIAGE')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].date_text).toBe('1962')
    expect(rows[0].place).toBe('Cork')
  })

  it('recording a divorce ends the union in the same transaction', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      divorce: { date: { text: '1975' } },
    }))
    const row = (await unionRow(unionId)).rows[0]
    // Both, deliberately: deriveMaritalStatus excludes a union with a divorce
    // event from "current" on its own, so the status would read DIVORCED even
    // if is_current were missed. Only the column assertion catches that.
    expect(row.is_current).toBe(false)
    expect((await liveEvents(unionId, 'DIVORCE')).rows[0].date_text).toBe('1975')
  })

  it('divorce wins over an isCurrent: true submitted alongside it', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
      divorce: { date: { text: '1975' } },
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  // The asymmetry the spec states: the relationship did end, and quietly
  // marking it current again would forge a claim nobody made.
  it('clearing a divorce leaves the union ended', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true, divorce: { date: { text: '1975' } },
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false, divorce: { date: { text: '' }, placeText: '' },
    }))
    expect((await liveEvents(unionId, 'DIVORCE')).rows).toHaveLength(0)
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })

  it('lets the Status control re-mark a union current when no divorce is recorded', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: false,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
    await withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
      unionId, type: 'MARRIAGE', isCurrent: true,
    }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(true)
  })

  it('refuses the whole submit and writes nothing when leaving MARRIAGE with a wedding recorded', async () => {
    const unionId = await marriedCouple()
    await expect(
      withTenant(fixture.tenantId, (tx) => _updateUnionDetails(ctx, tx, {
        unionId, type: 'PARTNERSHIP', isCurrent: false,
      })),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)
    const row = (await unionRow(unionId)).rows[0]
    expect(row.type).toBe('MARRIAGE')
    expect(row.is_current).toBe(true)   // the isCurrent half rolled back too
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: FAIL — `_updateUnionDetails is not a function`.

- [ ] **Step 3: Implement the orchestrator**

Append to `src/lib/actions/family.ts`:

```ts
/** Both fields required — see the Interfaces note above. A caller that means
 * "leave the marriage alone" omits the whole patch; a caller that means "clear
 * it" sends both fields blank. Optional fields made those two cases
 * indistinguishable, which cost a recorded place. */
export type UnionEventPatch = { date: DateInput; placeText: string }

export type UpdateUnionDetailsInput = {
  unionId: string
  type: FamilyUnion['type']
  isCurrent: boolean
  /** Absent means "the form did not offer these fields" (the sections are
   * hidden for a non-marriage union) — leave what is stored alone. Present
   * means a full patch of that event's own fields, blank included, so
   * "clear this" and "change this" travel the same path. */
  marriage?: UnionEventPatch
  divorce?: UnionEventPatch
}

/** Everything the union page's single Save writes, in one transaction.
 *
 * Order is load-bearing. _setUnionEvent asserts a MARRIAGE event against the
 * union's STORED type, so the type write goes first: reversed, the primary
 * flow this whole page exists for — mark a scaffolded UNKNOWN union married
 * and date the wedding in one submit — would be refused on a union the user
 * had just marked married.
 *
 * Sequential throughout, never Promise.all: these share one tx, and one pg
 * connection cannot interleave them. */
async function _updateUnionDetails(
  ctx: MemberCtx, tx: TenantTx, input: UpdateUnionDetailsInput,
): Promise<void> {
  // Type first. This also runs the tenant-scoped read and both refusals
  // (foreign union, removed union, leaving MARRIAGE) before anything is
  // written — a refused submit leaves the whole form's worth of changes
  // unapplied, not half of them.
  await _updateUnion(ctx, tx, { unionId: input.unionId, type: input.type })

  if (input.marriage) {
    await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'MARRIAGE',
      date: input.marriage.date, placeText: input.marriage.placeText,
    })
  }

  let divorceRecorded = false
  if (input.divorce) {
    const { eventId } = await _setUnionEvent(ctx, tx, {
      unionId: input.unionId, type: 'DIVORCE',
      date: input.divorce.date, placeText: input.divorce.placeText,
    })
    divorceRecorded = eventId !== null
  }

  // Recording a divorce ends the union, stated in the UI before you submit.
  // deriveMaritalStatus already excludes a divorced union from "current", so
  // leaving is_current true would not change the derived status — but it
  // would leave the stored row saying two things at once.
  //
  // Clearing a divorce does NOT restore it: the relationship did end, and
  // re-marking it current is a claim only a human can make, in the Status
  // control. So this reads input.isCurrent whenever no divorce was recorded
  // in THIS submit, including the submit that cleared one.
  await _updateUnion(ctx, tx, {
    unionId: input.unionId,
    isCurrent: divorceRecorded ? false : input.isCurrent,
  })
}

export async function updateUnionDetailsAction(
  input: UpdateUnionDetailsInput,
): Promise<ActionResult<void>> {
  return wrapAction(() => runInTenant((tx, ctx) => _updateUnionDetails(ctx, tx, input)))
}
```

Add `_updateUnion`, `_updateUnionDetails` and `findLiveUnionEvent` to the test-only export block at the bottom of the file (currently `family.ts:573`, alongside `_addSpouse, _addChild, …, _setUnionEvent`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the ordering matters**

Temporarily move the type write to *after* the marriage block and re-run. Expected: *"marks a scaffolded UNKNOWN union married and dates the wedding in one call"* fails with "A marriage date or place only applies to a marriage." Restore.

Run: `npm test -- --run tests/union-edit.test.ts`
Expected after restoring: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/actions/family.ts tests/union-edit.test.ts
git commit -m "feat: _updateUnionDetails — type before events, divorce ends the union"
```

---

### Task 4: The union page's read — `getUnionEditBundle`, and `unionId` on `FocusBundle`

**Files:**
- Create: `src/lib/db/queries/union.ts`
- Modify: `src/lib/db/queries/profile.ts:72-77` and `:515`
- Test: `tests/union-queries.test.ts` (create)

**Interfaces:**
- Consumes: `pickPreferred`, `loadCardMap`-equivalent card assembly, `PersonCard`, `MarriageDetails`.
- Produces:

```ts
export type UnionEventFields = { eventId: string; dateText: string; placeText: string }
export type UnionEditBundle = {
  union: FamilyUnion
  partnerA: PersonCard | null
  partnerB: PersonCard | null
  marriage: UnionEventFields | null
  divorce: UnionEventFields | null
}
export async function getUnionEditBundle(tx: TenantTx, unionId: string): Promise<UnionEditBundle | null>
```
and `FocusBundle.unions[n].unionId: string`.

- [ ] **Step 1: Write the failing tests**

Create `tests/union-queries.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse, _setUnionEvent } from '@/lib/actions/family'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { getFocusBundle } from '@/lib/db/queries/profile'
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

describe('getUnionEditBundle', () => {
  it('returns both partners and the recorded marriage, prefilled verbatim', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: 'about 1962' }, marriedAtText: 'Cork',
    }))
    const bundle = await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))
    expect(bundle).not.toBeNull()
    expect(bundle!.partnerA?.id).toBe(fixture.people.joseph)
    expect(bundle!.partnerB?.displayName).toBe('Anna Rossi')
    // Verbatim, not reformatted: this text goes straight back into the input
    // the user typed it in, and a round-trip through the display formatter
    // would rewrite "about 1962" on a save that changed nothing.
    expect(bundle!.marriage?.dateText).toBe('about 1962')
    expect(bundle!.marriage?.placeText).toBe('Cork')
    expect(bundle!.divorce).toBeNull()
  })

  it('returns a null partner slot rather than failing', async () => {
    // bridgetUnknown has partner_b_id NULL — the union scaffolded by recording
    // a child's parentage, which the page header must render without a second
    // name to put in it.
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getUnionEditBundle(tx, fixture.unions.bridgetUnknown))
    expect(bundle!.partnerA?.id).toBe(fixture.people.bridget)
    expect(bundle!.partnerB).toBeNull()
  })

  it('returns null for another tenant’s union — the read is the boundary', async () => {
    const other = await seedSullivanFixture()
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getUnionEditBundle(tx, other.unions.ellenDaniel))
    expect(bundle).toBeNull()
  })

  it('returns null for a soft-deleted union', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    await adminQuery(`UPDATE family_union SET deleted_at = now() WHERE id = $1`, [out.unionId])
    expect(await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))).toBeNull()
  })

  it('ignores a soft-deleted marriage event', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' },
      unionType: 'MARRIAGE', marriedOn: { text: '1962' },
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))
    const bundle = await withTenant(fixture.tenantId, (tx) => getUnionEditBundle(tx, out.unionId))
    expect(bundle!.marriage).toBeNull()
  })
})

describe('FocusBundle carries the union id', () => {
  it('gives every union an id the tree view can link to', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph, spouse: { given: 'Anna', sex: 'F' }, unionType: 'MARRIAGE',
    }))
    const bundle = await withTenant(fixture.tenantId,
      (tx) => getFocusBundle(tx, fixture.people.joseph))
    const ids = bundle!.unions.map((u) => u.unionId)
    expect(ids).toContain(out.unionId)
    // An id per union, no holes — the link is rendered unconditionally.
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-queries.test.ts`
Expected: FAIL — cannot resolve `@/lib/db/queries/union`.

- [ ] **Step 3: Create the union query module**

Create `src/lib/db/queries/union.ts`:

```ts
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { event, familyUnion, person, personName, place } from '../schema'
import type { TenantTx } from '../tenant'
import type { Event, FamilyUnion, Place } from '../repos'
import { displayNameFor, pickPreferred, type PersonCard } from './profile'
import { formatLifespan } from '@/lib/domain/date-display'

/** What one editable union event contributes to the form. `dateText` is the
 * verbatim text the user typed (event.date_text), NOT formatDateFields output:
 * this value is seeded straight back into the input it came from, and passing
 * it through the display formatter would silently rewrite "about 1962" as
 * "abt 1962" on a save that changed nothing. */
export type UnionEventFields = {
  eventId: string
  dateText: string
  placeText: string
}

export type UnionEditBundle = {
  union: FamilyUnion
  partnerA: PersonCard | null
  partnerB: PersonCard | null
  marriage: UnionEventFields | null
  divorce: UnionEventFields | null
}

async function cardFor(tx: TenantTx, personId: string | null): Promise<PersonCard | null> {
  if (!personId) return null
  // Deliberately NOT filtered by deleted_at: the profile work established that
  // a soft-deleted partner still leaves a live union, and the page has to name
  // whoever it can rather than blanking the header.
  const [row] = await tx.select().from(person).where(eq(person.id, personId))
  if (!row) return null
  const names = await tx.select().from(personName)
    .where(eq(personName.personId, personId)).orderBy(personName.createdAt)
  const events = await tx.select().from(event)
    .where(and(
      eq(event.subjectType, 'PERSON'), eq(event.subjectId, personId), isNull(event.deletedAt),
    ))
  return {
    id: row.id,
    displayName: displayNameFor(names),
    lifespan: formatLifespan(
      pickPreferred(events.filter((e) => e.type === 'BIRTH')),
      pickPreferred(events.filter((e) => e.type === 'DEATH')),
    ),
    sexAtBirth: row.sexAtBirth,
  }
}

function fieldsFor(row: Event | null, places: Record<string, Place>): UnionEventFields | null {
  if (!row) return null
  return {
    eventId: row.id,
    dateText: row.dateText ?? '',
    placeText: (row.placeId ? places[row.placeId]?.rawText : null) ?? '',
  }
}

/** The union page's single read. The unionId comes from the URL, so this read
 * is the tenant boundary — FK checks bypass RLS, and `tx` is RLS-scoped, so a
 * foreign id simply returns null here. A soft-deleted union is refused rather
 * than edited. */
export async function getUnionEditBundle(
  tx: TenantTx, unionId: string,
): Promise<UnionEditBundle | null> {
  const [union] = await tx.select().from(familyUnion)
    .where(and(eq(familyUnion.id, unionId), isNull(familyUnion.deletedAt)))
  if (!union) return null

  // Sequential, not Promise.all: all of these share one tx.
  const eventRows = await tx.select().from(event).where(and(
    eq(event.subjectType, 'UNION'),
    eq(event.subjectId, union.id),
    inArray(event.type, ['MARRIAGE', 'DIVORCE']),
    isNull(event.deletedAt),
  )).orderBy(event.createdAt)

  const placeIds = [...new Set(eventRows.map((e) => e.placeId).filter((id): id is string => id !== null))]
  const placeRows = placeIds.length
    ? await tx.select().from(place).where(inArray(place.id, placeIds))
    : []
  const places: Record<string, Place> = Object.fromEntries(placeRows.map((p) => [p.id, p]))

  const partnerA = await cardFor(tx, union.partnerAId)
  const partnerB = await cardFor(tx, union.partnerBId)

  return {
    union,
    partnerA,
    partnerB,
    marriage: fieldsFor(pickPreferred(eventRows.filter((e) => e.type === 'MARRIAGE')), places),
    divorce: fieldsFor(pickPreferred(eventRows.filter((e) => e.type === 'DIVORCE')), places),
  }
}
```

- [ ] **Step 4: Add `unionId` to `FocusBundle`**

In `src/lib/db/queries/profile.ts`, change the `unions` member of `FocusBundle` (line 72) to lead with the id:

```ts
  unions: {
    unionId: string
    partner: PersonCard | null
    marriage: MarriageDetails | null
    type: FamilyUnion['type']
    children: PersonCard[]
  }[]
```

and the mapping at line 515:

```ts
    return {
      unionId: u.id, partner,
      marriage: marriageDetailsFor(marriageByUnion.get(u.id), marriagePlaces),
      type: u.type, children,
    }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-queries.test.ts`
Expected: PASS.

- [ ] **Step 6: Typecheck — `FocusBundle` is consumed elsewhere**

Run: `npx tsc --noEmit`
Expected: clean. (Adding a field is additive; this confirms no consumer spreads the type in a way that breaks.)

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/queries/union.ts src/lib/db/queries/profile.ts tests/union-queries.test.ts
git commit -m "feat: getUnionEditBundle, and a union id on FocusBundle"
```

---

### Task 5: Labels and the Server Action layer

The page's logic that is testable without a DOM: the untrusted-`<select>` parse, the absent-vs-blank rule for the marriage and divorce sections, and the revalidation fan-out. Tested here so Task 6 is left with rendering only.

**Files:**
- Create: `src/app/(authed)/union/labels.ts`
- Create: `src/app/(authed)/union/[id]/_components/actions.ts`
- Test: `tests/union-form-action.test.ts` (create)

**Interfaces:**
- Consumes: `updateUnionDetailsAction` (Task 3).
- Produces: `unionTitle(a, b)`, `UNION_TYPE_OPTIONS`, `UNION_TYPE_LABEL` in `union/labels.ts`; `submitUnionEdit` + `UnionFormState` in the route's `actions.ts`.

- [ ] **Step 1: Create the labels module**

`src/app/(authed)/union/labels.ts` — a plain module with no directive, because both the server page and the client form import it. A value export out of a `'use server'` module reaches a client component as `undefined` at runtime with no compile error; same reasoning as `person/labels.ts`.

```ts
import type { FamilyUnion } from '@/lib/db/repos'

export const UNION_TYPE_OPTIONS: readonly FamilyUnion['type'][] = [
  'MARRIAGE', 'PARTNERSHIP', 'UNKNOWN',
] as const

export const UNION_TYPE_LABEL: Record<FamilyUnion['type'], string> = {
  MARRIAGE: 'Married',
  PARTNERSHIP: 'Partners',
  UNKNOWN: 'Not recorded',
}

/** The page heading. Every branch has to stand without a name to put in it: a
 * union scaffolded by adding a child has an empty partner slot, and a
 * soft-deleted partner leaves a live union with no card. */
export function unionTitle(a: string | null, b: string | null): string {
  if (a && b) return `${a} and ${b}`
  if (a || b) return `${a ?? b} and an unrecorded partner`
  return 'This family'
}
```

- [ ] **Step 2: Write the failing Server Action tests**

Create `tests/union-form-action.test.ts`. `revalidatePath` throws outside a Next request context, so `next/cache` is mocked — which also makes the fan-out assertable.

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { appUser } from '@/lib/db/schema'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { type MemberCtx } from '@/lib/actions/context'
import { _addSpouse } from '@/lib/actions/family'
import { adminQuery, resetDomainTables } from './helpers/db'

// revalidatePath is a no-op outside a request context in Next 16 — it throws.
// Mocking it is also what lets the fan-out below be asserted at all.
const revalidatePath = vi.fn()
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidatePath(p) }))

// Imported after the mock is registered.
const { submitUnionEdit } = await import(
  '@/app/(authed)/union/[id]/_components/actions')

let ctx: MemberCtx
let fixture: SullivanRefs

beforeEach(async () => {
  revalidatePath.mockClear()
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

const unionRow = (unionId: string) => adminQuery(
  `SELECT type, is_current FROM family_union WHERE id = $1`, [unionId])

const liveMarriage = (unionId: string) => adminQuery(
  `SELECT date_text FROM event
    WHERE subject_type = 'UNION' AND subject_id = $1
      AND type = 'MARRIAGE' AND deleted_at IS NULL`, [unionId])

async function marriedCouple(): Promise<{ unionId: string; spouseId: string }> {
  return withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
    personId: fixture.people.joseph,
    spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' },
    unionType: 'MARRIAGE', marriedOn: { text: '1962' },
  }))
}

function formFor(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

describe('submitUnionEdit parses untrusted form input', () => {
  it('falls back to UNKNOWN for a type outside the enum', async () => {
    const { unionId } = await marriedCouple()
    // Clear the marriage first so leaving MARRIAGE is allowed.
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'MARRIAGE', marriageDate: '', marriagePlace: '',
      divorceDate: '', divorcePlace: '',
    }))
    const state = await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'HOUSEMATES', isCurrent: 'on',
    }))
    expect(state.error).toBeNull()
    expect((await unionRow(unionId)).rows[0].type).toBe('UNKNOWN')
  })

  it('treats a missing isCurrent checkbox as false', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({ unionId, type: 'MARRIAGE' }))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(false)
  })
})

describe('submitUnionEdit distinguishes an absent section from a blank one', () => {
  // The sections only render for a marriage, so their absence means "the form
  // did not offer these" — not "the user cleared them".
  it('leaves the marriage alone when the fields were never rendered', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
    }))
    expect((await liveMarriage(unionId)).rows[0].date_text).toBe('1962')
  })

  it('clears the marriage when the fields were rendered and submitted blank', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      marriageDate: '', marriagePlace: '',
    }))
    expect((await liveMarriage(unionId)).rows).toHaveLength(0)
  })
})

describe('submitUnionEdit reports refusals instead of throwing', () => {
  it('returns the refusal message as form state', async () => {
    const { unionId } = await marriedCouple()
    const state = await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'PARTNERSHIP', isCurrent: 'on',
    }))
    expect(state.error).toMatch(/Clear the marriage date and place/)
    expect((await unionRow(unionId)).rows[0].type).toBe('MARRIAGE')
  })

  it('revalidates nothing when the write was refused', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'PARTNERSHIP', isCurrent: 'on',
    }))
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

describe('submitUnionEdit revalidates both partners', () => {
  it('revalidates the union page and each partner’s pages', async () => {
    const { unionId, spouseId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      partnerAId: fixture.people.joseph, partnerBId: spouseId,
    }))
    const paths = revalidatePath.mock.calls.map((c) => c[0])
    expect(paths).toContain(`/union/${unionId}`)
    expect(paths).toContain(`/person/${fixture.people.joseph}`)
    expect(paths).toContain(`/person/${spouseId}`)
  })

  it('skips an empty partner slot rather than revalidating /person/', async () => {
    const { unionId } = await marriedCouple()
    await submitUnionEdit({ error: null }, formFor({
      unionId, type: 'MARRIAGE', isCurrent: 'on',
      partnerAId: fixture.people.joseph, partnerBId: '',
    }))
    const paths = revalidatePath.mock.calls.map((c) => c[0])
    expect(paths).not.toContain('/person/')
    expect(paths.every((p) => p !== '/person/' && p !== '/person//')).toBe(true)
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-form-action.test.ts`
Expected: FAIL — cannot resolve `@/app/(authed)/union/[id]/_components/actions`.

- [ ] **Step 4: Create the route-local Server Action layer**

`src/app/(authed)/union/[id]/_components/actions.ts`:

```ts
'use server'

import { revalidatePath } from 'next/cache'
import { updateUnionDetailsAction, type UpdateUnionDetailsInput } from '@/lib/actions/family'
import { UNION_TYPE_OPTIONS } from '../../labels'
import type { FamilyUnion } from '@/lib/db/repos'

// The library actions in @/lib/actions/* are plain async functions, not
// 'use server' themselves, so a client form island can't invoke them as a
// <form action>. This is the thin route-local layer that actually is the
// Server Action — same pattern as person/[id]/details/_components/actions.ts.
//
// revalidatePath on success is required, not optional: per Next 16's Server
// Actions guide, an action that does none of revalidatePath/revalidateTag/
// redirect/cookie-mutation does NOT re-render the current route, so the write
// would land and the page would keep showing stale values.

export type UnionFormState = { error: string | null }
const OK: UnionFormState = { error: null }

/** A <select>'s posted value is untrusted text; anything outside the enum
 * falls back to UNKNOWN for the same reason parseGender falls back to 'U'. */
function parseUnionType(value: FormDataEntryValue | null): FamilyUnion['type'] {
  return UNION_TYPE_OPTIONS.includes(value as FamilyUnion['type'])
    ? (value as FamilyUnion['type'])
    : 'UNKNOWN'
}

export async function submitUnionEdit(
  _prevState: UnionFormState,
  formData: FormData,
): Promise<UnionFormState> {
  const unionId = String(formData.get('unionId') ?? '')
  const type = parseUnionType(formData.get('type'))

  // The marriage and divorce sections only render for a marriage, so their
  // absence means "the form did not offer these" — leave what is stored
  // alone. Present means a full patch of that event's own fields, blank
  // included, so "clear this" travels the same path as "change this" (the
  // rule submitEditFact already follows for person facts).
  const patch: UpdateUnionDetailsInput = {
    unionId,
    type,
    isCurrent: formData.get('isCurrent') === 'on',
  }
  if (formData.get('marriageDate') !== null) {
    patch.marriage = {
      date: { text: String(formData.get('marriageDate') ?? '') },
      placeText: String(formData.get('marriagePlace') ?? ''),
    }
  }
  if (formData.get('divorceDate') !== null) {
    patch.divorce = {
      date: { text: String(formData.get('divorceDate') ?? '') },
      placeText: String(formData.get('divorcePlace') ?? ''),
    }
  }

  const result = await updateUnionDetailsAction(patch)
  if (!result.ok) return { error: result.error }
  revalidatePath(`/union/${unionId}`)
  // Both partners' tree views print this union's line and derived status.
  for (const personId of [formData.get('partnerAId'), formData.get('partnerBId')]) {
    if (typeof personId === 'string' && personId !== '') {
      revalidatePath(`/person/${personId}`)
      revalidatePath(`/person/${personId}/details`)
    }
  }
  return OK
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-form-action.test.ts`
Expected: PASS, all 8.

- [ ] **Step 6: Prove the absent-vs-blank pair is not vacuous**

Temporarily change both `formData.get(...) !== null` guards to unconditional (always build the patch), and re-run. Expected: *"leaves the marriage alone when the fields were never rendered"* fails — the marriage is wiped by a submit that never offered the field. Restore.

Run: `npm test -- --run tests/union-form-action.test.ts`
Expected after restoring: PASS.

- [ ] **Step 7: Typecheck and commit**

```bash
npx tsc --noEmit
git add "src/app/(authed)/union" tests/union-form-action.test.ts
git commit -m "feat: union form Server Action, with parse and revalidation tests"
```

---

### Task 6: The union page and its form

**Files:**
- Create: `src/app/(authed)/union/[id]/page.tsx`
- Create: `src/app/(authed)/union/[id]/_components/UnionForm.tsx`

**Interfaces:**
- Consumes: `getUnionEditBundle` / `UnionEditBundle` (Task 4), `submitUnionEdit` / `UnionFormState` and the labels module (Task 5).
- Produces: the route `/union/[id]`.

No automated test covers rendering — this repo has no component-test harness, and Task 5 already covers everything reachable without a DOM. Task 10's manual QA is the compensating control; steps 1–7 there exercise this task.

- [ ] **Step 1: Create the client form island**

`src/app/(authed)/union/[id]/_components/UnionForm.tsx`:

```tsx
'use client'

import { useActionState, useState } from 'react'
import { Field } from '@/app/ui/Field'
import { DateField } from '@/app/ui/DateField'
import { Button } from '@/app/ui/Button'
import { submitUnionEdit, type UnionFormState } from './actions'
import { UNION_TYPE_OPTIONS, UNION_TYPE_LABEL } from '../../labels'
import type { FamilyUnion } from '@/lib/db/repos'
import formStyles from '../../../authed.module.css'

const initialState: UnionFormState = { error: null }

type UnionFormProps = {
  unionId: string
  partnerAId: string | null
  partnerBId: string | null
  type: FamilyUnion['type']
  isCurrent: boolean
  marriageDate: string
  marriagePlace: string
  divorceDate: string
  divorcePlace: string
  hasDivorce: boolean
}

// One form, one Save, one transaction. The marriage and divorce sections are
// revealed by the type SELECTED HERE, not the type stored — which is what
// makes "mark this union married and date the wedding" a single submit, the
// flow this page exists for. _updateUnionDetails writes the type before the
// events for exactly that reason.
export function UnionForm({
  unionId, partnerAId, partnerBId, type, isCurrent,
  marriageDate, marriagePlace, divorceDate, divorcePlace, hasDivorce,
}: UnionFormProps) {
  const [state, formAction, pending] = useActionState(submitUnionEdit, initialState)
  const [selectedType, setSelectedType] = useState<FamilyUnion['type']>(type)
  const isMarriage = selectedType === 'MARRIAGE'

  return (
    <form action={formAction} className={formStyles.form}>
      <input type="hidden" name="unionId" value={unionId} />
      <input type="hidden" name="partnerAId" value={partnerAId ?? ''} />
      <input type="hidden" name="partnerBId" value={partnerBId ?? ''} />

      <Field label="Relationship">
        <select
          name="type"
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value as FamilyUnion['type'])}
        >
          {UNION_TYPE_OPTIONS.map((t) => (
            <option key={t} value={t}>{UNION_TYPE_LABEL[t]}</option>
          ))}
        </select>
      </Field>

      {isMarriage && (
        <fieldset>
          <legend>Marriage</legend>
          <DateField
            name="marriageDate"
            label="When"
            defaultText={marriageDate}
            hint="Any format works — an exact date, a year, or something like “about 1850.”"
          />
          <Field label="Where">
            <input name="marriagePlace" type="text" defaultValue={marriagePlace} autoComplete="off" />
          </Field>
        </fieldset>
      )}

      {isMarriage && (
        <fieldset>
          <legend>Divorce</legend>
          <p>Recording a divorce also marks this marriage as ended.</p>
          <DateField
            name="divorceDate"
            label="When"
            defaultText={divorceDate}
            hint="Any format works — an exact date, a year, or something like “about 1850.”"
          />
          <Field label="Where">
            <input name="divorcePlace" type="text" defaultValue={divorcePlace} autoComplete="off" />
          </Field>
          {hasDivorce && (
            <p>Clearing the divorce does not mark this relationship current again — use Status below.</p>
          )}
        </fieldset>
      )}

      <label>
        <input type="checkbox" name="isCurrent" defaultChecked={isCurrent} /> This relationship is current
      </label>

      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : 'Save changes'}
      </Button>

      {state.error && (
        <p className={formStyles.error} role="alert">{state.error}</p>
      )}
    </form>
  )
}
```

Note: `selectedType` is a genuinely controlled `<select>` (it drives section visibility), unlike every other field here, which stays uncontrolled so it behaves as a plain form field inside a Server Action `<form>`.

- [ ] **Step 2: Create the page**

`src/app/(authed)/union/[id]/page.tsx`:

```tsx
import { notFound, redirect } from 'next/navigation'
import { requireUser, membershipsFor } from '@/lib/auth/current'
import { withTenant } from '@/lib/db/tenant'
import { getUnionEditBundle } from '@/lib/db/queries/union'
import { isUuid } from '@/lib/domain/ids'
import { PageHeader } from '@/app/ui/PageHeader'
import { UnionForm } from './_components/UnionForm'
import { unionTitle } from '../labels'
import authedStyles from '../../authed.module.css'

export default async function UnionPage({
  params,
}: {
  // Next 16: params is a Promise and must be awaited (see
  // node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md).
  params: Promise<{ id: string }>
}) {
  const user = await requireUser()
  const { id } = await params
  const memberships = await membershipsFor(user.id)
  const first = memberships[0]
  if (!first) redirect('/app')

  // A malformed id is a 22P02 from Postgres rather than a null, so the shape
  // check is the caller's job — same rule getPersonCard's header states.
  if (!isUuid(id)) notFound()

  // The unionId comes from the URL, so this tenant-scoped read is the
  // boundary — FK checks bypass RLS. A foreign or soft-deleted union returns
  // null here and 404s rather than rendering an editor.
  const bundle = await withTenant(first.tenantId, (tx) => getUnionEditBundle(tx, id))
  if (!bundle) notFound()

  const { union, partnerA, partnerB, marriage, divorce } = bundle
  const title = unionTitle(partnerA?.displayName ?? null, partnerB?.displayName ?? null)
  const back = partnerA?.id ?? partnerB?.id

  return (
    <div>
      <PageHeader title={title} back={back ? `/person/${back}` : '/app'} />

      <section className={authedStyles.card} aria-labelledby="union-heading">
        <h2 id="union-heading">Relationship details</h2>
        <UnionForm
          unionId={union.id}
          partnerAId={union.partnerAId}
          partnerBId={union.partnerBId}
          type={union.type}
          isCurrent={union.isCurrent}
          marriageDate={marriage?.dateText ?? ''}
          marriagePlace={marriage?.placeText ?? ''}
          divorceDate={divorce?.dateText ?? ''}
          divorcePlace={divorce?.placeText ?? ''}
          hasDivorce={divorce !== null}
        />
      </section>
    </div>
  )
}
```

Create `src/app/(authed)/union/[id]/page.module.css` as an empty-but-present file only if the page ends up needing local classes; if the shared `authed.module.css` covers it, skip the file rather than committing an empty one.

- [ ] **Step 3: Typecheck and lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: clean; 1 known pre-existing warning in `tests/rls-isolation.test.ts`.

- [ ] **Step 4: Confirm the import boundary still holds**

Run: `npm test -- --run tests/import-boundary.test.ts`
Expected: PASS. The new route reaches the db only through `withTenant` and the query/action layers, so `DB_CLIENT_ALLOWLIST` needs no entry — this run is what proves it.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(authed)/union"
git commit -m "feat: union page at /union/[id] — type, marriage, divorce, status"
```

---

### Task 7: Link the `⚭` line to the union page

**Files:**
- Modify: `src/app/(authed)/person/[id]/page.tsx:173-179`

**Interfaces:**
- Consumes: `FocusBundle.unions[n].unionId` (Task 4), the route from Task 6.

- [ ] **Step 1: Replace the union label with a link**

`Link` is already imported at line 1. Replace lines 173-179:

```tsx
            {unions.map((u) => (
              <div key={u.unionId} className={styles.unionGroup}>
                <p className={styles.unionLabel}>
                  <span aria-hidden="true">⚭ </span>
                  <Link href={`/union/${u.unionId}`}>
                    {unionLine(u.marriage, u.partner?.displayName ?? null)}
                  </Link>
                </p>
```

Delete the now-false comment above it (`// FocusBundle's unions have no stable id (see profile.ts) — index as key is fine here.`) and drop the `, i` parameter from the map.

- [ ] **Step 2: Typecheck**

Run: `npx tsc --noEmit`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add "src/app/(authed)/person/[id]/page.tsx"
git commit -m "feat: the union line links to the union page"
```

---

### Task 8: Remove person-level "Divorce" as an input without hiding existing ones

`FactsList` builds its groups by mapping over `EVENT_TYPE_ORDER` and filtering, so an event whose type is absent from that array does not render **at all**. Deleting `DIVORCE` from the single shared list would hide every existing person-level divorce — the opposite of what the spec promises. Two lists.

**Files:**
- Modify: `src/app/(authed)/person/[id]/details/labels.ts`
- Modify: `src/app/(authed)/person/[id]/details/_components/AddFactForm.tsx:42`
- Test: `tests/add-fact-options.test.ts` (create)

**Interfaces:**
- Produces: `ADD_FACT_TYPE_ORDER: Event['type'][]`.

- [ ] **Step 1: Write the failing test**

Create `tests/add-fact-options.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  EVENT_TYPE_ORDER, ADD_FACT_TYPE_ORDER, EVENT_TYPE_LABEL,
} from '@/app/(authed)/person/[id]/details/labels'

describe('the add-fact options', () => {
  // Divorce is a property of a union, not a person. Recording it here produced
  // "Divorce — 1975" in Facts directly above a Marital status reading
  // "Married" — the contradiction /union/[id] exists to make unreachable.
  it('does not offer Divorce', () => {
    expect(ADD_FACT_TYPE_ORDER).not.toContain('DIVORCE')
  })

  it('still offers every other event type, in the display order', () => {
    expect(ADD_FACT_TYPE_ORDER).toEqual(EVENT_TYPE_ORDER.filter((t) => t !== 'DIVORCE'))
  })
})

describe('the fact display order', () => {
  // FactsList renders ONLY the types in EVENT_TYPE_ORDER (it maps over the
  // array and filters), so dropping DIVORCE from this list would silently
  // hide every divorce already recorded against a person. Removing the input
  // must not remove the data.
  it('still includes Divorce so existing divorce facts render', () => {
    expect(EVENT_TYPE_ORDER).toContain('DIVORCE')
  })

  it('covers every type the label map names — no fact type can go unrendered', () => {
    const labelled = Object.keys(EVENT_TYPE_LABEL).sort()
    expect([...EVENT_TYPE_ORDER].sort()).toEqual(labelled)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- --run tests/add-fact-options.test.ts`
Expected: FAIL — `ADD_FACT_TYPE_ORDER` is not exported.

- [ ] **Step 3: Add the second list**

In `src/app/(authed)/person/[id]/details/labels.ts`, after `EVENT_TYPE_ORDER`:

```ts
/** What the add-fact <select> offers. Derived from EVENT_TYPE_ORDER rather
 * than written out again, so a new event type shows up in both places at once.
 *
 * Two lists, not one, because they answer different questions. EVENT_TYPE_ORDER
 * is the DISPLAY order, and FactsList renders only the types in it — so
 * removing DIVORCE from that array would hide divorces already recorded
 * against a person rather than merely stopping new ones. Divorce belongs to a
 * union (see /union/[id]), where "divorced from whom" is answerable; this
 * removes the input, never the data.
 */
export const ADD_FACT_TYPE_ORDER: Event['type'][] =
  EVENT_TYPE_ORDER.filter((type) => type !== 'DIVORCE')
```

In `AddFactForm.tsx`, change the import on line 8 to `import { ADD_FACT_TYPE_ORDER, EVENT_TYPE_LABEL } from '../labels'` and line 42 to `{ADD_FACT_TYPE_ORDER.map((type) => (`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- --run tests/add-fact-options.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the display test is not vacuous — this is the trap**

Temporarily delete `'DIVORCE'` from `EVENT_TYPE_ORDER` itself and re-run. Expected: *"still includes Divorce so existing divorce facts render"* AND the label-coverage test both fail. Restore.

Run: `npm test -- --run tests/add-fact-options.test.ts`
Expected after restoring: PASS.

- [ ] **Step 6: Typecheck and commit**

```bash
npx tsc --noEmit
git add "src/app/(authed)/person/[id]/details" tests/add-fact-options.test.ts
git commit -m "feat: drop Divorce from add-fact options without hiding recorded ones"
```

---

### Task 9: Undo must not reintroduce the contradiction

Found by Task 2's review, not present in the original plan. `undo.ts` reverses a whitelisted column with a raw `tx.update(familyUnion).set(...)` (`applyFieldUpdate`'s `family_union` case) and re-checks nothing. Before this branch that was harmless — `family_union.type` was only ever written at creation, so no type revision existed to undo. Task 2 made type editable, which makes this reachable: change `PARTNERSHIP` → `MARRIAGE`, record a wedding, then undo the type change from Activity, and a live MARRIAGE event is left sitting on a `PARTNERSHIP` union. That is exactly the "Married 1962" over "Partnered" contradiction the spec opens with, reached through a button rather than an action.

The rule already lives in one place. Undo has to consult it rather than route around it.

**Files:**
- Modify: `src/lib/actions/undo.ts` (the `family_union` branch of `applyFieldUpdate`, and the guard block in `_undoRevision`)
- Test: `tests/union-edit.test.ts` (append)

**Interfaces:**
- Consumes: `findLiveUnionEvent` and `LEAVE_MARRIAGE_MESSAGE` from `src/lib/actions/family.ts` (Tasks 1–2).

- [ ] **Step 1: Read the undo path before changing it**

Read `src/lib/actions/undo.ts` in full, specifically: the `WHITELIST` entry for `family_union`, `applyFieldUpdate`, `_undoRevision`, and `_undoRevisionGroup`. Undo is append-only and re-verifies staleness per field; your guard has to sit alongside those checks, not replace them. Note which function actually performs the write, and whether group undo takes a different path from single-field undo — if it does, both need the guard.

- [ ] **Step 2: Write the failing test**

Append to `tests/union-edit.test.ts`. Reuse the existing `beforeEach`, `marriedCouple`, `liveEvents`, and `unionRow` helpers; add whatever undo import the file does not already have.

```ts
describe('undo cannot leave a marriage event on a non-marriage union', () => {
  it('refuses to undo a PARTNERSHIP → MARRIAGE change while a wedding is recorded', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))

    const rev = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'family_union' AND record_id = $1 AND field = 'type'
        ORDER BY changed_at DESC LIMIT 1`, [out.unionId])

    await expect(
      withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, rev.rows[0].id)),
    ).rejects.toThrow(LEAVE_MARRIAGE_MESSAGE)

    // Refused means the union still says what the recorded wedding implies.
    expect((await unionRow(out.unionId)).rows[0].type).toBe('MARRIAGE')
    expect((await liveEvents(out.unionId, 'MARRIAGE')).rows).toHaveLength(1)
  })

  it('still allows the undo once the wedding is cleared', async () => {
    const out = await withTenant(fixture.tenantId, (tx) => _addSpouse(ctx, tx, {
      personId: fixture.people.joseph,
      spouse: { given: 'Anna', surname: 'Rossi', sex: 'F' }, unionType: 'PARTNERSHIP',
    }))
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '1962' }, placeText: '',
    }))
    await withTenant(fixture.tenantId, (tx) => _setUnionEvent(ctx, tx, {
      unionId: out.unionId, type: 'MARRIAGE', date: { text: '' }, placeText: '',
    }))

    const rev = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'family_union' AND record_id = $1 AND field = 'type'
        ORDER BY changed_at DESC LIMIT 1`, [out.unionId])
    await withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, rev.rows[0].id))
    expect((await unionRow(out.unionId)).rows[0].type).toBe('PARTNERSHIP')
  })

  // is_current carries no such rule — a union can end without a divorce record,
  // and undoing that is ordinary. Pinned so the guard is shown to be scoped to
  // the column it is about rather than freezing the whole table.
  it('leaves is_current undo alone', async () => {
    const unionId = await marriedCouple()
    await withTenant(fixture.tenantId, (tx) => _updateUnion(ctx, tx, {
      unionId, isCurrent: false,
    }))
    const rev = await adminQuery(
      `SELECT id FROM revision
        WHERE table_name = 'family_union' AND record_id = $1 AND field = 'is_current'
        ORDER BY changed_at DESC LIMIT 1`, [unionId])
    await withTenant(fixture.tenantId, (tx) => _undoRevision(ctx, tx, rev.rows[0].id))
    expect((await unionRow(unionId)).rows[0].is_current).toBe(true)
  })
})
```

If `_undoRevision`'s real signature differs from `(ctx, tx, revisionId)`, adapt the calls to match the source — the source is authoritative, not this snippet.

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: the first test FAILS — the undo currently succeeds and leaves `type = 'PARTNERSHIP'` with a live MARRIAGE event. The third test should already pass.

- [ ] **Step 4: Add the guard to the undo path**

In `src/lib/actions/undo.ts`, before the write, refuse an undo that would set `family_union.type` to a non-`MARRIAGE` value while `findLiveUnionEvent(tx, recordId, 'MARRIAGE')` returns a row. Throw `ActionError(LEAVE_MARRIAGE_MESSAGE)` — import both from `@/lib/actions/family`, do not restate the message or re-derive the rule.

Place it so that **both** single-field and group undo are covered; Step 1 told you whether those are one path or two. Write a comment saying why undo needs the check at all — the action layer's guard does not bind a raw column write, and this is the second door into the same invariant.

Check for an import cycle: `undo.ts` importing from `family.ts`. If one exists, move `findLiveUnionEvent` and `LEAVE_MARRIAGE_MESSAGE` to a module both can import rather than duplicating either. Say which you did and why in your report.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- --run tests/union-edit.test.ts`
Expected: PASS.

- [ ] **Step 6: Run the undo suite — this changed shared behavior**

Run: `npm test -- --run tests/undo.test.ts tests/union-events.test.ts tests/profile-marital.test.ts`
Expected: PASS. If a filename differs, find the undo tests with `rg -l "_undoRevision" tests/` and run those.

- [ ] **Step 7: Prove the guard is not vacuous**

Comment out the guard, confirm the first test goes red, restore.

Run: `npm test -- --run tests/union-edit.test.ts`
Expected after restoring: PASS.

- [ ] **Step 8: Commit**

```bash
npx tsc --noEmit
git add src/lib/actions/undo.ts src/lib/actions/family.ts tests/union-edit.test.ts
git commit -m "fix: undo cannot strand a marriage event on a non-marriage union"
```

---

### Task 10: Full-suite gate and manual QA

**Files:** none — verification only.

- [ ] **Step 1: Full suite**

Run: `npm test -- --run`
Expected: PASS. Count should be 57 files (four new) and ≥ 550 tests. Report the actual numbers; a count *lower* than 509 means something was removed and must be explained.

- [ ] **Step 2: Typecheck and lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: 0 errors; the single known warning in `tests/rls-isolation.test.ts` only.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: success. This is the only check that exercises the new route's server/client split — but note it will NOT catch a value export crossing the `'use client'` boundary, which fails silently at runtime. Step 4 is what catches that.

- [ ] **Step 4: Manual QA against `npm run dev`, on the local database**

Walk each of these and record the result:

1. From a person's tree view, click the `⚭` line → the union page opens, headed with both names.
2. On a union scaffolded by adding a child (empty partner slot): header reads "X and an unrecorded partner"; set Relationship = Married, enter a wedding date, Save once → both the type and the date persist.
3. Correct that date → the tree view's `⚭` line shows the new date; Activity shows one revision, not a second wedding.
4. Clear the date and place → the marriage line falls back to the partner name; Activity offers an undo.
5. With a marriage recorded, set Relationship = Partners → refused, with the "Clear the marriage date and place first" message and nothing changed. Repeat with "Not recorded".
6. Record a divorce → the "current" checkbox comes back unchecked, and the partner's profile reads Divorced.
7. Clear the divorce → still not current, and the note about Status is shown.
8. Person → Details → Add fact: no "Divorce" in the dropdown.
9. Seed a person-level DIVORCE event directly in the DB, reload Details → it still renders under a "Divorce" heading.

- [ ] **Step 5: Write the gate report**

Create `docs/GATE-union-editing.md` following the shape of `docs/GATE-person-profile.md`: what was verified, on what commit, against which database, plus anything found and left open. Do not claim production verification — this plan does not deploy.

- [ ] **Step 6: Commit and open the PR**

```bash
git add docs/GATE-union-editing.md
git commit -m "docs: union-editing gate report"
git push -u origin feat/union-editing
gh pr create --title "Union editing: divorce, marriage corrections, marking a union married" --body "Closes the two gaps in docs/GATE-person-profile.md. Spec: docs/superpowers/specs/2026-08-08-union-editing-design.md"
```

Do not merge to `main` without the user's say-so — merging deploys.

---

## Self-Review

**Spec coverage.** Every section of the spec maps to a task: union page at `/union/[id]` → Tasks 5, 6; editing relationship type → Tasks 2, 5, 6; recording/correcting/clearing marriage → Task 1; the same for divorce → Tasks 1, 3; marking a union ended → Tasks 2, 3; removing the person-level Divorce option → Task 8; the `⚭` entry point → Tasks 4, 7; guards (tenant-scoped read, soft-deleted union refused) → Tasks 2, 4; write ordering → Task 3. All seven of the spec's Testing bullets have a named test, including all four mutation checks.

**Out of scope, as the spec says:** editing partner slots, deleting a union, contacts, role management. No task touches them.

**Known gaps, stated rather than hidden:**

- **No automated test covers *rendering*.** Task 5 covers everything in the page's logic reachable without a DOM (the untrusted-`<select>` parse, absent-vs-blank, the revalidation fan-out), but the rendered page and the form's conditional sections rest on Task 9's manual QA. This repo has no component-test harness and adding one is a whole-repo testing decision, not this branch's to make. Manual steps 8–9 matter most: the `'use client'` boundary trap is invisible to `tsc`, `npm run build`, and every test in the suite.
- **`getUnionEditBundle` issues one query pair per partner** (`cardFor` runs three reads, twice). Two partners is a fixed ceiling, so this is 6 reads on one page, not an N+1 — but it does not reuse `profile.ts`'s batched `loadCardMap`, which is private to that module. If a reviewer wants it shared, that is a refactor of `profile.ts`, not a change to this plan.
- **Undo of a union type change was assumed safe and was not.** The original plan treated `undo.ts`'s existing `family_union` whitelist entry as sufficient, since Task 2 writes a well-shaped revision. Task 2's review found that undo reverses the column with a raw write and no guard, which this branch turns from unreachable into a live hole. Task 9 was added to close it. Recorded here because the assumption, not just the code, was the defect.
