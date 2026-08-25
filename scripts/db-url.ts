import { createHash } from 'node:crypto'

// Every checkout of this repo shares one Postgres, and .env.test is committed,
// so by default two worktrees run their suites against the same
// familytree_test. That is not a lock-contention problem, it is a data
// problem: each suite's resetDomainTables TRUNCATE succeeds and deletes the
// other suite's fixtures mid-test. It surfaces as FK violations on tenant
// ("Key is not present in table \"tenant\""), `Please sign in again`, and
// timeouts — all of which read like application bugs and are none of them.
// bootstrap's catalog writes collide too, as `tuple concurrently updated`.
//
// Giving each checkout its own database removes the sharing outright, rather
// than serializing agents behind one another.
export function testDbName(root: string = process.cwd()): string {
  const suffix =
    process.env.TEST_DB_SUFFIX ?? createHash('sha256').update(root).digest('hex').slice(0, 8)
  return `familytree_test_${suffix}`
}

export function withDatabase(url: string, dbName: string): string {
  const u = new URL(url)
  u.pathname = `/${dbName}`
  return u.toString()
}
