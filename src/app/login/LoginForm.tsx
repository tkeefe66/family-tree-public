'use client'

import { useState, type FormEvent } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import styles from './login.module.css'

type Status = 'idle' | 'sending' | 'sent' | 'error'

export function LoginForm() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<Status>('idle')

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setStatus('sending')
    try {
      const res = await fetch('/api/auth/magic/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      if (!res.ok) {
        setStatus('error')
        return
      }
      setStatus('sent')
    } catch {
      setStatus('error')
    }
  }

  if (status === 'sent') {
    return <p className={styles.sent}>Check your email for a sign-in link.</p>
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit}>
      <Field label="Email">
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={status === 'sending'}>
        {status === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
      </Button>
      {status === 'error' && (
        <p className={styles.error}>Something went wrong. Please try again.</p>
      )}
    </form>
  )
}
