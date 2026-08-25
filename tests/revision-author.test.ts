import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { withTenant } from '@/lib/db/tenant'
import {
  personRepo, nameRepo, eventRepo, unionRepo, storyRepo, contactRepo,
} from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'

// Twenty production `revision` rows carry `changed_by NULL`, written by two
// ops scripts that omitted an optional `actor?: string`
// (docs/OPS-unattributed-revisions-2026-08-18.md). They render "Unknown" in
// Activity forever: `revision` is append-only by trigger AND by grant, so
// they cannot be repaired, and `ALTER TABLE … SET NOT NULL` can therefore
// never validate. The boundary is TypeScript's, permanently — which means
// vitest cannot see it. This file is the two things vitest CAN see:
//
//   1. that the author actually reaches the row (runtime), and
//   2. that the signatures are still the required kind (source guard).
//
// Distinct actor uuids per call site throughout, never one shared constant:
// a repo that recorded the wrong actor — the row's creator instead of its
// editor, say — would pass a suite that used the same id for both.

const CREATOR = '0000000a-0000-4000-8000-000000000001'
const EDITOR = '0000000b-0000-4000-8000-000000000002'
const DELETER = '0000000c-0000-4000-8000-000000000003'
const PROMOTER = '0000000d-0000-4000-8000-000000000004'
const OPERATOR = '0000000e-0000-4000-8000-000000000005'

let tenantId: string
beforeEach(async () => {
  await resetDomainTables()
  const res = await adminQuery(
    `INSERT INTO tenant (name, slug) VALUES ('Authors', 'authors') RETURNING id`)
  tenantId = res.rows[0].id
})

async function authorsOf(recordId: string, field: string): Promise<(string | null)[]> {
  const rows = await adminQuery(
    `SELECT changed_by FROM revision WHERE record_id = $1 AND field = $2 ORDER BY changed_at`,
    [recordId, field],
  )
  return rows.rows.map((r) => r.changed_by)
}

