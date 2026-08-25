import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { adminQuery, appQuery, resetDomainTables, expectRejectsWith } from './helpers/db'

const ROOT = path.resolve(__dirname, '..')

/** column_privileges, NOT table_privileges. A table-level GRANT is reported
 *  here as one row per column — six for today's app_user — so before the
 *  narrowing this returns every column, and after it returns exactly the
 *  granted ones. Verified against the local database; the table-grant query
 *  shape used in tests/contact-access-table.test.ts reports something else
 *  entirely for a column-level grant. */
async function grantedColumns(privilege: 'INSERT' | 'UPDATE'): Promise<string[]> {
  const { rows } = await adminQuery(
    `SELECT column_name FROM information_schema.column_privileges
      WHERE grantee = 'app_rw' AND table_schema = 'public'
        AND table_name = 'app_user' AND privilege_type = $1`, [privilege])
  return (rows as { column_name: string }[]).map((r) => r.column_name).sort()
}

// messageChain / expectRejectsWith moved to tests/helpers/db.ts — a second
// file (tests/helpers/fixtures.ts's throwaway proof, and later takedown
// tasks) needs the same "unwrap DrizzleQueryError's .cause chain" shape.

async function tableVerbs(): Promise<string[]> {
  const { rows } = await adminQuery(
    `SELECT DISTINCT privilege_type FROM information_schema.table_privileges
      WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'app_user'`)
  return (rows as { privilege_type: string }[]).map((r) => r.privilege_type).sort()
}

beforeEach(async () => { await resetDomainTables() })

describe('app_user grants are column-level, not table-level', () => {
  // Exact sets, not "does not contain email_verified_at". An empty result —
  // a dropped role, a renamed table, a query that matched nothing — passes any
  // not-contains check vacuously, which is the same false pass
  // appendOnlyGrantProblem was written to refuse.
  it('grants INSERT on exactly the four columns the app writes', async () => {
    expect(await grantedColumns('INSERT'))
      .toEqual(['display_name', 'email', 'google_sub', 'password_hash'])
  })

  it('grants UPDATE on exactly the three columns the app writes', async () => {
    expect(await grantedColumns('UPDATE'))
      .toEqual(['email_verified_at', 'google_sub', 'password_hash'])
  })

  // The load-bearing one. column_privileges alone cannot tell a column-level
  // grant from a table-level grant expanded per column, so a suite asserting
  // only the two cases above would go green the moment bootstrap re-opened the
  // table grant — which it does on every `npm test`. This is the assertion
  // that fails if scripts/bootstrap-db.ts's re-close is dropped.
  it('holds NO table-level INSERT or UPDATE — only SELECT', async () => {
    expect(await tableVerbs()).toEqual(['SELECT'])
  })

  it('refuses an INSERT that names email_verified_at', async () => {
    await expectRejectsWith(appQuery(`
      INSERT INTO app_user (email, display_name, email_verified_at)
      VALUES ('mint@example.com', 'Mint', now())`), /permission denied/i)
  })

  it('allows an UPDATE of email_verified_at', async () => {
    const { rows } = await adminQuery(
      `INSERT INTO app_user (email, display_name) VALUES ('up@example.com', 'U') RETURNING id`)
    const id = (rows[0] as { id: string }).id
    await appQuery('UPDATE app_user SET email_verified_at = now() WHERE id = $1', [id])
    const after = await adminQuery('SELECT email_verified_at FROM app_user WHERE id = $1', [id])
    expect((after.rows[0] as { email_verified_at: Date | null }).email_verified_at)
      .toBeInstanceOf(Date)
  })

  // Not in the UPDATE list, on purpose: nothing in the app renames a user.
  // A future "change your display name" feature adds a grant here and fails
  // loudly until it does, which is the point of the narrowing.
  it('refuses an UPDATE of display_name', async () => {
    await expectRejectsWith(
      appQuery(`UPDATE app_user SET display_name = 'x'`), /permission denied/i)
  })

  // drizzle's insert builder names EVERY column of the table, `default`
  // placeholder or not — verified against drizzle 0.45's generated SQL — and
  // Postgres checks INSERT privilege on every column NAMED. So one
  // db.insert(appUser) anywhere silently re-breaks acceptInvite under this
  // narrowing. A grep is the only guard available: there is no type-level way
  // to forbid one builder call.
  it('bans the drizzle insert builder on app_user anywhere under src/', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(full)
      }
    }
    walk(path.resolve(ROOT, 'src'))
    expect(files.length).toBeGreaterThan(100) // the walk actually walked

    const RE = /\.insert\(\s*appUser\s*\)/
    const offenders = files
      .filter((f) => RE.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
    expect(offenders).toEqual([])
    // Positive control: an empty offender list must mean "clean", never "the
    // regex stopped matching".
    expect(RE.test('await db.insert(appUser).values({ email })')).toBe(true)
    expect(RE.test('await db.insert(membership).values({ userId })')).toBe(false)
  })

  // This is a hand-written INSERT, not a call through
  // src/lib/actions/invites.ts — it does not exercise acceptInvite itself.
  // tests/invite-accept.test.ts is the real coverage of that call site.
  // The four grant statements live in five places; three are machine-checked
  // (the migration, bootstrap-db.ts's re-close, and this file's own tests
  // above). The two restore-drill blocks (Prerequisites-adjacent "Post-restore"
  // section, one for the drill target and one for a real production recovery)
  // are prose only — a disagreement there silently re-opens the app_user
  // privilege boundary on the one path, recovery, where nobody is watching.
  // Same shape as the drizzle-builder grep guard above, including a positive
  // control so an empty match count cannot read as success.
  it('docs/runbooks/restore-drill.md still carries the app_user grant statements, twice each', () => {
    const doc = readFileSync(path.resolve(ROOT, 'docs/runbooks/restore-drill.md'), 'utf8')
    const updateGrant =
      'GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;'
    const insertGrant =
      'GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;'

    const count = (needle: string) => doc.split(needle).length - 1
    expect(count(updateGrant)).toBe(2)
    expect(count(insertGrant)).toBe(2)

    // Positive control: a needle not present must count as 0, never as a
    // vacuous pass masquerading as "found nothing wrong".
    expect(count('GRANT SOMETHING THAT IS NOT IN THIS FILE ON app_user TO app_rw;')).toBe(0)
  })

  it('still allows the two-column INSERT shape acceptInvite now uses', async () => {
    await appQuery(`
      INSERT INTO app_user (email, display_name) VALUES ('invitee@example.com', 'invitee')`)
    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM app_user WHERE email = 'invitee@example.com'`)
    expect((rows[0] as { n: number }).n).toBe(1)
  })
})
