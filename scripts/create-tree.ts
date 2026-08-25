import 'dotenv/config'
import { Pool } from 'pg'
import { assertValidSlug, SlugError } from '../src/lib/domain/tenant-slug'
import { createTenantWithCurator } from '../src/lib/tenants/create'

/**
 * Creates a tree and its first curator. This IS the onboarding story for this
 * version of the app — there is no in-app tenant creation, deliberately (see
 * docs/superpowers/specs/2026-08-14-multi-tree-small-version-design.md).
 *
 *   npx tsx scripts/create-tree.ts --name "O'Brien Family" --slug obrien-family \
 *     --owner-email someone@example.com [--owner-name "Máire O'Brien"]
 *
 * Idempotent: re-running with the same slug updates the name, so it is safe
 * to re-run after a typo in --name. It does not create a second membership
 * row, but it does force the role back to CURATOR every time — see the
 * comment on the membership INSERT in src/lib/tenants/create.ts for the
 * accepted risk that carries (a silent undo of an out-of-band demotion).
 *
 * Was scripts/seed-keefe.ts, which hardcoded one family's name, slug and the
 * owner's email address.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function main() {
  const ownerUrl = process.env.MIGRATIONS_DATABASE_URL
  if (!ownerUrl) throw new Error('create-tree: MIGRATIONS_DATABASE_URL is not set')

  const name = arg('name')
  const rawSlug = arg('slug')
  // No hardcoded fallback address any more. This script used to default to the
  // repo owner's personal email, which was fine while it created exactly one
  // known tree and is a footgun now that it creates anyone's.
  const ownerEmail = arg('owner-email') ?? process.env.SEED_OWNER_EMAIL

  if (!name || !rawSlug || !ownerEmail) {
    throw new Error(
      'create-tree: --name, --slug and --owner-email are all required '
      + '(--owner-email may come from SEED_OWNER_EMAIL instead).',
    )
  }

  // Before touching the database. The slug becomes a permanent backup object key
  // — backups/weekly/<stamp>/<slug>.ged in scripts/backup-nightly.ts — so an
  // unvalidated one is a path into the bucket, not merely an ugly name.
  const slug = assertValidSlug(rawSlug)
  const ownerName = arg('owner-name') ?? ownerEmail.split('@')[0]

  const pool = new Pool({ connectionString: ownerUrl })

  try {
    // The user comes first so the tenant can record who created it. Stays here
    // rather than moving into createTenantWithCurator: this script creates the
    // first user out of band as the owner role, while the in-app action always
    // has a signed-in one. The shared module owns the part that must not drift
    // — tenant, then membership, before any person.
    const userRes = await pool.query(
      `INSERT INTO app_user (email, display_name) VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name
       RETURNING id`,
      [ownerEmail.trim().toLowerCase(), ownerName],
    )
    const userId = userRes.rows[0].id as string

    const { tenantId } = await createTenantWithCurator(
      pool, { name, slug, curatorUserId: userId }, 'adopt')

    console.log(`tenant: ${tenantId} (${slug}) — "${name}"`)
    console.log(`curator: ${userId} (${ownerEmail})`)
    console.log('next: that curator signs in and adds themselves as the first person')
  } finally {
    await pool.end()
  }
}

main().catch((e) => {
  // A bad slug is an operator typo, not a stack trace worth reading.
  if (e instanceof SlugError) {
    console.error(`create-tree: ${e.message}`)
    process.exit(1)
  }
  console.error(e)
  process.exit(1)
})
