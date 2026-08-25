import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export class AuthTokenError extends Error {
  status?: number
  body?: string

  constructor(message: string, opts?: { status?: number; body?: string; cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'AuthTokenError'
    this.status = opts?.status
    this.body = opts?.body
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 }

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, SCRYPT.keylen, SCRYPT)
  return `scrypt:1:${salt.toString('base64')}:${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, version, saltB64, hashB64] = stored.split(':')
    if (scheme !== 'scrypt' || version !== '1' || !saltB64 || !hashB64) return false
    const expected = Buffer.from(hashB64, 'base64')
    const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT)
    return expected.length > 0 && timingSafeEqual(actual, expected)
  } catch (err) {
    console.error('verifyPassword: unexpected error', err)
    return false
  }
}
