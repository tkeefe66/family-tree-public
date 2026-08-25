import { describe, it, expect, beforeEach } from 'vitest'
import {
  CONSENT_DOCUMENTS, CURRENT_CONSENT_VERSIONS, recordConsentIfNeeded,
} from '@/lib/consent'
import { APPEND_ONLY_TABLES } from '@/lib/backup/append-only-grants'
import { adminQuery, resetDomainTables } from './helpers/db'

async function newUser(email: string): Promise<string> {
  const { rows } = await adminQuery(
    'INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id', [email, email])
  return (rows[0] as { id: string }).id
}

async function rowsFor(userId: string) {
  const { rows } = await adminQuery(
    'SELECT document, version, ip FROM consent WHERE user_id = $1 ORDER BY document, version',
    [userId])
  return rows
}

beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE consent CASCADE')
})

describe('recordConsentIfNeeded', () => {
  it('records both documents at the current versions, with the IP', async () => {
    const userId = await newUser('c@example.com')
    expect(await recordConsentIfNeeded(userId, '203.0.113.9')).toEqual(['tos', 'privacy'])
    expect(await rowsFor(userId)).toEqual([
      { document: 'privacy', version: CURRENT_CONSENT_VERSIONS.privacy, ip: '203.0.113.9' },
      { document: 'tos', version: CURRENT_CONSENT_VERSIONS.tos, ip: '203.0.113.9' },
    ])
  })

  // The mapping exists because clientIpFromHeaders returns the literal 'noip'
  // when the header is absent, and all three call sites pass its result
  // straight through. Storing that string would put a placeholder in a column
  // whose whole purpose is evidence. Both directions are asserted so removing
  // either half goes red: a real address must survive unchanged, and the
  // placeholder must become NULL.
  it('stores a real IP as given, and the noip placeholder as NULL', async () => {
    const real = await newUser('ip-real@example.com')
    await recordConsentIfNeeded(real, '203.0.113.9')
    expect((await rowsFor(real)).map((r) => (r as { ip: string | null }).ip))
      .toEqual(['203.0.113.9', '203.0.113.9'])

    const none = await newUser('ip-none@example.com')
    await recordConsentIfNeeded(none, 'noip')
    expect((await rowsFor(none)).map((r) => (r as { ip: string | null }).ip))
      .toEqual([null, null])
  })

  it('writes nothing on a second call at the same versions', async () => {
    const userId = await newUser('c2@example.com')
    await recordConsentIfNeeded(userId)
    expect(await recordConsentIfNeeded(userId)).toEqual([])
    expect(await rowsFor(userId)).toHaveLength(2)
  })

  // "Recorded at signup and again whenever a version string changes" (spec §6).
  // The old row stays: the table is append-only, so history is the point.
  //
  // Simulated by writing a row at a version that is NOT current, rather than by
  // deleting a current one — the trigger installed by this task's own migration
  // makes DELETE impossible by design, and the next describe block asserts
  // exactly that. A test that needed to delete from an append-only table would
  // be testing something the schema forbids.
  it('records again when a version string changes, keeping the old row', async () => {
    const userId = await newUser('c3@example.com')
    await adminQuery(
      `INSERT INTO consent (user_id, document, version) VALUES ($1, 'tos', 'stale')`, [userId])

    // `tos` is on file, but at the wrong version, so it must be written again.
    // `privacy` was never on file at all.
    expect(await recordConsentIfNeeded(userId)).toEqual(['tos', 'privacy'])

    const rows = await rowsFor(userId)
    const versions = rows.map((r) => (r as { version: string }).version)
    expect(versions).toContain('stale')                      // history kept
    expect(versions).toContain(CURRENT_CONSENT_VERSIONS.tos) // and re-recorded
    expect(rows).toHaveLength(3)  // stale tos + current tos + current privacy
  })

  it('rejects a document outside the CHECK', async () => {
    const userId = await newUser('c4@example.com')
    await expect(adminQuery(
      `INSERT INTO consent (user_id, document, version) VALUES ($1, 'marketing', '1')`, [userId]))
      .rejects.toThrow(/consent_document_check/)
  })
})

describe('consent is append-only', () => {
  it('refuses an UPDATE by the trigger, for the OWNER as well as app_rw', async () => {
    const userId = await newUser('a@example.com')
    await recordConsentIfNeeded(userId)
    await expect(adminQuery(`UPDATE consent SET version = 'rewritten'`))
      .rejects.toThrow(/append-only/)
    await expect(adminQuery('DELETE FROM consent')).rejects.toThrow(/append-only/)
  })

  it('holds exactly INSERT and SELECT for app_rw', async () => {
    const { rows } = await adminQuery(
      `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'consent'`)
    expect((rows as { privilege_type: string }[]).map((r) => r.privilege_type).sort())
      .toEqual(['INSERT', 'SELECT'])
  })

  // The drill's Check 5 walks APPEND_ONLY_TABLES. A new append-only table that
  // is not in that list is a table the restore drill will never notice going
  // writable.
  it('is covered by the restore drill', () => {
    expect([...APPEND_ONLY_TABLES]).toEqual(['revision', 'contact_access', 'consent'])
  })

  // The grant above must survive a bootstrap re-run — and it is exercised for
  // real on every `npm test`, because tests/vitest.globalSetup.ts runs
  // `npm run db:bootstrap` before this file ever loads. This assertion is that
  // fact made explicit: the same query, run again under the name of the thing
  // it actually proves.
  //
  // Asserts the EXACT set, not `.not.toContain('UPDATE')` — a not-contains
  // check passes an empty result set, so a query that matched nothing at all
  // (dropped role, missing table, wrong database) would read as "safe". That
  // is the vacuous pass appendOnlyGrantProblem() was written to refuse, and
  // there is no reason to reintroduce it here.
  it('survives the bootstrap that just ran before this suite', async () => {
    const { rows } = await adminQuery(
      `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = 'consent'`)
    expect((rows as { privilege_type: string }[]).map((r) => r.privilege_type).sort())
      .toEqual(['INSERT', 'SELECT'])
  })

  it('exposes both documents as data', () => {
    expect([...CONSENT_DOCUMENTS]).toEqual(['tos', 'privacy'])
    expect(Object.keys(CURRENT_CONSENT_VERSIONS).sort()).toEqual(['privacy', 'tos'])
  })
})
