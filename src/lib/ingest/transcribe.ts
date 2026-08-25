export async function transcribeAudio(
  audioBuffer: Buffer, filename: string,
): Promise<{ text: string; durationSeconds: number }> {
  const url = process.env.WHISPER_TRANSCRIBE_URL
  if (!url) {
    throw new Error('Transcription failed: WHISPER_TRANSCRIBE_URL is not configured.')
  }

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audioBuffer)]), filename)
  // verbose_json, not json. `json` really does return `{ text }` and nothing
  // else — no `duration` — so reading a duration off it silently yielded 0
  // for every recording, which in turn meant pipeline.ts's 30-minute cap
  // (`durationSeconds > MAX_RECORDING_SECONDS`) could never fire. `text` is
  // identical in both formats; verbose_json just adds the metadata, duration
  // included. whisper-server implements the same response_format contract.
  form.append('response_format', 'verbose_json')

  let response: Response
  try {
    // 20 minutes: generous headroom over whisper.cpp's "base" model on real
    // usage (5-10s QA clips, 10/day rate limit, 30-minute recording cap is a
    // ceiling not an expectation) — bounded so an unreachable or wedged
    // server fails loudly instead of hanging the pipeline indefinitely.
    response = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(20 * 60 * 1000) })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(
        'Transcription failed: the transcription service took too long to respond (20 minute limit).',
        { cause },
      )
    }
    throw new Error(`Transcription failed: could not reach the transcription service at ${url}.`, { cause })
  }
  if (!response.ok) {
    throw new Error(`Transcription failed (${response.status}): ${await response.text()}`)
  }
  const data = await response.json() as { text: string; duration?: unknown }
  // A missing or non-numeric duration is a hard failure, not a silent 0. The
  // 30-minute server-side cap is the ONLY guardrail on an uploaded file (the
  // client-side limit only covers in-browser recording), and coercing an
  // absent duration to 0 is precisely how that cap came to be dead code. If
  // the server's response shape ever drifts again, this fails one recording
  // loudly instead of disabling the guardrail for every recording silently.
  if (typeof data.duration !== 'number' || !Number.isFinite(data.duration)) {
    throw new Error('Transcription failed: the transcription service returned no recording duration.')
  }
  return { text: data.text, durationSeconds: Math.round(data.duration) }
}
