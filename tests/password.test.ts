import { describe, it, expect, beforeEach } from 'vitest'
import { setPassword, passwordLogin, ValidationError } from '@/lib/auth/current'
import { adminQuery, resetDomainTables } from './helpers/db'

let userId: string
beforeEach(async () => {
  await resetDomainTables()
  await adminQuery('TRUNCATE session, rate_limit_hit CASCADE')
  const r = await adminQuery(
    `INSERT INTO app_user (email, display_name) VALUES ('t@example.com', 'T') RETURNING id`)
  userId = r.rows[0].id
})

describe('optional password (never the front door)', () => {
  it('set then login succeeds; wrong password and unknown email return null identically', async () => {
    await setPassword(userId, 'a-long-password')
    expect((await passwordLogin('t@example.com', 'a-long-password'))?.userId).toBe(userId)
    expect(await passwordLogin('t@example.com', 'wrong-password')).toBeNull()
    expect(await passwordLogin('nobody@example.com', 'whatever-pass')).toBeNull()
  })
  it('rejects short passwords', async () => {
    await expect(setPassword(userId, 'short')).rejects.toThrow(/10/)
  })

  // Without this, a session is enough to mint permanent independent credentials.
  // Anyone who borrows a signed-in browser for a minute — a shared laptop, an
  // unlocked phone — sets a password of their own and keeps access after the
  // session is gone, with the real owner never told and never signed out.
  // Proving the current password is what keeps a session a session.
  it('refuses to replace an existing password without proving the current one', async () => {
    await setPassword(userId, 'the-first-password')

    await expect(setPassword(userId, 'a-brand-new-password')).rejects.toThrow(ValidationError)
    // and the old one still works, i.e. nothing was written
    expect((await passwordLogin('t@example.com', 'the-first-password'))?.userId).toBe(userId)
  })

  it('refuses when the proof is wrong', async () => {
    await setPassword(userId, 'the-first-password')
    await expect(setPassword(userId, 'a-brand-new-password', 'not-the-password'))
      .rejects.toThrow(ValidationError)
    expect((await passwordLogin('t@example.com', 'the-first-password'))?.userId).toBe(userId)
  })

  it('replaces the password when the current one is proved', async () => {
    await setPassword(userId, 'the-first-password')
    await setPassword(userId, 'a-brand-new-password', 'the-first-password')

    expect((await passwordLogin('t@example.com', 'a-brand-new-password'))?.userId).toBe(userId)
    expect(await passwordLogin('t@example.com', 'the-first-password')).toBeNull()
  })

  // The first set is reached from a magic-link or Google session, which already
  // proved control of the address. There is no current password to prove, and
  // demanding one would make the feature unreachable.
  it('needs no proof when there is no password yet', async () => {
    await setPassword(userId, 'the-first-password')
    expect((await passwordLogin('t@example.com', 'the-first-password'))?.userId).toBe(userId)
  })
  it('login with no password set returns null (not an error)', async () => {
    expect(await passwordLogin('t@example.com', 'anything-here')).toBeNull()
  })
})
