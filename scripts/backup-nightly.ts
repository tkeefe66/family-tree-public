import 'dotenv/config'
import { execFileSync } from 'node:child_process'
import { createCipheriv, randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { uploadToR2, listR2, deleteR2 } from '../src/lib/backup/r2'
import { assertUsableDump, scrubConnectionUrls } from '../src/lib/backup/dump-guards'
import { exportTenantGedcom } from '../src/lib/gedcom/export'
import { pool as appPool } from '../src/lib/db/client'

function encryptBackup(plain: Buffer): Buffer {
  const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY!, 'base64')
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ct])
}

async function pruneRateLimitHits(): Promise<void> {
  const ownerPool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })
  try {
    const { rowCount } = await ownerPool.query(
      `DELETE FROM rate_limit_hit WHERE at < now() - interval '2 days'`,
    )
    console.log(`nightly: pruned ${rowCount} rate-limit rows`)
  } finally {
    await ownerPool.end()
  }
}

// Refuses to dump a database that isn't this app's, BEFORE anything is written
// to R2. The failure this exists for is silent: a managed platform's
// `${{Postgres.DATABASE_URL}}`-style reference points at the platform's DEFAULT
// database (PGDATABASE=railway), not the one the app created. pg_dump against it
// succeeds, produces a valid few-kilobyte file, uploads it over the day's key,
// and the job reports success — you find out during a restore.
//
// The check is "do the app's tables exist", not "is there data". A legitimately
// empty tenant still has a schema; a wrong database has no `person` table at all.
// Failing here is safe: date-stamped keys mean a refused run leaves every prior
// backup untouched.
async function assertDumpingTheRightDatabase(): Promise<void> {
  const pool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })
  try {
    const { rows } = await pool.query<{ db: string; tables: string }>(
      `SELECT current_database() AS db,
              (SELECT count(*) FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name IN ('person', 'event', 'story')) AS tables`,
    )
    const { db, tables } = rows[0]
    if (Number(tables) < 3) {
      throw new Error(
        `refusing to back up "${db}": expected the app's tables (person, event, story), found ${tables} of 3. ` +
        'MIGRATIONS_DATABASE_URL is almost certainly pointed at the wrong database.',
      )
    }
    console.log(`nightly: source database "${db}" looks like this app`)
  } finally {
    await pool.end()
  }
}

async function main() {
  const now = new Date()
  const stamp = now.toISOString().slice(0, 10)

  // Owner-side cleanup runs on every nightly invocation, before the R2 upload
  // section: app_rw's default grants are SELECT, INSERT, UPDATE — no DELETE —
  // so pruning must go over the owner connection. A cleanup failure must never
  // abort the backup itself, so it's isolated in its own try/catch.
  try {
    await pruneRateLimitHits()
  } catch (e) {
    console.error(`nightly: rate-limit cleanup failed (continuing): ${(e as Error).message}`)
  }

  await assertDumpingTheRightDatabase()

  console.log('nightly: pg_dump')
  let dump: Buffer
  try {
    dump = execFileSync('pg_dump', [
      '--dbname', process.env.MIGRATIONS_DATABASE_URL!, '--format', 'custom',
    ], { maxBuffer: 2 * 1024 * 1024 * 1024 })
  } catch (e) {
    // execFileSync embeds the whole argv — connection URL and password included
    // — in the error it throws, and main()'s catch prints that to the service
    // log. Re-raise with the exit code and scrubbed stderr only.
    const err = e as { status?: number | null; stderr?: Buffer | string }
    const stderr = err.stderr ? scrubConnectionUrls(err.stderr.toString()).trim() : ''
    throw new Error(`pg_dump failed (exit ${err.status ?? 'unknown'})${stderr ? `: ${stderr}` : ''}`)
  }
  // pg_dump can exit 0 and still hand back nothing useful. The object key is
  // date-stamped, so uploading that would overwrite the day's good backup with
  // an empty one and report success.
  assertUsableDump(dump)
  await uploadToR2(`backups/nightly/${stamp}.dump.enc`, encryptBackup(dump))
  console.log(`nightly: uploaded backups/nightly/${stamp}.dump.enc (${dump.length} bytes plain)`)

  // ⚠️ This prune covers `backups/nightly/` ONLY. Nothing ever deletes anything
  // under `backups/weekly/`, so the GEDCOM exports and media manifests written
  // below accumulate indefinitely. That may well be what you want — they are
  // small, portable, and a genealogy archive is worth keeping in a way that a
  // database dump is not — but it has never been decided either way, so do not
  // read the absence of a prune as a considered retention policy. If a limit is
  // wanted, it goes here, mirroring the cutoff below.
  const cutoff = now.getTime() - 30 * 24 * 3600 * 1000
  for (const obj of await listR2('backups/nightly/')) {
    if (obj.lastModified.getTime() < cutoff) {
      await deleteR2(obj.key)
      console.log(`nightly: pruned ${obj.key}`)
    }
  }

  if (now.getUTCDay() === 0) {
    console.log('weekly: GEDCOM + media manifest')
    // Weekly tenant listing and the media manifest are owner-level operations
    // that must see every tenant's rows, so they run over a dedicated owner
    // connection (MIGRATIONS_DATABASE_URL) rather than the app-role `db`
    // client — the app role is RLS-scoped and would only see one tenant's
    // rows per withTenant() call. exportTenantGedcom itself stays on the app
    // pool as designed: it self-scopes per tenant via withTenant() internally.
    const ownerPool = new Pool({ connectionString: process.env.MIGRATIONS_DATABASE_URL })
    try {
      const { rows: tenants } = await ownerPool.query<{ id: string; slug: string }>(
        'SELECT id, slug FROM tenant ORDER BY id',
      )
      for (const t of tenants) {
        const ged = await exportTenantGedcom(t.id, { mode: 'archive', today: now })
        await uploadToR2(`backups/weekly/${stamp}/${t.slug}.ged`, ged)
        console.log(`weekly: uploaded backups/weekly/${stamp}/${t.slug}.ged`)
      }

      const { rows: mediaRows } = await ownerPool.query<
        { id: string; tenant_id: string; r2_key: string; mime: string }
      >('SELECT id, tenant_id, r2_key, mime FROM media ORDER BY id')
      await uploadToR2(
        `backups/weekly/${stamp}/media-manifest.json`,
        JSON.stringify(
          mediaRows.map((m) => ({ id: m.id, tenantId: m.tenant_id, r2Key: m.r2_key, mime: m.mime })),
          null,
          2,
        ),
      )
      console.log(`weekly: uploaded backups/weekly/${stamp}/media-manifest.json (${mediaRows.length} rows)`)
    } finally {
      await ownerPool.end()
    }
  }

  // exportTenantGedcom (Sunday branch) runs on the app pool via withTenant();
  // close it so the process can exit even when that branch never ran.
  await appPool.end()
}
// Scrubbed at the boundary too: the pg_dump path re-raises a clean error, but a
// pg Pool failure carries its own connection string, and this line is what puts
// whatever it receives into the service log.
main().catch((e) => {
  console.error('backup failed:', scrubConnectionUrls(String((e as Error)?.stack ?? e)))
  process.exit(1)
})