describe('every revision names its author', () => {
  // Mutation this catches: recordRevisions writing `changedBy: undefined`, or
  // any repo method dropping its `...attribution(actor)` spread. CREATOR and
  // EDITOR differ so a method that recorded the row's creator instead of the
  // caller who changed it fails here rather than passing on a shared id.
  it('personRepo.update records the editor, not the creator', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const row = await personRepo.create(tx, { createdBy: CREATOR, tenantId, notes: 'before' })
      await personRepo.update(tx, row.id, { notes: 'after' }, EDITOR)
      return row
    })
    expect(await authorsOf(p.id, 'notes')).toEqual([EDITOR])
  })

  // Mutation this catches: softDelete writing `deletedBy: actor` to the row
  // but omitting the actor from its revision — the exact split that made the
  // 2026-08-18 rows unattributable while the person table still knew who did
  // it. Asserts BOTH grouped fields, since they travel together on undo.
  it('personRepo.softDelete records the deleter on both grouped fields', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const row = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      await personRepo.softDelete(tx, row.id, DELETER)
      return row
    })
    expect(await authorsOf(p.id, 'deleted_at')).toEqual([DELETER])
    expect(await authorsOf(p.id, 'deleted_by')).toEqual([DELETER])
  })

  // Mutation this catches: nameRepo.add going back to
  // `clearPreferredNames(…, input.createdBy ?? undefined)` with an optional
  // createdBy — half of the twenty production rows are exactly this, the
  // sibling demotions a merge script's inserts caused.
  //
  // The discriminating part is WHOSE name is on the demotion. The demoted row
  // was created by CREATOR; the person who caused the demotion is PROMOTER.
  // A test seeding both with one id could not tell "records the actor" from
  // "records the row's creator" from "records whatever it last saw".
  it('adding a preferred name attributes the sibling demotion to the adder', async () => {
    const first = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const name = await nameRepo.add(tx, {
        createdBy: CREATOR, tenantId, personId: p.id, type: 'BIRTH',
        given: 'First', surname: 'Name', isPreferred: true,
      })
      await nameRepo.add(tx, {
        createdBy: PROMOTER, tenantId, personId: p.id, type: 'BIRTH',
        given: 'Second', surname: 'Name', isPreferred: true,
      })
      return name
    })
    expect(await authorsOf(first.id, 'is_preferred')).toEqual([PROMOTER])
  })

  // Same mutation, the event half: eventRepo.create -> clearPreferredEvents.
  it('creating a preferred event attributes the sibling demotion to the creator of the new one', async () => {
    const first = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const e = await eventRepo.create(tx, {
        createdBy: CREATOR, tenantId, subjectType: 'PERSON', subjectId: p.id,
        type: 'BIRTH', dateText: '1950', isPreferred: true,
      })
      await eventRepo.create(tx, {
        createdBy: PROMOTER, tenantId, subjectType: 'PERSON', subjectId: p.id,
        type: 'BIRTH', dateText: '1951', isPreferred: true,
      })
      return e
    })
    expect(await authorsOf(first.id, 'is_preferred')).toEqual([PROMOTER])
  })

  // Mutation this catches: nameRepo.setPreferred passing its actor to the
  // target's revision but not to clearPreferredNames (or the reverse). Both
  // rows must carry PROMOTER — the demotion and the promotion are one act.
  it('nameRepo.setPreferred attributes both the promotion and the demotion', async () => {
    const { first, second } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const first = await nameRepo.add(tx, {
        createdBy: CREATOR, tenantId, personId: p.id, type: 'BIRTH',
        given: 'First', surname: 'Name', isPreferred: true,
      })
      const second = await nameRepo.add(tx, {
        createdBy: CREATOR, tenantId, personId: p.id, type: 'NICKNAME',
        given: 'Second', surname: 'Name', isPreferred: false,
      })
      await nameRepo.setPreferred(tx, second.id, PROMOTER)
      return { first, second }
    })
    expect(await authorsOf(first.id, 'is_preferred')).toEqual([PROMOTER])
    expect(await authorsOf(second.id, 'is_preferred')).toEqual([PROMOTER])
  })

  it('nameRepo.update records the editor', async () => {
    const n = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const name = await nameRepo.add(tx, {
        createdBy: CREATOR, tenantId, personId: p.id, type: 'BIRTH',
        given: 'Ann', surname: 'Before', isPreferred: true,
      })
      await nameRepo.update(tx, name.id, { surname: 'After' }, EDITOR)
      return name
    })
    expect(await authorsOf(n.id, 'surname')).toEqual([EDITOR])
  })

  it('eventRepo.update and softDelete record their actors', async () => {
    const { updated, deleted } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const base = {
        createdBy: CREATOR, tenantId, subjectType: 'PERSON' as const,
        subjectId: p.id, type: 'RESIDENCE' as const,
      }
      const updated = await eventRepo.create(tx, { ...base, description: 'before' })
      const deleted = await eventRepo.create(tx, { ...base, description: 'other' })
      await eventRepo.update(tx, updated.id, { description: 'after' }, EDITOR)
      await eventRepo.softDelete(tx, deleted.id, DELETER)
      return { updated, deleted }
    })
    expect(await authorsOf(updated.id, 'description')).toEqual([EDITOR])
    expect(await authorsOf(deleted.id, 'deleted_at')).toEqual([DELETER])
  })

  it('unionRepo.update and updateChild record their actors', async () => {
    const { union, link } = await withTenant(tenantId, async (tx) => {
      const a = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const b = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const kid = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const union = await unionRepo.create(tx, {
        createdBy: CREATOR, tenantId, partnerAId: a.id, partnerBId: b.id, type: 'MARRIAGE',
      })
      const link = await unionRepo.addChild(tx, {
        createdBy: CREATOR, tenantId, unionId: union.id, personId: kid.id,
        relationshipToParentA: 'UNKNOWN', relationshipToParentB: 'UNKNOWN',
      })
      await unionRepo.update(tx, union.id, { isCurrent: false }, EDITOR)
      await unionRepo.updateChild(tx, link.id, { relationshipToParentA: 'BIOLOGICAL' }, EDITOR)
      return { union, link }
    })
    expect(await authorsOf(union.id, 'is_current')).toEqual([EDITOR])
    expect(await authorsOf(link.id, 'relationship_to_parent_a')).toEqual([EDITOR])
  })

  it('storyRepo.update and softDelete record their actors', async () => {
    const { edited, removed } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const base = {
        createdBy: CREATOR, tenantId, subjectType: 'PERSON' as const, subjectId: p.id,
        prompt: 'LIKE' as const, title: null, aboutYear: null,
        isUncertain: false, authorUserId: null,
      }
      const edited = await storyRepo.create(tx, { ...base, bodyText: 'before' })
      const removed = await storyRepo.create(tx, { ...base, bodyText: 'other' })
      await storyRepo.update(tx, edited.id, { bodyText: 'after' }, EDITOR)
      await storyRepo.softDelete(tx, removed.id, DELETER)
      return { edited, removed }
    })
    expect(await authorsOf(edited.id, 'body_text')).toEqual([EDITOR])
    expect(await authorsOf(removed.id, 'deleted_at')).toEqual([DELETER])
  })

  it('contactRepo.update and suppress record their actors', async () => {
    const { edited, hidden } = await withTenant(tenantId, async (tx) => {
      const p = await personRepo.create(tx, { createdBy: CREATOR, tenantId })
      const edited = await contactRepo.add(tx, {
        addedBy: CREATOR, tenantId, personId: p.id, type: 'EMAIL', rawValue: 'a@example.com',
      })
      const hidden = await contactRepo.add(tx, {
        addedBy: CREATOR, tenantId, personId: p.id, type: 'PHONE_HOME', rawValue: '+15551230000',
      })
      await contactRepo.update(tx, edited.id, 'b@example.com', EDITOR)
      await contactRepo.suppress(tx, hidden.id, DELETER)
      return { edited, hidden }
    })
    expect(await authorsOf(edited.id, 'value_hash')).toEqual([EDITOR])
    expect(await authorsOf(hidden.id, 'suppressed_at')).toEqual([DELETER])
  })
})

