export type Mail = { to: string; subject: string; text: string; html?: string }

type Transport = (mail: Mail) => Promise<void>

export class MailError extends Error {
  status?: number
  body?: string

  constructor(message: string, opts?: { status?: number; body?: string; cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'MailError'
    this.status = opts?.status
    this.body = opts?.body
  }
}

let testTransport: Transport | null = null

export function setTransportForTests(t: Transport | null): void {
  testTransport = t
}

async function sendViaResend(mail: Mail, apiKey: string): Promise<void> {
  const from = process.env.EMAIL_FROM ?? 'Family Tree <onboarding@resend.dev>'
  let res: Response
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html }),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new MailError(`resend request failed: ${message}`, { cause: err })
  }
  if (!res.ok) {
    const body = await res.text()
    throw new MailError(`Resend API error: ${res.status} ${body}`, { status: res.status, body })
  }
  console.log(`[mail] sent via resend to=${mail.to} subject=${mail.subject}`)
}

async function sendViaConsole(mail: Mail): Promise<void> {
  console.log(`[mail] to=${mail.to} subject=${mail.subject}\n${mail.text}`)
}

export async function sendMail(mail: Mail): Promise<void> {
  if (testTransport) {
    await testTransport(mail)
    return
  }
  const apiKey = process.env.RESEND_API_KEY
  if (apiKey) {
    await sendViaResend(mail, apiKey)
    return
  }
  if (process.env.NODE_ENV === 'production') {
    throw new MailError('RESEND_API_KEY is not set — refusing to log sign-in links in production')
  }
  await sendViaConsole(mail)
}
