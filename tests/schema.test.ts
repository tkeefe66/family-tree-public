import { describe, it, expect } from 'vitest'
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

  it('app_rw has no UPDATE privilege on revision (bootstrap must not re-open this)', async () => {
    const res = await adminQuery(
      `SELECT has_table_privilege('app_rw', 'revision', 'UPDATE') AS can_update`)
    expect(res.rows[0].can_update).toBe(false)
  })

  it('app_rw has no UPDATE privilege on admin_audit (bootstrap must not re-open this)', async () => {
    const res = await adminQuery(
      `SELECT has_table_privilege('app_rw', 'admin_audit', 'UPDATE') AS can_update`)
    expect(res.rows[0].can_update).toBe(false)
  })

  it('every domain table has RLS enabled, forced, and a tenant_isolation policy', async () => {
    for (const table of DOMAIN_TABLES) {
      const rls = await adminQuery(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname = $1 AND relnamespace = 'public'::regnamespace`, [table])
      expect(rls.rows[0]?.relrowsecurity, `${table} RLS not enabled`).toBe(true)
      expect(rls.rows[0]?.relforcerowsecurity, `${table} RLS not forced`).toBe(true)
      const pol = await adminQuery(
        `SELECT 1 FROM pg_policies WHERE tablename = $1 AND policyname = 'tenant_isolation'`, [table])
      expect(pol.rowCount, `${table} missing tenant_isolation policy`).toBe(1)
    }
  })

  it('auth tables exist and are NOT under RLS (infrastructure category)', async () => {
    // `consent` belongs here for a reason beyond bookkeeping: it is a fact
    // about a USER, so recordConsentIfNeeded reads and writes it on the plain
    // db handle, outside withTenant. Add a policy to this table and both of
    // those queries go SILENT — zero rows read, zero rows written, nothing
    // thrown. This assertion is the guard against that.
    for (const table of ['session', 'magic_link', 'rate_limit_hit', 'consent', 'admin_audit']) {
      const cls = await adminQuery(
        `SELECT relrowsecurity FROM pg_class WHERE relname = $1`, [table])
      expect(cls.rowCount, `${table} missing`).toBe(1)
      expect(cls.rows[0].relrowsecurity, `${table} unexpectedly has RLS`).toBe(false)
    }
  })

  it('session token_hash and magic_link token_hash are unique', async () => {
    for (const [table, col] of [['session', 'token_hash'], ['magic_link', 'token_hash']] as const) {
      const res = await adminQuery(
        `SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = $1 AND indexdef LIKE '%UNIQUE%' AND indexdef LIKE '%' || $2 || '%'`,
        [table, col])
      expect(res.rows[0].n).toBeGreaterThan(0)
    }
  })

  it('the count of RLS-enabled+forced tables carrying tenant_isolation matches DOMAIN_TABLES exactly (drift guard)', async () => {
    // Catches drift in both directions: a domain table silently missing RLS
    // (count too low) *and* a table outside DOMAIN_TABLES somehow carrying a
    // tenant_isolation policy (count too high) — either would mean the two
    // hand-maintained lists (schema.ts's DOMAIN_TABLES and the RLS migration)
    // have drifted apart.
    const res = await adminQuery(`
      SELECT count(*)::int AS n
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relrowsecurity = true
        AND c.relforcerowsecurity = true
        AND EXISTS (
          SELECT 1 FROM pg_policies p
          WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'tenant_isolation'
        )
    `)
    expect(res.rows[0].n, 'RLS-enabled+forced+policied table count must equal DOMAIN_TABLES.length exactly').toBe(DOMAIN_TABLES.length)
  })
})
