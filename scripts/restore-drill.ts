import 'dotenv/config'
import { spawnSync } from 'node:child_process'
import { createDecipheriv } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from 'pg'
import { APPEND_ONLY_TABLES, appendOnlyGrantProblem } from '../src/lib/backup/append-only-grants'
import { getFromR2, listR2 } from '../src/lib/backup/r2'
import { isBenignRestoreError } from '../src/lib/backup/restore-errors'
import { decryptContactValue } from '../src/lib/crypto/contact-crypto'
import { DOMAIN_TABLES } from '../src/lib/db/schema'

// Inverse of encryptBackup() in scripts/backup-nightly.ts: iv (12) || tag (16) || ciphertext.
function decryptBackup(encrypted: Buffer): Buffer {
  const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY!, 'base64')
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes base64')
  const iv = encrypted.subarray(0, 12)
  const tag = encrypted.subarray(12, 28)
  const ct = encrypted.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()])
}

// Defaults to the real nightly-backup prefix; override to point the drill at a
// scratch object (e.g. `backups/drill-scratch/`) without touching production
// backups — used by the real-data drill so it never risks the nightly retention
// window or production restore semantics.
function objectPrefix(): string {
  return process.env.DRILL_OBJECT_PREFIX ?? 'backups/nightly/'
}

async function latestNightlyKey(): Promise<string> {
  const prefix = objectPrefix()
  const objects = await listR2(prefix)
  if (objects.length === 0) throw new Error(`no backups found in R2 under ${prefix}`)
  return objects.reduce((a, b) => (a.lastModified > b.lastModified ? a : b)).key
}

async function checkRowCounts(drill: Client, source: Client): Promise<void> {
  console.log('\n=== Check 1: row counts (drill vs. current source) ===')
  let anyMismatch = false
  for (const table of DOMAIN_TABLES) {
    const [d, s] = await Promise.all([
      drill.query(`SELECT count(*)::int AS n FROM "${table}"`),
      source.query(`SELECT count(*)::int AS n FROM "${table}"`),
    ])
    const dn = d.rows[0].n as number
    const sn = s.rows[0].n as number
    const flag = dn === sn ? 'OK' : 'MISMATCH'
    if (dn !== sn) anyMismatch = true
    console.log(`  ${table.padEnd(16)} drill=${dn}  source=${sn}  ${flag}`)
  }
  if (anyMismatch) {
    console.log('  NOTE: mismatches may reflect production writes made after the backup was taken.')
  }
}

async function checkSpotSample(drill: Client, source: Client): Promise<void> {
  console.log('\n=== Check 2: spot-check sample people (preferred name + birth event) ===')
  const { rows: people } = await source.query('SELECT id FROM person ORDER BY id LIMIT 3')
  if (people.length === 0) {
    console.log('  0 people to sample (vacuous pass)')
    return
  }
  for (const { id } of people as { id: string }[]) {
    const [sName, dName] = await Promise.all([
      source.query(
        'SELECT given, middle, surname, suffix FROM person_name WHERE person_id=$1 AND is_preferred=true',
        [id],
      ),
      drill.query(
        'SELECT given, middle, surname, suffix FROM person_name WHERE person_id=$1 AND is_preferred=true',
        [id],
      ),
    ])
    const [sBirth, dBirth] = await Promise.all([
      source.query(
        `SELECT date_start, date_end, date_text, date_qualifier, date_precision
         FROM event WHERE subject_type='PERSON' AND subject_id=$1 AND type='BIRTH' AND is_preferred=true`,
        [id],
      ),
      drill.query(
        `SELECT date_start, date_end, date_text, date_qualifier, date_precision
         FROM event WHERE subject_type='PERSON' AND subject_id=$1 AND type='BIRTH' AND is_preferred=true`,
        [id],
      ),
    ])
    const nameMatch = JSON.stringify(sName.rows) === JSON.stringify(dName.rows)
    const birthMatch = JSON.stringify(sBirth.rows) === JSON.stringify(dBirth.rows)
    console.log(`  person ${id}: name=${nameMatch ? 'MATCH' : 'MISMATCH'}  birth=${birthMatch ? 'MATCH' : 'MISMATCH'}`)
    if (!nameMatch || !birthMatch) throw new Error(`spot-check mismatch for person ${id}`)
  }
}

