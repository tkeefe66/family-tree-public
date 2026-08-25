'use client'

import { useEffect, useRef } from 'react'

/** Runs `onSettled` the moment a Server Action finishes — the point at which
 * React 19 has reset the form.
 *
 * The reset restores every control to its `value` / `checked` **attribute**,
 * which still holds the server's original render. React does not re-write a
 * controlled field whose props are unchanged between renders, because from its
 * point of view nothing changed, so the DOM keeps the reset value while React
 * state keeps the user's choice and the two drift apart.
 *
 * For a `<select>` that is a display bug. For a **radio group it is a data
 * bug**, because radios post whatever the DOM says: the add-relative form's
 * "Which family?" picker snapped back to the first union after a refused save
 * and filed the child under the wrong parents on the next submit, while the
 * labels below still described the family the user had chosen. See
 * `docs/FOLLOWUPS-union-editing.md`.
 *
 * The hook deliberately does not know what a control is. It only answers "the
 * action just settled" and hands back control, because the repair differs per
 * control type — `.value` for a select, `.checked` across a radio group — and
 * baking that in would make the hook guess.
 *
 * Detecting completion through a pending true→false transition follows the
 * idiom already in `AddFactForm`, which uses the same `wasPending` ref to bump
 * a remount key on success. This is its complement: instead of clearing a form
 * after a successful save, re-assert state after any completion.
 *
 * `onSettled` is held in a ref so callers can pass an inline closure over
 * current state without the effect re-running on every render — only the
 * pending transition may fire it. */
export function useAfterActionSettles(pending: boolean, onSettled: () => void): void {
  const wasPending = useRef(false)
  const latest = useRef(onSettled)

  useEffect(() => {
    latest.current = onSettled
  })

  useEffect(() => {
    const justSettled = wasPending.current && !pending
    wasPending.current = pending
    if (justSettled) latest.current()
  }, [pending])
}