describe('the object Actor carries a script reason as well as an author', () => {
  // Mutation this catches: attribution() returning `{ changedBy: actor.id }`
  // and dropping the reason. That mutation leaves changed_by correct — the
  // Activity feed would show the operator's name and nothing would look
  // wrong — while losing the one datum that says a script, not a human hand,
  // made forty edits inside one millisecond. Asserting the actual string
  // rather than "not null" is what makes it bite.
  it('records changed_by AND reason for an object actor', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const row = await personRepo.create(tx, { createdBy: CREATOR, tenantId, notes: 'before' })
      await personRepo.update(tx, row.id, { notes: 'after' },
        { id: OPERATOR, reason: 'script:merge-keefe-prod' })
      return row
    })
    const rows = await adminQuery(
      `SELECT changed_by, reason FROM revision WHERE record_id = $1 AND field = 'notes'`, [p.id])
    expect(rows.rows).toEqual([{ changed_by: OPERATOR, reason: 'script:merge-keefe-prod' }])
  })

  // The other side of the same mutation: attribution() must NOT stamp a
  // reason on an ordinary click. Without this, hardcoding a reason string
  // would pass the test above and quietly label every human edit a script.
  it('leaves reason NULL for a plain string actor', async () => {
    const p = await withTenant(tenantId, async (tx) => {
      const row = await personRepo.create(tx, { createdBy: CREATOR, tenantId, notes: 'before' })
      await personRepo.update(tx, row.id, { notes: 'after' }, EDITOR)
      return row
    })
    const rows = await adminQuery(
      `SELECT changed_by, reason FROM revision WHERE record_id = $1 AND field = 'notes'`, [p.id])
    expect(rows.rows).toEqual([{ changed_by: EDITOR, reason: null }])
  })

  // A script's inserts must carry the operator too, not just its updates —
  // created_by is what the demotion revisions above read.
  it('an object actor is unwrapped to a bare uuid for created_by', async () => {
    const p = await withTenant(tenantId, (tx) => personRepo.create(tx, {
      createdBy: { id: OPERATOR, reason: 'script:import-keefe' }, tenantId,
    }))
    const rows = await adminQuery(`SELECT created_by FROM person WHERE id = $1`, [p.id])
    expect(rows.rows[0].created_by).toBe(OPERATOR)
  })
})

