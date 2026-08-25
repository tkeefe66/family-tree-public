'use client'

import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { requestUploadUrl, confirmUpload } from './actions'
import { recordingReviewPath } from '@/lib/paths'
import styles from './RecordEntry.module.css'

const MAX_RECORDING_SECONDS = 30 * 60

export function RecordEntry({ slug, personId, isRemoved }: { slug: string; personId: string; isRemoved: boolean }) {
  const [open, setOpen] = useState(false)
  if (isRemoved) return null
  return (
    <>
      <button type="button" className={styles.cta} onClick={() => setOpen(true)}>
        <span className={styles.dot} aria-hidden="true" />
        Record or upload audio about this person
      </button>
      {open && <RecordSheet slug={slug} personId={personId} onClose={() => setOpen(false)} />}
    </>
  )
}

type SheetState = 'idle' | 'recording' | 'uploading' | 'processing' | 'error'

function RecordSheet({ slug, personId, onClose }: { slug: string; personId: string; onClose: () => void }) {
  const [state, setState] = useState<SheetState>('idle')
  const [seconds, setSeconds] = useState(0)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  // Parens around the `||` are load-bearing: `'MediaRecorder' in window` must
  // short-circuit the whole expression in a browser with no MediaRecorder
  // global at all. Without them, `(cond && A) || B` still evaluates B, which
  // references the bare `MediaRecorder` identifier and throws a
  // ReferenceError instead of just being false.
  const [canRecord] = useState(() => typeof window !== 'undefined' && 'MediaRecorder' in window
    && (MediaRecorder.isTypeSupported('audio/webm') || MediaRecorder.isTypeSupported('audio/mp4')))
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const elapsedRef = useRef(0)
  // Set right before a deliberate cancel-stop so the recorder's own `onstop`
  // (fired asynchronously by `.stop()`) knows not to upload what it just
  // captured — distinguishes "the user tapped Stop to finish" (upload) from
  // "the sheet is closing / unmounting mid-recording" (discard). Cleared
  // again once consumed so it never masks a later, real finish.
  const cancelledRef = useRef(false)
  // Guards every setState after an `await` (getUserMedia, the upload chain)
  // against firing once RecordSheet has unmounted — closing the sheet mid
  // permission-prompt or mid-upload is a real path now that close is always
  // reachable, not just a state === 'recording' shortcut.
  const mountedRef = useRef(true)
  const router = useRouter()

  // Belt-and-suspenders cleanup: whatever path unmounts RecordSheet (the
  // scrim, the close button, or anything added later), this guarantees the
  // mic is released and the timer is cleared. handleClose below also calls
  // cancelRecording() directly so the stream drops the instant the user acts,
  // rather than waiting on this effect's teardown — but this is what actually
  // prevents a live mic from surviving an unmount that skips handleClose.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelRecording()
    }
  }, [])

  function cancelRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    const recorder = recorderRef.current
    if (recorder) {
      if (recorder.state !== 'inactive') {
        cancelledRef.current = true
        recorder.stop()
      }
      recorder.stream.getTracks().forEach((t) => t.stop())
      recorderRef.current = null
    }
  }

  function handleClose() {
    // No-op once nothing is recording (idle/uploading/processing/error all
    // have no live stream by this point — stopRecording already released the
    // tracks before uploadBlob ever ran), but always safe to call.
    cancelRecording()
    onClose()
  }

  async function startRecording() {
    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4'
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mountedRef.current) {
        // The sheet closed while the permission prompt was pending — there's
        // no UI left to record into, so release the mic immediately instead
        // of leaving it open with nothing referencing it.
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const recorder = new MediaRecorder(stream, { mimeType })
      chunksRef.current = []
      recorder.ondataavailable = (e) => chunksRef.current.push(e.data)
      recorder.onstop = () => {
        if (cancelledRef.current) {
          cancelledRef.current = false
          return
        }
        uploadBlob(new Blob(chunksRef.current, { type: mimeType }), mimeType)
      }
      recorder.start()
      recorderRef.current = recorder
      setState('recording')
      setSeconds(0)
      elapsedRef.current = 0
      timerRef.current = setInterval(() => {
        elapsedRef.current += 1
        setSeconds(elapsedRef.current)
        if (elapsedRef.current >= MAX_RECORDING_SECONDS) stopRecording()
      }, 1000)
    } catch {
      // Most commonly a denied permission prompt, but also fires for no mic
      // present at all — either way the CTA must not just silently do
      // nothing, and the upload fallback below is still reachable from here.
      if (!mountedRef.current) return
      setErrorMessage('Microphone access was denied — you can still upload a recording instead.')
      setState('error')
    }
  }

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    recorderRef.current?.stop()
    recorderRef.current?.stream.getTracks().forEach((t) => t.stop())
  }

  // Both callers (recorder.onstop and handleFileUpload) invoke this
  // un-awaited, so a THROWN failure here — the network dropping entirely
  // mid-PUT, a server action that never answers — becomes an unhandled
  // rejection and leaves the sheet stuck on "Uploading…"/"Starting to
  // process…" with no way out. Every await below is inside the try for that
  // reason; the catch routes to the same 'error' state the !ok branches use,
  // which is the one state that re-offers both the mic and the file picker.
  // Same shape as ReviewScreen's handleRetry/handleDiscard, mountedRef guard
  // included.
  async function uploadBlob(blob: Blob, contentType: string) {
    setState('uploading')
    try {
      const urlResult = await requestUploadUrl(slug, contentType)
      if (!mountedRef.current) return
      if (!urlResult.ok) {
        setErrorMessage(urlResult.error)
        setState('error')
        return
      }
      const putResponse = await fetch(urlResult.data.uploadUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': contentType } })
      if (!mountedRef.current) return
      if (!putResponse.ok) {
        setErrorMessage('The upload failed — check your connection and try again.')
        setState('error')
        return
      }
      setState('processing')
      const confirmResult = await confirmUpload(slug, personId, urlResult.data.r2Key)
      if (!mountedRef.current) return
      if (!confirmResult.ok) {
        setErrorMessage(confirmResult.error)
        setState('error')
        return
      }
      router.push(recordingReviewPath(slug, personId, confirmResult.data.recordingId))
    } catch {
      if (!mountedRef.current) return
      setErrorMessage('The upload didn’t go through — check your connection and try again.')
      setState('error')
    }
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    // Cleared unconditionally, not just on success — otherwise re-selecting
    // the identical file after a failed upload may not re-fire onChange in
    // some browsers, since the input's value never changed.
    e.target.value = ''
    if (file) uploadBlob(file, file.type || 'audio/mpeg')
  }

  return (
    <div className={styles.scrim} onClick={handleClose}>
      <div className={styles.sheet} onClick={(e) => e.stopPropagation()}>
        <div className={styles.handle} />
        <button type="button" className={styles.closeBtn} onClick={handleClose} aria-label="Close">&times;</button>
        <h3 className={styles.title}>Tell us about this person</h3>
        <p className={styles.subtitle}>
          Put your phone on record and let someone talk — we&rsquo;ll sort it into the right sections for you to review.
        </p>

        {state === 'error' && <p className={styles.error} role="alert">{errorMessage}</p>}

        {(state === 'idle' || state === 'error') && (
          <>
            {canRecord && (
              <div className={styles.micZone}>
                <button type="button" className={styles.micBtn} onClick={startRecording}>Tap to record</button>
              </div>
            )}
            <div className={styles.divider}>or</div>
            <label className={styles.uploadBtn}>
              Upload a recording instead
              <input type="file" accept="audio/*" onChange={handleFileUpload} hidden />
            </label>
          </>
        )}

        {state === 'recording' && (
          <div className={styles.micZone}>
            <button type="button" className={styles.micBtnActive} onClick={stopRecording}>Stop</button>
            <div className={styles.timer}>{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</div>
          </div>
        )}

        {(state === 'uploading' || state === 'processing') && (
          <p className={styles.status}>{state === 'uploading' ? 'Uploading…' : 'Starting to process your recording…'}</p>
        )}
      </div>
    </div>
  )
}
