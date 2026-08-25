import { describe, it, expect } from 'vitest'
import { clientIp, clientIpFromHeaders } from '@/lib/auth/client-ip'

// The rule these pin: key the limiter on the RIGHTMOST forwarded-for entry.
// Every hop left of that is client-supplied and forgeable, so keying on the
// first entry would let an attacker mint a fresh bucket per request by adding
// one header — a rate limiter that is trivially reset is not a rate limiter.
//
// clientIpFromHeaders exists because Server Components have headers(), not a
// Request. Both exports must apply the same rule, or the invite-accept page and
// the auth routes would disagree about who a caller is.
describe('clientIpFromHeaders', () => {
  it('takes the rightmost hop, not the client-supplied first one', () => {
    const h = new Headers({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' })
    expect(clientIpFromHeaders(h)).toBe('3.3.3.3')
  })

  it('handles a single hop', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9')
  })

  // Not exempt: a caller that omits the header is limited under 'noip' rather
  // than skipping the check.
  it('returns noip when the header is absent', () => {
    expect(clientIpFromHeaders(new Headers())).toBe('noip')
  })

  it('returns noip when the header is present but empty', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': ' , ' }))).toBe('noip')
  })
})

describe('clientIp', () => {
  it('applies the same rule as clientIpFromHeaders', () => {
    const req = new Request('https://example.test/', {
      headers: { 'x-forwarded-for': '1.1.1.1, 3.3.3.3' },
    })
    expect(clientIp(req)).toBe('3.3.3.3')
    expect(clientIp(req)).toBe(clientIpFromHeaders(req.headers))
  })
})
