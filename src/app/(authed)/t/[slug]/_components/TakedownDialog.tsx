'use client'

import {
  useActionState, useEffect, useState, useTransition, type FormEvent,
} from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/app/ui/Button'
import { Field } from '@/app/ui/Field'
import { FieldRow } from '@/app/ui/FieldRow'
import { personDetailsPath } from '@/lib/paths'
import { VERIFICATION_METHOD_OPTIONS, VERIFICATION_METHOD_LABEL } from '../person/labels'
import {
  submitRemovePerson, submitTakedown, submitRetractTakedown,
  type DetailsFormState,
} from '../person/[id]/details/_components/actions'
import type { Takedown } from '@/lib/db/repos'
import formStyles from '../../../authed.module.css'
import styles from './TakedownDialog.module.css'

const initialState: DetailsFormState = { error: null }

const VERIFICATION_REF_MAX = 100

type Reason = 'duplicate' | 'takedown'

// The one modal both DangerZone mount sites open. Two reasons live behind it
// (Task 10, Step 2), and only a CURATOR is ever offered the second one — a
// MEMBER never sees the radio group at all, so `reason` simply never leaves
// 'duplicate' for them.
//
//  - "A duplicate, or a mistake" -> submitRemovePerson, unchanged: the
//    ordinary soft delete, undoable from Activity by a CURATOR.
//  - "They asked to be removed" -> submitTakedown: collects requestedAt and
//    verificationMethod (both required) plus an optional verificationRef,
//    then suppresses this person's contacts and revokes any account access
//    on top of the ordinary soft delete. Never reversible from Activity —
//    only Retract (the details page's takedown banner) undoes it, and only
//    a curator can do that either.
//
// Never "erased" or "deleted forever" anywhere in this copy: both paths are
// suppression, not destruction.
export function TakedownDialog({
  slug, personId, displayName, role, onClose,
}: {
  /** The tree this island writes into — a client component has no route
   *  params of its own, so the page that renders DangerZone hands it down. */
  slug: string
  personId: string
  displayName: string
  role: 'CURATOR' | 'MEMBER'
  onClose: () => void
}) {
  const [reason, setReason] = useState<Reason>('duplicate')
  const [dupState, dupAction, dupPending] = useActionState(submitRemovePerson.bind(null, slug), initialState)

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const router = useRouter()
  const [takedownPending, startTransition] = useTransition()
  const [takedownError, setTakedownError] = useState<string | null>(null)

  function handleTakedownSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setTakedownError(null)
    const formData = new FormData(e.currentTarget)
    const requestedAt = String(formData.get('requestedAt') ?? '')
    const verificationMethod = String(formData.get('verificationMethod') ?? '') as Takedown['verificationMethod']
    const verificationRef = String(formData.get('verificationRef') ?? '').trim()

    if (!requestedAt) {
      setTakedownError('When they asked is required.')
      return
    }
    if (!VERIFICATION_METHOD_OPTIONS.includes(verificationMethod)) {
      setTakedownError('Choose how this was verified.')
      return
    }
    // Mirrors the database's own 100-character limit on verification_ref
    // (schema.ts) as the input's maxLength too, so the curator finds out
    // before submitting — this check is a second line of defense against a
    // pasted value that skipped the maxLength (e.g. a browser autofill).
    if (verificationRef.length > VERIFICATION_REF_MAX) {
      setTakedownError(`That reference is too long — ${VERIFICATION_REF_MAX} characters max.`)
      return
    }

    startTransition(async () => {
      const result = await submitTakedown(slug, {
        personId,
        requestedAt,
        verificationMethod,
        verificationRef: verificationRef || undefined,
      })
      if (!result.ok) {
        setTakedownError(result.error)
        return
      }
      // Not a redirect() in the action itself (Step 0) — the cascade always
      // revalidates in place so the note survives even when this dialog's own
      // page (the focus/tree page, whose data is gone the moment the person
      // it's about is suppressed) cannot usefully re-render around it. This
      // client-side push always lands the curator on the one page that can:
      // getPersonBundleForDetails (Task 8) never gates on liveness, so the
      // details page renders the takedown banner instead of 404ing.
      //
      // The note travels as a query param rather than component state
      // because nothing guarantees this component is still mounted by the
      // time it would render it — the note text is a short, non-identifying
      // status message (e.g. "You still have curator access."), not a secret
      // like RevealButton's decrypted contact value, so putting it in the URL
      // carries none of that component's reason to avoid doing so.
      const note = result.data.note
      const target = note
        ? `${personDetailsPath(slug, personId)}?note=${encodeURIComponent(note)}`
        : personDetailsPath(slug, personId)
      router.push(target)
    })
  }

  return (
    // role="presentation": the overlay itself carries no semantics, only a
    // click target for "cancel by clicking outside". The dialog's own
    // semantics are on the panel below.
    <div className={styles.overlay} role="presentation" onClick={onClose}>
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="takedown-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="takedown-dialog-title" className={styles.title}>
          Remove {displayName}
        </h2>

        {role === 'CURATOR' && (
          <fieldset className={styles.reasons}>
            <legend className={styles.legend}>Why is this person being removed?</legend>
            <label className={styles.radioRow}>
              <input
                type="radio"
                name="reason"
                value="duplicate"
                checked={reason === 'duplicate'}
                onChange={() => setReason('duplicate')}
              />
              A duplicate, or a mistake
            </label>
            <label className={styles.radioRow}>
              <input
                type="radio"
                name="reason"
                value="takedown"
                checked={reason === 'takedown'}
                onChange={() => setReason('takedown')}
              />
              They asked to be removed
            </label>
          </fieldset>
        )}

        {reason === 'duplicate' && (
          <>
            {/* Role-aware, because undo became CURATOR-only on 2026-08-18 (D2)
                and this sentence did not follow it. It promised every reader
                "this can be undone from Activity afterward" — false for a
                MEMBER twice over: activity/page.tsx:57 notFound()s them off
                the page, and _undoRevision (undo.ts:664) refuses them anyway.
                A member was told they could reverse a removal they cannot.

                Found by the QA walk on 2026-08-19, not by a test — there is no
                component harness. DangerZone.tsx:12-13 already carried the
                CORRECT statement as a code comment; Task 10 corrected the
                comment and left the rendered copy saying the old thing, which
                is why every review passed it. */}
            <p className={styles.body}>
              Hides {displayName} from the tree. Nothing is deleted — {role === 'CURATOR'
                ? 'this can be undone from Activity afterward.'
                : 'a curator can undo this from Activity afterward.'}
            </p>
            <form action={dupAction} className={formStyles.form}>
              <input type="hidden" name="personId" value={personId} />
              <div className={styles.actions}>
                <Button type="button" variant="quiet" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" variant="danger" disabled={dupPending}>
                  {dupPending ? 'Removing…' : 'Remove this person'}
                </Button>
              </div>
              {dupState.error && (
                <p className={formStyles.error} role="alert">
                  {dupState.error}
                </p>
              )}
            </form>
          </>
        )}

        {reason === 'takedown' && role === 'CURATOR' && (
          <>
            {/* FINAL REVIEW: same correction as the details page's banner, and
                for the same reason — "stories" read as "everything they wrote",
                which is not what happens. A memory they left on ANOTHER
                relative's page stays there with the byline masked. Said before
                the curator commits, not only after.

                OWNER FIX, 2026-08-18: that byline mask only ever fired for a
                self-takedown until now — it keyed on a membership row the
                cascade deletes — so "with no name attached" was not true of
                the case a curator most often faces, taking down a MEMBER. It
                is true in both cases now, and the account sentence spells out
                the rest of what the mask covers, before the curator commits
                rather than after. Still no "erased" or "deleted forever":
                every path here is suppression, and retraction reverses it. */}
            <p className={styles.body}>
              Suppresses {displayName}&rsquo;s name, facts, contact details and the stories
              about them from every member. If they hold an account here, its name is masked
              too, beside any invite they sent and on any memory they left. Anything they
              wrote about someone else stays on that relative&rsquo;s page, with no name
              attached. Nothing is deleted — a curator can retract this
              later from {displayName}&rsquo;s page.
            </p>
            <form onSubmit={handleTakedownSubmit} className={formStyles.form}>
              <FieldRow>
                <Field label="When did they ask?">
                  <input type="date" name="requestedAt" required max={new Date().toISOString().slice(0, 10)} />
                </Field>
                <Field label="How was this verified?">
                  <select name="verificationMethod" required defaultValue="">
                    <option value="" disabled>
                      Choose one
                    </option>
                    {VERIFICATION_METHOD_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {VERIFICATION_METHOD_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </Field>
              </FieldRow>
              <Field
                label="Reference (optional)"
                hint="A reference to where the request is recorded — a ticket number, a message id, a date. Not a description."
              >
                <input type="text" name="verificationRef" maxLength={VERIFICATION_REF_MAX} />
              </Field>
              <div className={styles.actions}>
                <Button type="button" variant="quiet" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" variant="danger" disabled={takedownPending}>
                  {takedownPending ? 'Removing…' : 'Remove at their request'}
                </Button>
              </div>
              {takedownError && (
                <p className={formStyles.error} role="alert">
                  {takedownError}
                </p>
              )}
            </form>
          </>
        )}
      </div>
    </div>
  )
}

// The details page's takedown banner control (Task 10, Step 4) — replaces
// the UndoButton a live takedown used to show there. Undo would refuse it
// anyway (Task 6: undo is blocked for a revision under a live takedown), and
// a button that can only fail is its own defect, so this calls the dedicated
// retract action instead. A plain useActionState form, unlike TakedownDialog
// above: retraction takes no fields beyond the id already on the page, and it
// always runs on the details page it is rendered from, which never 404s
// under a live takedown — so there is nowhere else it needs to send the
// curator afterward, and nothing extra to report back.
export function RetractControl({ slug, personId }: { slug: string; personId: string }) {
  const [state, formAction, pending] = useActionState(submitRetractTakedown.bind(null, slug), initialState)

  return (
    <form action={formAction} className={styles.retractForm}>
      <input type="hidden" name="personId" value={personId} />
      <Button type="submit" variant="quiet" disabled={pending}>
        {pending ? 'Retracting…' : 'Retract — restore this person'}
      </Button>
      {state.error && (
        <p className={formStyles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
