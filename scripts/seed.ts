import 'dotenv/config'
import { seedSullivanFixture } from '../src/lib/fixtures/sullivan'
import { pool } from '../src/lib/db/client'

// Fixture data only, localhost/test only — refuses to run against anything
// else so a stray `DATABASE_URL` (e.g. inherited from `railway run`) can't
// insert a fake tenant into production. Same fence as import-keefe.ts's
// --wipe: check the host, not NODE_ENV, since NODE_ENV is easy to forget to
// set and the host is what actually decides where the write lands.
const raw = process.env.DATABASE_URL
if (!raw) throw new Error('seed: no DATABASE_URL set')
const host = new URL(raw).hostname
if (host !== 'localhost' && host !== '127.0.0.1') {
  throw new Error(
    `seed: refuses to run against host "${host}". This seeds a fake tenant, `
    + 'which must never land in production. Run it with a local DATABASE_URL.',
  )
}

seedSullivanFixture()
  .then((refs) => { console.log(`seeded tenant ${refs.tenantId}: ${Object.keys(refs.people).length} people`) })
  .finally(() => pool.end())
