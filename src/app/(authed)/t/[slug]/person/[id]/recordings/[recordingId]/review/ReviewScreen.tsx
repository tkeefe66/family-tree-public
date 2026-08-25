'use client'

import { useState, useEffect, useRef, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Field } from '@/app/ui/Field'
import { Button } from '@/app/ui/Button'
import { resolve, retry, discard } from './actions'
import { personDetailsPath } from '@/lib/paths'
import styles from './review.module.css'

type Suggestion = {
  id: string; targetKind: 'STORY' | 'CONTACT'; status: 'PENDING' | 'ACCEPTED' | 'REJECTED'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'; payload: Record<string, unknown>
}
type Recording = { id: string; status: string; errorMessage: string | null }

export function ReviewScreen({
  slug, personId, recording, suggestions,
}: { slug: string; personId: string; recording: Recording; suggestions: Suggestion[] }) {
  if (recording.status === 'UPLOADED' || recording.status === 'TRANSCRIBING' || recording.status === 'EXTRACTING') {
    return <ProcessingState slug={slug} personId={personId} recordingId={recording.id} />
  }

  if (recording.status === 'FAILED') {
    return <FailedState slug={slug} personId={personId} recordingId={recording.id} errorMessage={recording.errorMessage} />
  }

  if (suggestions.length === 0) {
    return <p className={styles.empty}>Nothing usable was found in this recording.</p>
  }

  const pending = suggestions.filter((s) => s.status === 'PENDING').length
  return (
    <div className={styles.review}>
      <p className={styles.summary}>{suggestions.length} things found — {suggestions.length - pending} reviewed, {pending} left.</p>
      {suggestions.map((s) => (
        <SuggestionCard key={s.id} slug={slug} personId={personId} recordingId={recording.id} suggestion={s} />
      ))}
    </div>
  )
}

function ProcessingState({ recordingId }: { slug: string; personId: string; recordingId: string }) {
  // Polls by re-navigating to the same server-rendered route every few
  // seconds — this app has no websocket infrastructure anywhere, and a
  // full page re-fetch is consistent with that.
  //
  // router.refresh() re-renders this component IN PLACE — same fiber, same
  // position/key in the tree — rather than unmounting/remounting it, as long
  // as the recording is still processing after the refresh (ReviewScreen
  // keeps rendering <ProcessingState .../> at the same spot). That means
  // this effect's dependency array ([router, recordingId]) never changes
  // across polls, so the effect itself only ever RUNS once. If the next
  // timeout were scheduled by relying on the effect re-firing, polling would
  // silently stop after the first 4-second tick — a stuck "Processing…"
  // screen that looks alive but never checks again. Scheduling the next
  // timeout from inside the previous timeout's own callback (a
  // self-rescheduling loop, all within this one effect invocation) is what
  // keeps it polling every 4s regardless of whether React reuses the fiber.
  //
  // `cancelled` covers both real unmount (status leaves the processing set,
  // so ReviewScreen swaps this out for FailedState/the suggestion list) and
  // the in-flight tick when that happens — clearTimeout alone isn't enough
  // because a tick whose timer already fired (router.refresh() call already
  // queued as a microtask/effect) could otherwise still call scheduleNext()
  // after teardown.
  const router = useRouter()
  useEffect(() => {
    let cancelled = false
    let timeoutId: ReturnType<typeof setTimeout>

    function scheduleNext() {
      timeoutId = setTimeout(() => {
        if (cancelled) return
        router.refresh()
        scheduleNext()
      }, 4000)
    }
    scheduleNext()

    return () => {
      cancelled = true
      clearTimeout(timeoutId)
    }
  }, [router, recordingId])
  return <p className={styles.status}>Processing your recording…</p>
}

function FailedState({
  slug, personId, recordingId, errorMessage,
}: { slug: string; personId: string; recordingId: string; errorMessage: string | null }) {
  const [pending, startTransition] = useTransition()
  const [activeAction, setActiveAction] = useState<'retry' | 'discard' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const router = useRouter()

  // Guards every setState scheduled after an `await` against firing once
  // this component has unmounted — the same pattern RecordEntry.tsx uses
  // for its own post-await setState calls. Reachable here because a
  // successful discard navigates away (unmounting this component) while a
  // retry/discard's server round trip is still the async boundary that can
  // outlive a component that closed or navigated in the meantime.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  function handleRetry() {
    setActionError(null)
    setActiveAction('retry')
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof retry>>
      try {
        result = await retry(slug, personId, recordingId)
      } catch {
        if (mountedRef.current) setActionError('Retry failed — check your connection and try again.')
        return
      }
      if (!mountedRef.current) return
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      router.refresh()
    })
  }

  function handleDiscard() {
    setActionError(null)
    setActiveAction('discard')
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof discard>>
      try {
        result = await discard(slug, personId, recordingId)
      } catch {
        if (mountedRef.current) setActionError('Discard failed — check your connection and try again.')
        return
      }
      // Only navigate away on confirmed success — an unconditional push
      // here would make a failed discard look like it worked.
      if (!result.ok) {
        if (mountedRef.current) setActionError(result.error)
        return
      }
      router.push(personDetailsPath(slug, personId))
    })
  }

  return (
    <div className={styles.failed}>
      <p role="alert">{errorMessage ?? 'Something went wrong processing this recording.'}</p>
      {actionError && <p className={styles.actionError} role="alert">{actionError}</p>}
      <div className={styles.failedActions}>
        <Button type="button" variant="primary" size="inline" disabled={pending} onClick={handleRetry}>
          {pending && activeAction === 'retry' ? 'Retrying…' : 'Retry'}
        </Button>
        <Button type="button" variant="danger" size="inline" disabled={pending} onClick={handleDiscard}>
          {pending && activeAction === 'discard' ? 'Discarding…' : 'Discard'}
        </Button>
      </div>
    </div>
  )
}

