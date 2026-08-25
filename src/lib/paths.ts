/** Every tenant-scoped route string in the app.
 *
 *  Nothing outside this file should write a route literal, and
 *  tests/route-literals.test.ts enforces that for the shapes it can see: the
 *  retired bare routes (/tree, /person/…, /app/activity) AND a hand-written
 *  `/t/…` path, which is the same mistake made on the new side of the
 *  migration. What no grep can see is a stale target composed by some other
 *  helper — a private path function assembling its own segments shows the
 *  guard nothing. Read a green run of that file as "no bare literal", never
 *  as "no stale target".
 *
 *  The rule exists because of revalidatePath. A stale `redirect('/tree')`
 *  404s and someone notices in a minute; a stale `revalidatePath('/tree')`
 *  names a route that no longer exists, throws nothing, and leaves the user
 *  looking at pre-write data that is indistinguishable from a failed save.
 *  There were 25 of those before this module existed. */

export const TENANT_ROOT = '/t'

const seg = (v: string) => encodeURIComponent(v)
const root = (slug: string) => `${TENANT_ROOT}/${seg(slug)}`

export const treePath = (slug: string) => `${root(slug)}/tree`
export const activityPath = (slug: string) => `${root(slug)}/activity`
export const membersPath = (slug: string) => `${root(slug)}/members`
export const invitesPath = (slug: string) => `${root(slug)}/invites`
export const newPersonPath = (slug: string) => `${root(slug)}/person/new`

export const personPath = (slug: string, personId: string) =>
  `${root(slug)}/person/${seg(personId)}`

export const personDetailsPath = (slug: string, personId: string, tab?: string) =>
  `${personPath(slug, personId)}/details${tab ? `?tab=${seg(tab)}` : ''}`

export const personInvitePath = (slug: string, personId: string) =>
  `${personPath(slug, personId)}/invite`

export const recordingReviewPath = (slug: string, personId: string, recordingId: string) =>
  `${personPath(slug, personId)}/recordings/${seg(recordingId)}/review`

export const marriedNamePath = (slug: string, personId: string, spouseId?: string) =>
  `${personPath(slug, personId)}/married-name${spouseId ? `?spouse=${seg(spouseId)}` : ''}`

export const addRelativePath = (slug: string, personId: string, relation: string) =>
  `${personPath(slug, personId)}/add/${seg(relation)}`

export const unionPath = (slug: string, unionId: string) =>
  `${root(slug)}/union/${seg(unionId)}`

/** The tenant chooser and zero-membership empty state. Deliberately tenant-less. */
export const chooserPath = () => '/app'

export const adminPath = () => '/admin'
export const adminTenantPath = (tenantId: string) => `/admin/tenants/${seg(tenantId)}`
export const adminUsersPath = () => '/admin/users'
export const adminUserPath = (userId: string) => `/admin/users/${seg(userId)}`
export const adminAuditPath = () => '/admin/audit'
