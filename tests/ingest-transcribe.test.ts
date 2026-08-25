import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { transcribeAudio } from '@/lib/ingest/transcribe'

// The mocked responses below are shaped like whisper-server's real
// verbose_json body (task/language/duration/text/segments) — same shape
// OpenAI's API used, confirmed against whisper.cpp's server.cpp source:
// `duration` is computed from the actual decoded sample count, not an
// approximation, so this mock models the real contract, not a guess.
function verboseJsonBody(overrides: Record<string, unknown> = {}) {
  return {
    task: 'transcribe',
    language: 'english',
    duration: 42.3,
    text: 'She loved bingo on Tuesdays.',
    segments: [{ id: 0, start: 0, end: 42.3, text: 'She loved bingo on Tuesdays.' }],
    ...overrides,
  }
}

describe('transcribeAudio', () => {
  beforeEach(() => vi.stubEnv('WHISPER_TRANSCRIBE_URL', 'http://whisper-transcribe.railway.internal:8080/inference'))
  // vi.restoreAllMocks() does not undo vi.stubEnv — without unstubAllEnvs,
  // the last test's empty-string stub would leak into other test files.
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

  it('posts the audio to the self-hosted whisper server asking for verbose_json, and returns the transcript text and duration', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => verboseJsonBody() }))

    const result = await transcribeAudio(Buffer.from('fake audio bytes'), 'recording.webm')
    expect(result.text).toBe('She loved bingo on Tuesdays.')
    expect(result.durationSeconds).toBe(42)

    expect(fetch).toHaveBeenCalledWith(
      'http://whisper-transcribe.railway.internal:8080/inference',
      expect.objectContaining({ method: 'POST' }),
    )
    // No Authorization header, no `model` field — nothing to authenticate
    // against or select on a private-network-only service with exactly one
    // model baked in. Only response_format is still sent on the wire.
    const call = vi.mocked(fetch).mock.calls[0][1]!
    expect((call.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined()
    const sentForm = call.body as FormData
    expect(sentForm.get('response_format')).toBe('verbose_json')
    expect(sentForm.get('model')).toBeNull()
  })

  it('throws rather than coercing a missing duration to 0', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'She loved bingo on Tuesdays.' }),
    }))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/no recording duration/i)
  })

  it('throws when the duration is present but not a finite number', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => verboseJsonBody({ duration: '42.3' }),
    }))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/no recording duration/i)
  })

  it('throws a plain-language error when the whisper server call fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => 'model loading' }))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/transcription failed/i)
  })

  it('passes an AbortSignal.timeout as the fetch signal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => verboseJsonBody() }))
    await transcribeAudio(Buffer.from('x'), 'a.webm')
    const call = vi.mocked(fetch).mock.calls[0][1]!
    expect(call.signal).toBeInstanceOf(AbortSignal)
  })

  it('throws a distinct, unreachable-service error when fetch itself rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm'))
      .rejects.toThrow(/could not reach the transcription service/i)
  })

  it('throws a distinct timeout error when the fetch rejects with a TimeoutError', async () => {
    const timeoutError = new Error('The operation was aborted due to timeout')
    timeoutError.name = 'TimeoutError'
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeoutError))
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm'))
      .rejects.toThrow(/took too long to respond/i)
  })

  it('throws a clear error if WHISPER_TRANSCRIBE_URL is not configured', async () => {
    vi.stubEnv('WHISPER_TRANSCRIBE_URL', '')
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/WHISPER_TRANSCRIBE_URL/)
  })
})
