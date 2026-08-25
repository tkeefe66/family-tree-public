'use client'

import { useState, type FormEvent } from 'react'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import styles from '../authed.module.css'

type Status = 'idle' | 'submitting' | 'success' | 'error'

export function SetPasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const [password, setPasswordValue] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setStatus('submitting')
    setError(null)
    try {
      const res = await fetch('/api/auth/password/set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hasPassword ? { password, currentPassword } : { password }),
      })
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (res.ok) {
        setStatus('success')
        setPasswordValue('')
        setCurrentPassword('')
        return
      }
      setError(body?.error ?? 'Something went wrong. Please try again.')
      setStatus('error')
    } catch {
      setError('Something went wrong. Please try again.')
      setStatus('error')
    }
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit}>
      {/* Only when replacing. Asking for a current password that does not exist
          would make first-time setup impossible — the server applies the same
          rule, and it is the server's copy that enforces anything. */}
      {hasPassword && (
        <Field label="Current password">
          <input
            name="currentPassword"
            type="password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={styles.monoInput}
          />
        </Field>
      )}
      <Field label={hasPassword ? 'New password' : 'Set a password'}>
        <input
          name="password"
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPasswordValue(e.target.value)}
          className={styles.monoInput}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={status === 'submitting'}>
        {status === 'submitting' ? 'Saving…' : hasPassword ? 'Change password' : 'Set password'}
      </Button>
      {status === 'success' && (
        <p className={styles.success}>
          Password updated. Any other devices signed in to this account have been signed out.
        </p>
      )}
      {error && <p className={styles.error}>{error}</p>}
    </form>
  )
}
