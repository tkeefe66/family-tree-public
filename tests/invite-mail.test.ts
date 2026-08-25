// tests/invite-mail.test.ts
import { describe, it, expect } from 'vitest'
import { inviteEmail } from '@/lib/email/invite-mail'

describe('inviteEmail', () => {
  it('escapes HTML-significant characters in the html body but not in text', () => {
    const { text, html } = inviteEmail({
      link: 'https://example.com/invite/accept?token=abc123',
      tenantName: 'Sullivan',
      inviterName: `Bob</p><p><a href="https://evil.example">Verify your account</a><p>`,
      personName: `Joe "Trouble" O'Brien <script>`,
    })

    // The raw markup must never survive into the html branch...
    expect(html).not.toContain('<a href="https://evil.example">')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;/p&gt;&lt;p&gt;&lt;a href=&quot;https://evil.example&quot;&gt;')
    expect(html).toContain('Joe &quot;Trouble&quot; O&#39;Brien &lt;script&gt;')

    // ...but the plain-text branch has no markup to inject into, so it's untouched.
    expect(text).toContain(`Bob</p><p><a href="https://evil.example">Verify your account</a><p>`)
    expect(text).toContain(`Joe "Trouble" O'Brien <script>`)
  })

  it('leaves an ordinary name unescaped-looking in both branches', () => {
    const { text, html } = inviteEmail({
      link: 'https://example.com/invite/accept?token=abc123',
      tenantName: 'Sullivan',
      inviterName: 'Mary Sullivan',
      personName: 'Joseph',
    })
    expect(text).toContain('Mary Sullivan added you to the Sullivan family tree as Joseph.')
    expect(html).toContain('Mary Sullivan added you to the Sullivan family tree as <strong>Joseph</strong>.')
  })

  // Found in the phase-1c live gate: the real tenant is named "Keefe Family",
  // so appending "family tree" produced "the Keefe Family family tree" in a
  // message going to relatives. Tenant names ending in "Family" are the norm
  // for this app, not an edge case.
  it('does not stutter when the tenant name already ends in Family', () => {
    const { text, html, subject } = inviteEmail({
      link: 'https://example.com/invite/accept?token=abc123',
      tenantName: 'Keefe Family',
      inviterName: 'Tom Keefe',
      personName: 'Gate Testperson',
    })
    for (const body of [text, html, subject]) {
      expect(body).not.toMatch(/Family family/i)
    }
    expect(text).toContain('Tom Keefe added you to the Keefe Family tree as Gate Testperson.')
    expect(subject).toBe('Tom Keefe invited you to the Keefe Family tree')
  })

  it('still reads naturally when the tenant name does not end in Family', () => {
    const { text } = inviteEmail({
      link: 'https://example.com/invite/accept?token=abc123',
      tenantName: 'Sullivan',
      inviterName: 'Mary',
      personName: 'Joseph',
    })
    expect(text).toContain('Mary added you to the Sullivan family tree as Joseph.')
  })
})
