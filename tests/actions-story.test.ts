import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { storyRepo, type Story } from '@/lib/db/repos'
import { _assertMayEditStory } from '@/lib/actions/story'
import { _undoRevision } from '@/lib/actions/undo'
import type { MemberCtx } from '@/lib/actions/context'
import { adminQuery, resetDomainTables } from './helpers/db'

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

// Gap found reviewing Task 2: storyRepo.update/softDelete write revisions
// against table_name = 'story', but undo.ts's WHITELIST/getTargetRecord/
// applyFieldUpdate didn't know that table, so those revisions appeared in
// history with an Undo button that always threw. Exercises the fix directly
// against storyRepo (not through updateStoryAction) — same pattern
// tests/undo.test.ts uses for every other table's undo coverage.
describe('a memory edit can be undone', () => {
  it('undoing a body-text revision restores the old text', async () => {
    await withTenant(fixture.tenantId, (tx) => storyRepo.update(tx, authored.id, {
      bodyText: 'Loves a good pun.',
    }, AUTHOR))

    const rev = await adminQuery(
      `SELECT id FROM revision WHERE record_id = $1 AND field = 'body_text' ORDER BY changed_at DESC LIMIT 1`,
      [authored.id],
    )
    expect(rev.rowCount).toBe(1)
    const revisionId = rev.rows[0].id

    await withTenant(fixture.tenantId, (tx) => _undoRevision(
      ctx(AUTHOR, 'CURATOR', fixture.tenantId), tx, { revisionId },
    ))

    const after = await adminQuery(`SELECT body_text FROM story WHERE id = $1`, [authored.id])
    expect(after.rows[0].body_text).toBe('Quick to laugh.')
  })
})
