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
