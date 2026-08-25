// tests/tenant-legacy-open-invites.test.ts
//
// tenant.legacy_open_invites gates D24 (open invite links) per
// docs/superpowers/specs/2026-08-23-member-authority-cluster-design.md.
// This file only proves the column's default — the gate itself is covered
// in tests/invite-open.test.ts.
import { describe, it, expect } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'

describe('tenant.legacy_open_invites', () => {
  it('defaults to false for a tenant created with no explicit value', async () => {
    const [t] = await db.insert(tenant).values({
      name: 'Test Tenant', slug: `test-${crypto.randomUUID().slice(0, 8)}`,
    }).returning()

    const [row] = await db.select().from(tenant).where(eq(tenant.id, t.id))
    expect(row.legacyOpenInvites).toBe(false)
  })
})
