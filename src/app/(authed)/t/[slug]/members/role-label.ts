/** The one place a membership_role enum becomes something a person reads.
 *
 *  This exists because of D1 in docs/DEFERRALS-single-user.md: the members
 *  table rendered `{m.role}` — the raw enum — with no explanation anywhere in
 *  the app, so a MEMBER had no way to learn what their role does or does not
 *  permit. The honest answer is "everything except member administration and
 *  Activity", and this is that answer written down.
 *
 *  WORDING ONLY. The 2026-08-17 decision accepted the authority posture
 *  (D14/D22/D23/D24) as intended; nothing here narrows a permission, and
 *  actions/person.ts and actions/family.ts still contain no role checks. If
 *  that ever changes, these strings change with it — they are the promise the
 *  code has to keep.
 *
 *  Total Records rather than switches, same idiom as ./../invites/status-label.ts:
 *  a third role added to the enum fails at tsc here instead of rendering
 *  `undefined` into the table. */
export type MembershipRole = 'CURATOR' | 'MEMBER'

export const MEMBERSHIP_ROLE_LABEL: Record<MembershipRole, string> = {
  CURATOR: 'Curator',
  MEMBER: 'Member',
}

export const MEMBERSHIP_ROLE_BLURB: Record<MembershipRole, string> = {
  MEMBER: 'Can view and edit the tree, and invite others.',
  CURATOR: 'Can view and edit the tree and invite others, plus manage members and undo changes.',
}
