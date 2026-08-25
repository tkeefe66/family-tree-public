import { describe, it, expect, afterEach, vi } from 'vitest'
import { sendMail, setTransportForTests, MailError, type Mail } from '@/lib/email/mailer'

afterEach(() => {
  setTransportForTests(null)
  vi.unstubAllEnvs()
})

describe('mailer', () => {
  it('uses the injected test transport', async () => {
    const sent: Mail[] = []
    setTransportForTests(async (m) => { sent.push(m) })
    await sendMail({ to: 'a@b.c', subject: 's', text: 'hello' })
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('a@b.c')
  })

  it('falls back to console transport without RESEND_API_KEY (no throw)', async () => {
    delete process.env.RESEND_API_KEY
    await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).resolves.toBeUndefined()
  })

  it('refuses to fall back to console in production when RESEND_API_KEY is unset', async () => {
    delete process.env.RESEND_API_KEY
    vi.stubEnv('NODE_ENV', 'production')
    await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).rejects.toThrow(MailError)
    await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).rejects.toThrow(
      /RESEND_API_KEY is not set/,
    )
  })

  it('resend transport surfaces API errors actionably', async () => {
    process.env.RESEND_API_KEY = 'test-key'
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('{"message":"invalid from"}', { status: 422 })) as typeof fetch
    try {
      await expect(sendMail({ to: 'a@b.c', subject: 's', text: 'x' })).rejects.toThrow(/422.*invalid from/s)
    } finally {
      globalThis.fetch = origFetch
      delete process.env.RESEND_API_KEY
    }
  })

  it('resend transport exposes structured status/body on MailError', async () => {
    process.env.RESEND_API_KEY = 'test-key'
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('{"message":"invalid from"}', { status: 422 })) as typeof fetch
    try {
      const err = await sendMail({ to: 'a@b.c', subject: 's', text: 'x' }).catch((e) => e)
      expect(err).toBeInstanceOf(MailError)
      expect((err as MailError).status).toBe(422)
      expect((err as MailError).body).toContain('invalid from')
    } finally {
      globalThis.fetch = origFetch
      delete process.env.RESEND_API_KEY
    }
  })

  it('wraps fetch network failures as MailError with cause', async () => {
    process.env.RESEND_API_KEY = 'test-key'
    const origFetch = globalThis.fetch
    const networkError = new Error('ENOTFOUND api.resend.com')
    globalThis.fetch = (async () => { throw networkError }) as typeof fetch
    try {
      const err = await sendMail({ to: 'a@b.c', subject: 's', text: 'x' }).catch((e) => e)
      expect(err).toBeInstanceOf(MailError)
      expect((err as MailError).cause).toBe(networkError)
      expect((err as Error).message).toMatch(/ENOTFOUND/)
    } finally {
      globalThis.fetch = origFetch
      delete process.env.RESEND_API_KEY
    }
  })
})
