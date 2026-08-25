import { describe, it, expect, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { withTenant } from '@/lib/db/tenant'
import { person, personName, tenant } from '@/lib/db/schema'
import { adminQuery, resetDomainTables } from './helpers/db'
import { db } from '@/lib/db/client'

// drizzle-orm wraps the underlying pg driver error in a DrizzleQueryError
// ("Failed query: ..."); the real Postgres message (e.g. "new row violates
// row-level security policy") lives on `.cause`. Match against both so the
// assertion works regardless of wrapping.
function messageChain(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  while (cur instanceof Error) {
    parts.push(cur.message)
    cur = cur.cause
  }
  return parts.join(' | ')
}

async function expectRejectsWith(promise: Promise<unknown>, pattern: RegExp) {
  let threw = false
  try {
    await promise
  } catch (err) {
    threw = true
    expect(messageChain(err)).toMatch(pattern)
  }
  expect(threw).toBe(true)
}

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
    await expectRejectsWith(
      withTenant(tenantA, (tx) => tx.insert(person).values({ tenantId: tenantB })),
      /row-level security|policy/i,
    )
  })

  it('app role cannot DELETE even inside a valid scope', async () => {
    await expectRejectsWith(
      withTenant(tenantA, (tx) => tx.execute(sql`DELETE FROM person`)),
      /permission denied/i,
    )
  })
})
