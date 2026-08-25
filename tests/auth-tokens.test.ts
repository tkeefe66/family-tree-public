import { describe, it, expect } from 'vitest'
import { generateToken, hashToken, hashPassword, verifyPassword } from '@/lib/auth/tokens'

describe('tokens', () => {
  it('generates url-safe tokens whose hash matches hashToken', () => {
    const { token, hash } = generateToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/)
    expect(hash).toBe(hashToken(token))
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
  it('two tokens differ', () => {
    expect(generateToken().token).not.toBe(generateToken().token)
  })
})

describe('passwords', () => {
  it('round-trips and rejects wrong password', () => {
    const stored = hashPassword('correct horse')
    expect(stored.startsWith('scrypt:1:')).toBe(true)
    expect(verifyPassword('correct horse', stored)).toBe(true)
    expect(verifyPassword('wrong', stored)).toBe(false)
  })
  it('same password hashes differently (salt)', () => {
    expect(hashPassword('x')).not.toBe(hashPassword('x'))
  })
  it('malformed stored value returns false, never throws', () => {
    expect(verifyPassword('x', 'garbage')).toBe(false)
    expect(verifyPassword('x', '')).toBe(false)
  })
})
