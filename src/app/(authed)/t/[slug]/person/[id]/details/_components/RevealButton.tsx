'use client'

import { useState, useTransition } from 'react'
import { Button } from '@/app/ui/Button'
import { submitRevealContact } from './actions'
import formStyles from '../../../../../../authed.module.css'

// The revealed value lives in this component's state and nowhere else — it
// is never put in a URL, an <a href>, or router.push. The tab shell
// navigates by ?tab=, and a plaintext contact value in a query string would
// reach browser history and the Railway HTTP logs.
//
// "Hide" drops `value` back to null instead of just toggling its display, so
// pressing "Show" again is a fresh, logged reveal — another
// submitRevealContact -> revealContactAction -> contact_access row — not a
// replay of a cached one. The audit trail should say when the value was
// actually looked at again.
//
// A failed reveal only sets `error`; `value` stays null, so the mask keeps
// showing and the button (still reading "Show …") can be pressed again —
// that retry path is what "revealing again after a failure must be
// possible" requires. `revealContactAction` returns one message for both
// "refused" and "does not exist", and that message is rendered verbatim
// here, unexamined — nothing in this component may say anything that would
// distinguish the two cases for the viewer reading it.
export function RevealButton({ slug, contactId, label, masked }: {
  slug: string
  contactId: string
  label: string
  masked: string
}) {
  const [value, setValue] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function reveal() {
    setError(null)
    startTransition(async () => {
      const result = await submitRevealContact(slug, { contactId })
      if (!result.ok) {
        setError(result.error)
        return
      }
      setValue(result.data.value)
    })
  }

  return (
    <>
      <span>{value ?? masked}</span>
      {/* Tier 3 (32px) — named explicitly in turn 4a's control guide as a row
          action ("Show email"): it sits beside the masked value inside a
          contact row, never a screen's primary next step. */}
      {value === null ? (
        <Button type="button" variant="quiet" size="row" onClick={reveal} disabled={pending}>
          {pending ? 'Revealing…' : `Show ${label.toLowerCase()}`}
        </Button>
      ) : (
        <Button type="button" variant="quiet" size="row" onClick={() => setValue(null)}>
          Hide
        </Button>
      )}
      {error && (
        <span className={formStyles.error} role="alert">{error}</span>
      )}
    </>
  )
}
