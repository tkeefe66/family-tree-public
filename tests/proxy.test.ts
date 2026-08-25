import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from '@/proxy'

const ORIGINAL = process.env.BASE_URL

// Why this exists: the service answers on both web-production-ec45b.up.railway.app
// and family-tree.tomkeefe.ai, but redirectUri()/magic links are built from a
// single BASE_URL. Starting OAuth on the non-canonical host set ft_oauth_state as
// a host-only cookie there, then sent Google a callback on the OTHER host — where
// that cookie does not exist — so every Google sign-in died on "oauth state
// mismatch or missing". One canonical origin is what makes the cookie jar single.
describe('proxy (canonical host redirect)', () => {
  beforeEach(() => { process.env.BASE_URL = 'https://family-tree.tomkeefe.ai' })
  afterEach(() => { process.env.BASE_URL = ORIGINAL })

  // Every real HTTP request carries a Host header, and that — not the URL the
  // Request was constructed from — is what identifies the host to the proxy.
  // Constructing without it would test a request shape that cannot occur.
  const req = (url: string) =>
    new NextRequest(new Request(url, { headers: { host: new URL(url).host } }))

  it('redirects a non-canonical host to the canonical one, preserving path and query', () => {
    const res = proxy(req('https://web-production-ec45b.up.railway.app/person/abc?tab=history'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://family-tree.tomkeefe.ai/person/abc?tab=history')
  })

  it('passes the canonical host through untouched', () => {
    const res = proxy(req('https://family-tree.tomkeefe.ai/app'))
    expect(res.headers.get('location')).toBeNull()
  })

  it('redirects the OAuth callback too — that is the path the bug lands on', () => {
    const res = proxy(req('https://web-production-ec45b.up.railway.app/api/auth/google/callback?code=x&state=y'))
    expect(res.headers.get('location'))
      .toBe('https://family-tree.tomkeefe.ai/api/auth/google/callback?code=x&state=y')
  })

  it('does nothing when BASE_URL is unset — dev and tests must not redirect', () => {
    delete process.env.BASE_URL
    const res = proxy(req('http://localhost:3000/app'))
    expect(res.headers.get('location')).toBeNull()
  })

  it('does nothing when BASE_URL is not a parseable URL', () => {
    process.env.BASE_URL = 'not a url'
    const res = proxy(req('https://anything.example.com/app'))
    expect(res.headers.get('location')).toBeNull()
  })

  // Regression: behind Railway the app is reached at family-tree.tomkeefe.ai but
  // SERVED on localhost:8080, and request.nextUrl.host reports the bind address,
  // not the public hostname (verified against the production build: nextUrl.host
  // = "localhost:3006" while the Host header said family-tree.tomkeefe.ai). Any
  // implementation comparing nextUrl.host therefore never matches the canonical
  // host, so every request — including ones already on it — redirects to itself:
  // an infinite loop that takes the whole site down.
  //
  // The tests above cannot catch this, because building a NextRequest from a URL
  // sets nextUrl.host to whatever the test asked for. The host must come from the
  // forwarding headers, so these drive it that way.
  const proxied = (host: string, path = '/app', forwarded?: string) =>
    proxy(new NextRequest(new Request(`http://localhost:8080${path}`, {
      headers: forwarded
        ? { host, 'x-forwarded-host': forwarded }
        : { host },
    })))

  it('passes through when the FORWARDED host is canonical, though it is served on localhost', () => {
    const res = proxied('family-tree.tomkeefe.ai')
    expect(res.headers.get('location')).toBeNull()
  })

  it('redirects when the forwarded host is the non-canonical one', () => {
    const res = proxied('web-production-ec45b.up.railway.app', '/person/abc?tab=history')
    expect(res.headers.get('location')).toBe('https://family-tree.tomkeefe.ai/person/abc?tab=history')
  })

  it('prefers x-forwarded-host over host — Railway sets both', () => {
    const res = proxied('localhost:8080', '/app', 'family-tree.tomkeefe.ai')
    expect(res.headers.get('location')).toBeNull()
  })

  it('redirects when neither header names the canonical host', () => {
    const res = proxied('localhost:8080')
    expect(res.headers.get('location')).toBe('https://family-tree.tomkeefe.ai/app')
  })
})
