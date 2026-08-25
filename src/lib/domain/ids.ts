// A uuid shape check, not a validation nicety: several pages accept an id
// off the query string (the "?added=" chaining banner, the maiden-name
// workflow's "?spouse="), and person.id is a Postgres uuid column — handing
// it "lolno" makes the driver raise 22P02, which would turn a perfectly
// good page into a 500 for anyone who mistyped the URL. Ill-formed means
// "treat it as absent", the same outcome as an id that resolves to nothing
// once read through a tenant-scoped query. Shape-checking alone never
// proves the id means anything — every caller must still resolve it through
// withTenant() before rendering anything from it.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}