function SuggestionCard({
  slug, personId, recordingId, suggestion,
}: { slug: string; personId: string; recordingId: string; suggestion: Suggestion }) {
  const [editing, setEditing] = useState(false)
  const [pending, startTransition] = useTransition()
  const [actionError, setActionError] = useState<string | null>(null)
  const router = useRouter()

  // Same rationale as FailedState's mountedRef: a card's resolve() call can
  // still be in flight if the page navigates away mid-transition.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (suggestion.status !== 'PENDING') {
    return (
      <div className={`${styles.card} ${styles.resolved}`}>
        <SuggestionSummary suggestion={suggestion} />
        <span className={suggestion.status === 'ACCEPTED' ? styles.acceptedTag : styles.rejectedTag}>
          {suggestion.status === 'ACCEPTED' ? '✓ Accepted' : '✕ Rejected'}
        </span>
      </div>
    )
  }

  function act(decision: 'accept' | 'reject', editedPayload?: Record<string, unknown>) {
    setActionError(null)
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof resolve>>
      try {
        result = await resolve(slug, personId, recordingId, { suggestionId: suggestion.id, decision, editedPayload })
      } catch {
        // Network/transport failure — the transition promise rejecting here
        // would otherwise become an unhandled rejection and leave the card
        // silently re-enabled with no indication anything went wrong. The
        // `editing` form (if open) is left exactly as the user left it, so
        // nothing they typed is lost.
        if (mountedRef.current) setActionError('That didn’t go through — check your connection and try again.')
        return
      }
      if (!mountedRef.current) return
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className={styles.card}>
      {!editing && <SuggestionSummary suggestion={suggestion} />}
      {editing && (
        <SuggestionEditForm
          suggestion={suggestion}
          pending={pending}
          onSave={(p) => act('accept', p)}
          onCancel={() => setEditing(false)}
        />
      )}
      {actionError && <p className={styles.actionError} role="alert">{actionError}</p>}
      {!editing && (
        <div className={styles.actions}>
          <Button type="button" variant="primary" size="inline" disabled={pending} onClick={() => act('accept')}>Accept</Button>
          <Button type="button" variant="quiet" size="inline" disabled={pending} onClick={() => setEditing(true)}>Edit</Button>
          <Button type="button" variant="danger" size="inline" disabled={pending} onClick={() => act('reject')}>Reject</Button>
        </div>
      )}
    </div>
  )
}

function SuggestionSummary({ suggestion }: { suggestion: Suggestion }) {
  if (suggestion.targetKind === 'STORY') {
    const p = suggestion.payload as { prompt: string; bodyText: string }
    return <p className={styles.value}>{p.bodyText}</p>
  }
  const p = suggestion.payload as { type: string; rawValue: string }
  return <p className={styles.value}>{p.type}: {p.rawValue}</p>
}

function SuggestionEditForm({
  suggestion, pending, onSave, onCancel,
}: {
  suggestion: Suggestion; pending: boolean
  onSave: (payload: Record<string, unknown>) => void; onCancel: () => void
}) {
  const isStory = suggestion.targetKind === 'STORY'
  const storyPayload = suggestion.payload as { title: string | null; bodyText: string; aboutYear: number | null; isUncertain: boolean; prompt: string }
  const contactPayload = suggestion.payload as { type: string; rawValue: string; visibility: string }
  const [bodyText, setBodyText] = useState(isStory ? storyPayload.bodyText : '')
  const [rawValue, setRawValue] = useState(!isStory ? contactPayload.rawValue : '')

  return (
    <div className={styles.editBody}>
      {isStory ? (
        <Field label="Story">
          <textarea value={bodyText} onChange={(e) => setBodyText(e.target.value)} rows={4} />
        </Field>
      ) : (
        <Field label="Value">
          <input value={rawValue} onChange={(e) => setRawValue(e.target.value)} type="text" />
        </Field>
      )}
      <div className={styles.actions}>
        <Button
          type="button"
          variant="primary"
          size="inline"
          disabled={pending}
          onClick={() => onSave(isStory ? { ...storyPayload, bodyText } : { ...contactPayload, rawValue })}
        >
          {pending ? 'Saving…' : 'Save & accept'}
        </Button>
        <Button type="button" variant="quiet" size="inline" disabled={pending} onClick={onCancel}>Cancel edit</Button>
      </div>
    </div>
  )
}
