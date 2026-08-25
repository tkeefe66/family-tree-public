import { assertValidSlug } from '@/lib/domain/tenant-slug'

/** The narrowest thing both callers can supply.
 *
 *  `pg.Pool`, `pg.PoolClient` and the `pool` exported from @/lib/db/client all
 *  satisfy it as-is. Deliberately NOT drizzle's `db`: the script runs as the
 *  owner over MIGRATIONS_DATABASE_URL and has no drizzle handle, and taking a
 *  port here is what lets one implementation serve both connections instead of
 *  two implementations that drift. It is also why this file imports no db
 *  client and therefore needs no DB_CLIENT_ALLOWLIST entry. */
export type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

/** What to do when tenant.slug is already taken.
 *
 *  'raise' lets the 23505 out so the caller can derive the next suffix and try
 *  again — the unique index is the authority, and a pre-check is a race
 *  (two identical names submitted at once both read "free"). 'adopt' is
 *  scripts/create-tree.ts's documented idempotence: re-running with the same
 *  slug fixes a typo in --name. It does not touch the membership row count,
 *  but it does force the role back to CURATOR on every call — see the
 *  membership INSERT below for what that costs. */
export type SlugConflict = 'raise' | 'adopt'

export type CreatedTenant = { tenantId: string; slug: string }

/** A `Queryable` that can also hand out a DEDICATED connection.
 *
 *  `pg.Pool` and the pool exported from @/lib/db/client satisfy this;
 *  `pg.PoolClient` does not, and that is exactly the discrimination the
 *  transaction below needs. Issuing `BEGIN` as a bare `pool.query` would be
 *  worse than no transaction at all: a Pool hands each query whatever
 *  connection is free, so the BEGIN, the two INSERTs and the COMMIT could land
 *  on four different sessions — producing autocommitted writes plus a warning
 *  about COMMIT with no transaction in progress, and looking correct in a
 *  green test. The transaction has to own one connection for its whole life. */
type Poolish = Queryable & {
  connect(): Promise<Queryable & { release(): void }>
}

function canConnect(exec: Queryable): exec is Poolish {
  return typeof (exec as Partial<Poolish>).connect === 'function'
}

/** Both rows, or neither.
 *
 *  These two statements were unwrapped until 2026-08-18, and the failure
 *  between them is not hypothetical: `membership.user_id` carries an FK to
 *  `app_user`, so a curator id that does not exist fails the SECOND statement
 *  after the first has committed. The residue is permanent and out of all
 *  proportion to the cause — the app role holds no DELETE grant on `tenant`,
 *  so nothing in the app can clean it up; the orphan still matches
 *  `tenant WHERE created_by = $1`, so it burns one of the creator's three
 *  quota slots; and it holds its slug against `tenant_slug_unique` forever, so
 *  that name can never be used again by anyone.
 *
 *  When the caller already owns a transaction (a bare `PoolClient`), this runs
 *  its statements inline and lets that caller decide the boundary — nesting a
 *  second BEGIN would silently do nothing and a COMMIT here would end a
 *  transaction this function did not start. */
export async function createTenantWithCurator(
  exec: Queryable,
  input: { name: string; slug: string; curatorUserId: string },
  onSlugConflict: SlugConflict = 'raise',
): Promise<CreatedTenant> {
  if (!canConnect(exec)) return writeTenantAndCurator(exec, input, onSlugConflict)

  const client = await exec.connect()
  try {
    await client.query('BEGIN')
    const created = await writeTenantAndCurator(client, input, onSlugConflict)
    await client.query('COMMIT')
    return created
  } catch (err) {
    // Swallowed deliberately: if ROLLBACK itself fails the connection is
    // already broken, and releasing it discards the transaction anyway. The
    // original error is the one worth propagating — replacing it here would
    // hide a slug conflict from _isSlugConflict and turn a retryable 23505
    // into a hard failure.
    try { await client.query('ROLLBACK') } catch { /* see above */ }
    throw err
  } finally {
    client.release()
  }
}

async function writeTenantAndCurator(
  exec: Queryable,
  input: { name: string; slug: string; curatorUserId: string },
  onSlugConflict: SlugConflict,
): Promise<CreatedTenant> {
  // Before touching the database, always. The slug becomes a permanent backup
  // object key — backups/weekly/<stamp>/<slug>.ged in scripts/backup-nightly.ts
  // — so an unvalidated one is a path into the bucket, not merely an ugly name,
  // and a row written first cannot be un-written (no DELETE grant).
  const slug = assertValidSlug(input.slug)

  // The caller supplies the user id, so tenant.created_by can be written — a
  // column that has existed since phase 0 and is null on every production row.
  // The user row is the caller's job because the two callers get it from
  // different places: the script upserts one out of band as the owner, the
  // action already has a signed-in user.
  const conflict = onSlugConflict === 'adopt'
    ? 'ON CONFLICT (slug) DO UPDATE SET name = excluded.name'
    : ''
  const tenantRes = await exec.query(
    `INSERT INTO tenant (name, slug, created_by) VALUES ($1, $2, $3)
     ${conflict}
     RETURNING id`,
    [input.name, slug, input.curatorUserId],
  )
  const tenantId = (tenantRes.rows[0] as { id: string }).id

  // CURATOR, and BEFORE any person exists. _createPerson's self-link runs
  // `UPDATE membership SET linked_person_id = …` with no rowCount check, so a
  // person created before this row links to nobody and reports success. This
  // function therefore creates no person at all, ever: the curator adds
  // themselves through the ordinary /person/new flow once the tree exists.
  //
  // `DO UPDATE SET role = excluded.role` re-asserts CURATOR on every call —
  // deliberate, since it is what makes the ops script's 'adopt' path
  // idempotent after a name typo. Accepted risk, not a bug: it means a script
  // re-run silently undoes an out-of-band demotion (someone hand-edited this
  // curator to MEMBER) with no check and no log. Unreachable from the 'raise'
  // path the app uses — a slug conflict throws in the tenant INSERT above,
  // before this statement runs.
  await exec.query(
    `INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'CURATOR')
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = excluded.role`,
    [tenantId, input.curatorUserId],
  )

  return { tenantId, slug }
}
