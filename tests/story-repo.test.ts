import { describe, it, expect, beforeEach } from 'vitest'
import { withTenant } from '@/lib/db/tenant'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { storyRepo } from '@/lib/db/repos'
import { adminQuery, resetDomainTables } from './helpers/db'
import { TEST_ACTOR } from './helpers/actor'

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
        aboutYear: null, isUncertain: false, authorUserId: null, createdBy: TEST_ACTOR,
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
        aboutYear: 1961, isUncertain: false, authorUserId: null, createdBy: TEST_ACTOR,
      })
      await storyRepo.softDelete(tx, s.id, TEST_ACTOR)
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
        aboutYear: null, isUncertain: false, authorUserId: null, createdBy: TEST_ACTOR,
      })
      await storyRepo.update(tx, s.id, { bodyText: 'after' }, TEST_ACTOR)
      return s.id
    })
    const rev = await adminQuery(
      `SELECT field FROM revision WHERE table_name = 'story' AND record_id = $1`, [id])
    expect(rev.rows.map((r) => r.field)).toContain('body_text')
  })

  it('create() accepts audioR2Key and transcript for audio-ingest provenance', async () => {
    await withTenant(fixture.tenantId, async (tx) => {
      const row = await storyRepo.create(tx, {
        tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
        prompt: 'FUN', title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null,
        isUncertain: false, authorUserId: null, createdBy: TEST_ACTOR,
        audioR2Key: 'ingest/abc.webm', transcript: 'She loved bingo on Tuesdays.',
      })
      expect(row.audioR2Key).toBe('ingest/abc.webm')
      expect(row.transcript).toBe('She loved bingo on Tuesdays.')
    })
  })

  it('lists stories oldest first', async () => {
    // Each create runs in its own transaction (as it does in real usage, one
    // per request) rather than batched in one withTenant call — `now()` is
    // fixed for the lifetime of a Postgres transaction, so two creates sharing
    // a transaction get identical createdAt and an unstable tie-break order.
    for (const body of ['first', 'second']) {
      await withTenant(fixture.tenantId, async (tx) => {
        await storyRepo.create(tx, {
          tenantId: fixture.tenantId, subjectType: 'PERSON', subjectId: fixture.people.emma,
          prompt: 'LIKE', title: null, bodyText: body,
          aboutYear: null, isUncertain: false, authorUserId: null, createdBy: TEST_ACTOR,
        })
      })
    }
    await withTenant(fixture.tenantId, async (tx) => {
      const rows = await storyRepo.listForPerson(tx, fixture.people.emma)
      expect(rows.map((r) => r.bodyText)).toEqual(['first', 'second'])
    })
  })
})