// ---------------------------------------------------------------------------
// Source guard. The enforcement above is a TYPE, and vitest cannot see a type
// — a revert of `actor: Actor` to `actor?: Actor` would leave every runtime
// test in this file green, because every call site here passes an actor
// anyway. Same shape and same reason as tests/import-boundary.test.ts,
// including its sanity checks so it cannot rot into a tautology.
// ---------------------------------------------------------------------------

const REPOS_DIR = path.resolve(__dirname, '../src/lib/db/repos')
const OPTIONAL_ACTOR_RE = /\b(actor|addedBy|changedBy|createdBy)\s*\?\s*:/

// Comments are stripped before the guard runs. src/lib/db/repos/actor.ts
// quotes the very form it forbids ("it used to be `actor?: string`"), and a
// guard that could not tell prose from a declaration would force the
// explanation out of the file that most needs it.
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

function repoFiles(): string[] {
  return readdirSync(REPOS_DIR).filter((f) => f.endsWith('.ts'))
}

describe('source guard: the author cannot be made optional again', () => {
  it('sanity check: the guard regex matches the forms it forbids', () => {
    expect(OPTIONAL_ACTOR_RE.test('async update(tx: TenantTx, id: string, actor?: string)')).toBe(true)
    expect(OPTIONAL_ACTOR_RE.test('addedBy?: string;')).toBe(true)
    expect(OPTIONAL_ACTOR_RE.test('changedBy ?: string')).toBe(true)
    expect(OPTIONAL_ACTOR_RE.test('actor: Actor')).toBe(false)
    expect(OPTIONAL_ACTOR_RE.test('exceptId?: string')).toBe(false) // unrelated optionals stay legal
    // ...and prose quoting the forbidden form must not trip it, or the
    // explanation gets driven out of actor.ts.
    expect(OPTIONAL_ACTOR_RE.test(stripComments('// it used to be `actor?: string`'))).toBe(false)
    expect(OPTIONAL_ACTOR_RE.test(stripComments('/** was `addedBy?: string` */\naddedBy?: string'))).toBe(true)
  })

  it('no repo declares an optional actor', () => {
    const files = repoFiles()
    expect(files.length).toBeGreaterThan(0) // the walk actually found files
    const offenders = files.filter((f) =>
      OPTIONAL_ACTOR_RE.test(stripComments(readFileSync(path.join(REPOS_DIR, f), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('recordRevisions declares changedBy as required', () => {
    const src = readFileSync(path.resolve(__dirname, '../src/lib/db/revisions.ts'), 'utf8')
    expect(src).toMatch(/\bchangedBy:\s*string;/)
    expect(OPTIONAL_ACTOR_RE.test(stripComments(src))).toBe(false)
  })

  // Every Create type must intersect CreatedBy rather than Pick 'createdBy'
  // out of $inferInsert, which would make it optional AND nullable again.
  // Data-driven so a NEW repo added later is covered without anyone
  // remembering to extend a list.
  it('every Create type requires its author', () => {
    const declarations: { file: string; name: string; ok: boolean }[] = []
    for (const f of repoFiles()) {
      const src = readFileSync(path.join(REPOS_DIR, f), 'utf8')
      for (const m of src.matchAll(/export type (\w*Create) =([\s\S]*?)\n\n/g)) {
        declarations.push({ file: f, name: m[1], ok: /& CreatedBy/.test(m[2]) })
      }
    }
    // Positive control: if the matcher stopped finding declarations this test
    // would pass vacuously forever.
    expect(declarations.length).toBeGreaterThanOrEqual(8)
    expect(declarations.filter((d) => !d.ok)).toEqual([])
  })
})
