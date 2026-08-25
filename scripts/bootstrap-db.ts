import 'dotenv/config'
import { Client } from 'pg'

const ADMIN = process.env.MIGRATIONS_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres'
// CREATE ROLE, GRANT and ALTER DEFAULT PRIVILEGES are catalog writes against
// objects every checkout shares. Two bootstraps at once fail on them with
// `tuple concurrently updated`, which aborts the run before a single test
// executes. One session-level advisory lock on the shared maintenance database
// serializes them; it is held for the whole of run() and released when the
// admin client closes.
const BOOTSTRAP_LOCK = 'family-tree:bootstrap'
const DUPLICATE_OBJECT = '42710'

async function run(dbName: string) {
  const admin = new Client({ connectionString: ADMIN.replace(/\/[^/]*$/, '/postgres') })
  await admin.connect()
  await admin.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [BOOTSTRAP_LOCK])
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName])
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${dbName}`)
    const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'app_rw'")
    if (role.rowCount === 0) {
      // Lost races are benign: another bootstrap created the same role.
      await admin
        .query("CREATE ROLE app_rw LOGIN PASSWORD 'app_rw' NOSUPERUSER NOBYPASSRLS")
        .catch((e) => { if ((e as { code?: string }).code !== DUPLICATE_OBJECT) throw e })
    }

    const dbAdmin = new Client({ connectionString: ADMIN.replace(/\/[^/]*$/, `/${dbName}`) })
    await dbAdmin.connect()
    try {
      await dbAdmin.query('GRANT USAGE ON SCHEMA public TO app_rw')
      // Grants are re-applied after every migration via default privileges:
      await dbAdmin.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO app_rw')
      // The blanket UPDATE grant below re-opens the gaps migrations 0001_rls.sql
      // and 0012_contact_access.sql closed (their REVOKEs are one-shot statements
      // that never re-fire on an already-migrated DB). Bootstrap also runs before
      // migrations, so these tables may not exist yet — guard with to_regclass and
      // re-close unconditionally whenever present, keeping bootstrap idempotent.
      // The grant and the re-revoke run in ONE transaction (not two separate
      // implicit ones) so a crash between them can never leave app_rw holding
      // UPDATE on either append-only table — exactly the one-shot-revoke-gets-
      // re-opened class this branch has been fighting since Task 3.
      await dbAdmin.query('BEGIN')
      try {
        await dbAdmin.query('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO app_rw')
        await dbAdmin.query(`
          DO $$
          BEGIN
            IF to_regclass('public.revision') IS NOT NULL THEN
              REVOKE UPDATE ON revision FROM app_rw;
            END IF;
            IF to_regclass('public.contact_access') IS NOT NULL THEN
              REVOKE UPDATE ON contact_access FROM app_rw;
            END IF;
            IF to_regclass('public.consent') IS NOT NULL THEN
              REVOKE UPDATE ON consent FROM app_rw;
            END IF;
            IF to_regclass('public.admin_audit') IS NOT NULL THEN
              REVOKE UPDATE ON admin_audit FROM app_rw;
            END IF;
            -- takedown is narrowed to COLUMNS (retracted_at, retracted_by), not
            -- merely stripped of one verb — same reason as app_user below: a
            -- table-level GRANT re-authorises every column, and only a
            -- REVOKE-then-column-GRANT pair can narrow it back down.
            IF to_regclass('public.takedown') IS NOT NULL THEN
              REVOKE UPDATE ON takedown FROM app_rw;
              GRANT UPDATE (retracted_at, retracted_by) ON takedown TO app_rw;
            END IF;
            -- app_user is narrowed to COLUMNS, not merely stripped of one verb, so
            -- re-closing it means repeating both revoke-then-grant pairs rather than a
            -- bare REVOKE. See drizzle/0015_app_user_column_grants.sql for why a
            -- column-level REVOKE cannot subtract from a table-level GRANT.
            --
            -- Guarded on the COLUMN, not just the table: bootstrap runs BEFORE migrate
            -- (tests/vitest.globalSetup.ts), so on a database that predates
            -- 0014_condemned_red_ghost.sql the table exists while email_verified_at does
            -- not, and naming it in a GRANT aborts the whole DO block — which took the
            -- entire suite down on any pre-P2 database. Skipping is correct there: with
            -- no email_verified_at there is nothing to protect, and the migration that
            -- adds it also narrows the grants.
            IF EXISTS (
              SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public'
                 AND table_name = 'app_user'
                 AND column_name = 'email_verified_at'
            ) THEN
              REVOKE UPDATE ON app_user FROM app_rw;
              GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;
              REVOKE INSERT ON app_user FROM app_rw;
              GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
            END IF;
          END $$;
        `)
        await dbAdmin.query('COMMIT')
      } catch (e) {
        await dbAdmin.query('ROLLBACK')
        throw e
      }
    } finally {
      await dbAdmin.end()
    }
  } finally {
    await admin.end()
  }
  console.log(`bootstrapped ${dbName}`)
}

async function main() {
  // Under vitest, globalSetup names a database for this checkout and only that
  // database needs bootstrapping — touching the shared dev DB would reintroduce
  // the cross-checkout catalog conflict this avoids. See scripts/db-url.ts.
  if (process.env.TEST_DB_NAME) {
    await run(process.env.TEST_DB_NAME)
    return
  }
  await run('familytree')
  await run('familytree_test')
}
main().catch((e) => { console.error(e); process.exit(1) })