async function checkContactDecrypt(drill: Client, source: Client): Promise<void> {
  console.log('\n=== Check 3: contact decrypt (drill vs. source) ===')
  const { rows: contacts } = await source.query('SELECT id, value_encrypted FROM contact_method LIMIT 1')
  if (contacts.length === 0) {
    console.log('  0 contact rows to verify (vacuous pass)')
    return
  }
  const { id, value_encrypted: sourceEncrypted } = contacts[0] as { id: string; value_encrypted: Buffer }
  const sourcePlain = decryptContactValue(Buffer.from(sourceEncrypted))
  const { rows: drillRows } = await drill.query('SELECT value_encrypted FROM contact_method WHERE id=$1', [id])
  if (drillRows.length === 0) throw new Error(`contact ${id} present in source but missing in drill restore`)
  const drillPlain = decryptContactValue(Buffer.from(drillRows[0].value_encrypted as Buffer))
  const match = sourcePlain === drillPlain
  console.log(`  contact ${id}: ${match ? 'MATCH' : 'MISMATCH'}`)
  if (!match) throw new Error('contact decryption mismatch between source and drill')
}

async function checkMediaKeys(drill: Client): Promise<void> {
  console.log('\n=== Check 4: media.r2_key resolution against bucket ===')
  const { rows: mediaRows } = await drill.query('SELECT r2_key FROM media')
  if (mediaRows.length === 0) {
    console.log('  0 media keys to verify (vacuous pass)')
    return
  }
  for (const { r2_key: r2Key } of mediaRows as { r2_key: string }[]) {
    const found = await listR2(r2Key)
    const ok = found.some((o) => o.key === r2Key)
    console.log(`  ${r2Key}: ${ok ? 'FOUND' : 'MISSING'}`)
    if (!ok) throw new Error(`media r2_key ${r2Key} not found in bucket`)
  }
}

async function checkAppendOnlyGrants(drill: Client): Promise<void> {
  console.log('\n=== Check 5: append-only grants survived the restore ===')
  for (const table of APPEND_ONLY_TABLES) {
    const { rows } = await drill.query(
      `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'app_rw' AND table_schema = 'public' AND table_name = $1`,
      [table],
    )
    const privileges = (rows as { privilege_type: string }[]).map((r) => r.privilege_type)
    const problem = appendOnlyGrantProblem(table, privileges)
    console.log(`  ${table.padEnd(16)} app_rw=[${privileges.sort().join(', ')}]  ${problem ? 'WRONG' : 'OK'}`)
    if (problem) throw new Error(problem)
  }
}

async function main() {
  const start = Date.now()

  const drillUrl = process.env.DRILL_DATABASE_URL
  if (!drillUrl) throw new Error('DRILL_DATABASE_URL is not set')
  if (!process.env.MIGRATIONS_DATABASE_URL) throw new Error('MIGRATIONS_DATABASE_URL is not set')

  console.log('drill: locating latest nightly backup in R2')
  const key = await latestNightlyKey()
  console.log(`drill: latest backup is ${key}`)

  console.log('drill: downloading + decrypting')
  const encrypted = await getFromR2(key)
  const dump = decryptBackup(encrypted)
  console.log(`drill: decrypted dump is ${dump.length} bytes`)

  const tmpDir = mkdtempSync(path.join(tmpdir(), 'restore-drill-'))
  const dumpPath = path.join(tmpDir, 'backup.dump')
  writeFileSync(dumpPath, dump)

  try {
    console.log('drill: pg_restore --clean --if-exists --no-owner')
    const restore = spawnSync(
      'pg_restore',
      ['--clean', '--if-exists', '--no-owner', '--dbname', drillUrl, dumpPath],
      { encoding: 'utf8' },
    )
    if (restore.stdout) process.stdout.write(restore.stdout)
    if (restore.stderr) process.stderr.write(restore.stderr)
    if (restore.status !== 0) {
      // Treat *exactly* the transaction_timeout GUC skew, reported as exactly one
      // ignored error, as non-fatal; anything else still fails the drill. The
      // predicate and the reasoning behind its exactness live in
      // src/lib/backup/restore-errors.ts, where tests can reach them.
      const stderr = restore.stderr ?? ''
      if (!isBenignRestoreError(stderr)) {
        throw new Error(`pg_restore exited ${restore.status}; see output above`)
      }
      console.log(
        'drill: pg_restore reported 1 ignored error — "transaction_timeout" is a PostgreSQL '
        + '17+ session GUC that the source pg_dump (run against a newer server) embeds '
        + 'unconditionally; the drill target is PostgreSQL 16 and does not recognize it. '
        + 'This affects only the restore session, not restored data — treating as non-fatal '
        + 'and continuing to verification.',
      )
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }

  const drill = new Client({ connectionString: drillUrl })
  const source = new Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL })
  await drill.connect()
  await source.connect()
  try {
    await checkRowCounts(drill, source)
    await checkSpotSample(drill, source)
    await checkContactDecrypt(drill, source)
    await checkMediaKeys(drill)
    await checkAppendOnlyGrants(drill)
  } finally {
    await drill.end()
    await source.end()
  }

  const elapsedSeconds = (Date.now() - start) / 1000
  console.log(`\n=== drill complete: elapsed ${elapsedSeconds.toFixed(1)}s ===`)
}

main().catch((e) => {
  console.error('restore drill failed:', e)
  process.exit(1)
})
