import { describe, it, expect } from 'vitest'
import {
  TENANT_ROOT, treePath, activityPath, membersPath, invitesPath, newPersonPath,
  personPath, personDetailsPath, personInvitePath, marriedNamePath,
  addRelativePath, unionPath, chooserPath,
} from '@/lib/paths'

const S = 'test-family'

describe('tenant-scoped paths', () => {
  it('roots every tenant path at /t/<slug>', () => {
    expect(TENANT_ROOT).toBe('/t')
    for (const p of [
      treePath(S), activityPath(S), membersPath(S), invitesPath(S), newPersonPath(S),
      personPath(S, 'p1'), personDetailsPath(S, 'p1'), personInvitePath(S, 'p1'),
      marriedNamePath(S, 'p1'), addRelativePath(S, 'p1', 'child'), unionPath(S, 'u1'),
    ]) {
      expect(p.startsWith(`/t/${S}/`)).toBe(true)
    }
  })

  it('builds each route shape', () => {
    expect(treePath(S)).toBe('/t/test-family/tree')
    expect(activityPath(S)).toBe('/t/test-family/activity')
    expect(membersPath(S)).toBe('/t/test-family/members')
    expect(invitesPath(S)).toBe('/t/test-family/invites')
    expect(newPersonPath(S)).toBe('/t/test-family/person/new')
    expect(personPath(S, 'p1')).toBe('/t/test-family/person/p1')
    expect(personDetailsPath(S, 'p1')).toBe('/t/test-family/person/p1/details')
    expect(personInvitePath(S, 'p1')).toBe('/t/test-family/person/p1/invite')
    expect(unionPath(S, 'u1')).toBe('/t/test-family/union/u1')
    expect(addRelativePath(S, 'p1', 'child')).toBe('/t/test-family/person/p1/add/child')
  })

  it('appends the optional query params callers actually pass', () => {
    expect(personDetailsPath(S, 'p1', 'contacts'))
      .toBe('/t/test-family/person/p1/details?tab=contacts')
    expect(marriedNamePath(S, 'p1', 'sp1'))
      .toBe('/t/test-family/person/p1/married-name?spouse=sp1')
    expect(marriedNamePath(S, 'p1'))
      .toBe('/t/test-family/person/p1/married-name')
  })

  // The chooser is the one authed page with no tenant: it is where a user with
  // zero or many memberships lands. It must NOT gain a slug segment.
  it('keeps the chooser tenant-less', () => {
    expect(chooserPath()).toBe('/app')
  })

  // Ids and slugs reach these from route params and the database. Encoding is
  // not decoration: an un-encoded value is a path-injection into the tenant's
  // own URL space.
  it('encodes every interpolated segment', () => {
    expect(personPath('a b', 'c/d')).toBe('/t/a%20b/person/c%2Fd')
    expect(addRelativePath(S, 'p1', 'a b')).toBe('/t/test-family/person/p1/add/a%20b')
  })
})
