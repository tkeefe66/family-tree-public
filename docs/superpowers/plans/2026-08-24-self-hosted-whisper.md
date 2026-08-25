# Self-hosted Whisper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. **Tasks 4 and 5 create and mutate live Railway infrastructure — do NOT run their Railway CLI mutation steps without first getting the user's explicit go-ahead in the moment, per this repo's `AGENTS.md` and the user's global CLAUDE.md ("Confirm the target service before the first deploy in a session"). A subagent executing this plan must stop and hand control back to the orchestrating session before those steps, not run them autonomously.**

**Goal:** Replace the OpenAI Whisper API dependency in the already-shipped audio-ingest pipeline with a self-hosted `whisper.cpp` server running as its own Railway service, so transcription has no external vendor dependency.

**Architecture:** A new Railway service (`whisper-transcribe`) builds a custom Dockerfile that compiles `whisper.cpp`, bakes in the "base" ggml model at build time, and runs its bundled `whisper-server` with `--convert` (server-side ffmpeg transcoding of any upload format) and `--host ::` (IPv6 bind, required on Railway's private network). `web`'s `transcribeAudio()` changes its target URL and drops OpenAI-specific auth/fields; its return contract is unchanged, so nothing downstream of it changes.

**Tech Stack:** whisper.cpp (tag `b4938`), Docker multi-stage build, Railway private networking, Node/TypeScript (`src/lib/ingest/transcribe.ts`), vitest.

**Spec:** `docs/superpowers/specs/2026-08-24-self-hosted-whisper-design.md`

## Global Constraints

- `whisper-transcribe` gets **no public domain** — private-network-only, reached from `web` at `http://${{whisper-transcribe.RAILWAY_PRIVATE_DOMAIN}}:8080/inference`. This is a security mitigation (the server shells out to `ffmpeg` on arbitrary uploads when `--convert` is set), not an oversight — see spec §2.
- The server binds `--host ::` (not the default `127.0.0.1`), or nothing outside the container can reach it (per this repo's own documented Railway private-networking trap in `AGENTS.md`).
- `transcribeAudio()`'s signature and return type (`Promise<{ text: string; durationSeconds: number }>`) do not change. Nothing in `pipeline.ts` or downstream changes.
- **Deviation from the spec, decided while writing this plan:** the spec's §6 says "no new app-facing env var on `web`." Working through local-dev/manual-QA reachability (the existing `docs/QA-audio-ingest.md` browser checks run via `npm run dev` on a laptop, which cannot resolve `*.railway.internal` — this repo's own documented trap), a plain env var is the right call after all: `WHISPER_TRANSCRIBE_URL`. On Railway it's set via a private-domain variable reference (not a secret); for local dev it points at a `docker run` of the same Dockerfile. This keeps the endpoint out of source and makes local QA possible again. See Task 3.
- Never `drizzle-kit push`/`introspect`. Not applicable to this plan (no schema change), noted per `AGENTS.md` house rule anyway.
- No new migration in this plan (per spec §6).

---

## Verified against real infra before writing this plan

The Dockerfile below was **actually built and run** during planning (not derived from docs alone), on `--platform linux/amd64` to match Railway's build target (a local build on Apple Silicon's default `linux/arm64` fails outright — a real ARM/gcc NEON fp16 compiler bug, irrelevant to Railway but worth knowing if anyone rebuilds locally on an M-series Mac: always pass `--platform linux/amd64`).

Two real bugs were caught and fixed by actually running it, not by reading whisper.cpp's docs:
1. **`whisper-server` is dynamically linked** against `libwhisper.so`, `libggml*.so` — copying only the binary into the runtime stage produces `error while loading shared libraries` at container start. Fix: copy the whole `build/bin/` directory and set `LD_LIBRARY_PATH`.
2. **The default CPU backend build uses `-march=native`**, baking in the *build* machine's exact instruction set — a SIGILL risk if Railway's build and runtime hosts ever differ in CPU generation. Fix: build with `-DGGML_NATIVE=OFF`, which falls back to a fixed, portable-but-modern baseline (SSE4.2/AVX/AVX2/FMA/BMI2/F16C) present on essentially any cloud x86_64 host.

With both fixes, the container was run locally and round-tripped a real **AAC-in-MP4** file (generated via macOS `say`+`afconvert` — the same container format Safari's `MediaRecorder` produces) through `/inference`, confirming `--convert`'s ffmpeg transcoding path — the one thing the spec calls out as worth designing around carefully — actually works, not just that it's documented to:

```
$ curl -s http://localhost:18080/health
{"status":"ok"}
$ curl -s http://localhost:18080/inference -F file=@test.m4a -F response_format=verbose_json
{"task":"transcribe","language":"english","duration":2.04...,"text":" She loved Bingo on Tuesdays.\n", ...}
```

`duration` came back as the real decoded length (2.04s), confirming the spec's claim that `verbose_json`'s `duration` field needs no special-casing versus OpenAI's.

---

### Task 1: `whisper-transcribe.Dockerfile`

**Files:**
- Create: `whisper-transcribe.Dockerfile`

**Interfaces:**
- Produces: an image whose `CMD` starts `whisper-server` on `0.0.0.0`/`::`:`8080`, exposing `GET /health` → `{"status":"ok"}` and `POST /inference` (multipart `file`, `response_format`) → `verbose_json` with `text` and top-level `duration` (seconds, float). Task 3 depends on this exact contract.

- [ ] **Step 1: Write the Dockerfile**

```dockerfile
# Railway `whisper-transcribe` service: a self-hosted whisper.cpp server,
# replacing the OpenAI Whisper API dependency. Same "this service needs a
# custom Dockerfile, not Railpack" pattern as backup.Dockerfile.
#
# Built and run locally to verify before this was committed — see
# docs/superpowers/plans/2026-08-24-self-hosted-whisper.md for what that
# caught. Two things NOT to "simplify" away if you touch this file:
#
# 1. Runtime stage copies the whole build/bin/ dir, not just the
#    whisper-server binary. whisper-server dynamically links libwhisper.so
#    and libggml*.so — binary-only copies fail at container start with
#    "error while loading shared libraries".
# 2. -DGGML_NATIVE=OFF is required. Without it, ggml's CPU backend builds
#    with -march=native, baking in the BUILD machine's exact instruction
#    set. If Railway's build and runtime hosts ever differ in CPU
#    generation, that binary SIGILLs at runtime. OFF falls back to a fixed
#    SSE4.2/AVX/AVX2/FMA/BMI2/F16C baseline instead — present on
#    essentially any cloud x86_64 host, and still fast.
#
# --convert (below) shells out to the `ffmpeg` CLI via std::system() at
# request time — confirmed by reading whisper.cpp's server.cpp directly,
# not assumed from docs. It has nothing to do with the separate
# WHISPER_COMMON_FFMPEG cmake flag (a different, in-process libav* decode
# path this Dockerfile does NOT use). Without ffmpeg installed in this
# runtime stage, whisper-server checks for it at startup and calls a clean
# exit(0) — not a crash — if it's missing. A container that "ran fine and
# immediately stopped" on this service means: ffmpeg isn't in the image.

FROM debian:bookworm-slim AS build
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake git ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# Pinned to a specific release tag for reproducibility, not a moving branch.
RUN git clone --depth 1 --branch b4938 https://github.com/ggml-org/whisper.cpp.git .

RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF \
    && cmake --build build -j --config Release --target whisper-server

# Baked into the image at build time (not fetched at container start) —
# avoids a cold-start network dependency on every deploy, same reasoning
# backup.Dockerfile applies to its one-time setup.
RUN ./models/download-ggml-model.sh base ./models

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /build/build/bin/ /app/bin/
COPY --from=build /build/models/ggml-base.bin /app/models/ggml-base.bin
ENV LD_LIBRARY_PATH=/app/bin

EXPOSE 8080
CMD ["/app/bin/whisper-server", "--host", "::", "--port", "8080", "--convert", "-m", "/app/models/ggml-base.bin"]
```

- [ ] **Step 2: Build it locally for the platform Railway actually uses**

Run: `docker build --platform linux/amd64 -f whisper-transcribe.Dockerfile -t whisper-transcribe-test .`
Expected: build succeeds (several minutes — compiles whisper.cpp from source). If building on an Apple Silicon Mac and `--platform linux/amd64` is omitted, expect a `target specific option mismatch` compile error in `ggml-cpu` — that's the ARM/gcc bug noted above, not a real bug in this Dockerfile.

- [ ] **Step 3: Run it and verify `/health`**

Run:
```bash
docker run -d --platform linux/amd64 --name whisper-transcribe-test -p 18080:8080 whisper-transcribe-test
sleep 4
curl -s http://localhost:18080/health
```
Expected: `{"status":"ok"}`. If the container exits immediately instead, check `docker logs whisper-transcribe-test` for the "ffmpeg is not found" message described in the Dockerfile's own comment.

- [ ] **Step 4: Verify the `--convert` transcoding path with a non-WAV file**

whisper-server's native decoder (miniaudio) only reads WAV/MP3/FLAC/Ogg-Vorbis directly — it cannot decode Opus-in-WebM (Chrome/Firefox recordings) or AAC-in-MP4 (Safari recordings) without `--convert` doing the transcoding. Verify against a real non-WAV file, not just any file:

```bash
say -o /tmp/whisper-test.aiff "She loved bingo on Tuesdays."
afconvert -f m4af -d aac -b 64000 /tmp/whisper-test.aiff /tmp/whisper-test.m4a
curl -s http://localhost:18080/inference -F file=@/tmp/whisper-test.m4a -F response_format=verbose_json
```
Expected: a JSON body with `"text"` containing "bingo" (transcription is approximate, wording may vary slightly) and a numeric top-level `"duration"` around 2 seconds — not 0, not missing. If `/inference` errors instead, `--convert`'s ffmpeg shell-out is broken.

- [ ] **Step 5: Clean up local test containers/images**

Run: `docker rm -f whisper-transcribe-test && docker rmi whisper-transcribe-test`

- [ ] **Step 6: Commit**

```bash
git add whisper-transcribe.Dockerfile
git commit -m "feat(ingest): whisper-transcribe Dockerfile — self-hosted whisper.cpp server"
```

---

### Task 2: Point `transcribeAudio()` at the self-hosted server

**Files:**
- Modify: `src/lib/ingest/transcribe.ts:1-34`
- Test: `tests/ingest-transcribe.test.ts`

**Interfaces:**
- Consumes: `process.env.WHISPER_TRANSCRIBE_URL` — full URL to the `/inference` endpoint, e.g. `http://whisper-transcribe.railway.internal:8080/inference`.
- Produces: `transcribeAudio(audioBuffer: Buffer, filename: string): Promise<{ text: string; durationSeconds: number }>` — unchanged signature/return type, so `src/lib/ingest/pipeline.ts` needs zero changes.

- [ ] **Step 1: Write the failing tests**

Replace the full contents of `tests/ingest-transcribe.test.ts`:

```typescript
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

  it('throws a clear error if WHISPER_TRANSCRIBE_URL is not configured', async () => {
    vi.stubEnv('WHISPER_TRANSCRIBE_URL', '')
    await expect(transcribeAudio(Buffer.from('x'), 'a.webm')).rejects.toThrow(/WHISPER_TRANSCRIBE_URL/)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/ingest-transcribe.test.ts`
Expected: FAIL — still posts to `https://api.openai.com/...`, still sends an `Authorization` header and `model` field, no `WHISPER_TRANSCRIBE_URL` check exists yet.

- [ ] **Step 3: Rewrite `transcribeAudio()`**

Replace the full contents of `src/lib/ingest/transcribe.ts`:

```typescript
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

  const response = await fetch(url, { method: 'POST', body: form })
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/ingest-transcribe.test.ts`
Expected: PASS, all 5 tests.

- [ ] **Step 5: Run the full suite to confirm nothing downstream broke**

Run: `npx vitest run`
Expected: PASS. `pipeline.ts` and its tests should be untouched by this change — `transcribeAudio()`'s contract didn't change, only its internals.

- [ ] **Step 6: Commit**

```bash
git add src/lib/ingest/transcribe.ts tests/ingest-transcribe.test.ts
git commit -m "feat(ingest): transcribeAudio targets self-hosted whisper-transcribe, not OpenAI"
```

---

### Task 3: Env and docs cleanup

**Files:**
- Modify: `.env.example`
- Modify: `docs/QA-audio-ingest.md`

**Interfaces:**
- Consumes: nothing new. Pure documentation/config, no runtime code.

- [ ] **Step 1: Update `.env.example`**

Current (lines 12-14):
```
# API keys for external services; must also be set as Railway service variables on `web` before Tasks 8/9 code paths can run against production
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
```

Replace with:
```
# API key for external services; must also be set as a Railway service variable on `web` before Tasks 8/9 code paths can run against production
ANTHROPIC_API_KEY=
# Full URL to the self-hosted whisper.cpp server's /inference endpoint (see
# whisper-transcribe.Dockerfile). Not a secret — nothing to authenticate
# against on a private-network-only internal service.
# On Railway (`web` service): a private-domain variable reference,
#   http://${{whisper-transcribe.RAILWAY_PRIVATE_DOMAIN}}:8080/inference
# Locally: run the same Dockerfile yourself —
#   docker build --platform linux/amd64 -f whisper-transcribe.Dockerfile -t whisper-transcribe .
#   docker run -p 8080:8080 whisper-transcribe
# — then point this at http://localhost:8080/inference
WHISPER_TRANSCRIBE_URL=
```

- [ ] **Step 2: Rewrite the OpenAI-specific troubleshooting passages in `docs/QA-audio-ingest.md`**

Replace line 75:
```
- **Transcription requires a valid `OPENAI_API_KEY`.** If the key is unset or wrong, the recording fails at the *transcription* step and shows FAILED almost immediately.
```
with:
```
- **Transcription requires `WHISPER_TRANSCRIBE_URL` to point at a reachable, healthy `whisper-transcribe` service.** If it's unset, unreachable, or the service is still cold-starting (loading the model), the recording fails at the *transcription* step and shows FAILED almost immediately.
```

Replace line 76:
```
- **Extraction requires a valid `ANTHROPIC_API_KEY`, and it is a separate failure.** The pipeline is two provider calls, not one: Whisper transcribes (`OPENAI_API_KEY`), then Claude extracts suggestions (`ANTHROPIC_API_KEY`, `src/lib/ingest/extract.ts`). With `OPENAI_API_KEY` valid but `ANTHROPIC_API_KEY` unset, the recording still reaches FAILED — but only after transcription succeeds, so `recording.transcript` is populated and `recording.status` passed through `EXTRACTING` on the way. Do not read every FAILED recording as a missing `OPENAI_API_KEY`; check whether a transcript landed before concluding which key is at fault.
```
with:
```
- **Extraction requires a valid `ANTHROPIC_API_KEY`, and it is a separate failure.** The pipeline is two calls, not one: whisper-transcribe transcribes (`WHISPER_TRANSCRIBE_URL`), then Claude extracts suggestions (`ANTHROPIC_API_KEY`, `src/lib/ingest/extract.ts`). With transcription working but `ANTHROPIC_API_KEY` unset, the recording still reaches FAILED — but only after transcription succeeds, so `recording.transcript` is populated and `recording.status` passed through `EXTRACTING` on the way. Do not read every FAILED recording as a transcription-service problem; check whether a transcript landed before concluding which stage is at fault.
```

Replace line 82:
```
  - Temporarily setting `OPENAI_API_KEY` to an invalid value (`OPENAI_API_KEY=bad npm run dev`)
```
with:
```
  - Temporarily setting `WHISPER_TRANSCRIBE_URL` to an unreachable value (`WHISPER_TRANSCRIBE_URL=http://localhost:1/inference npm run dev`)
```

Replace the `**Simulate failure: set API key to invalid**` block (lines 178-190):
```
**Simulate failure: set API key to invalid**

Before this check, restart the dev server with a bad API key:

```bash
# Fails at the TRANSCRIPTION step (no transcript is ever written):
OPENAI_API_KEY=sk-invalid npm run dev

# Or fail at the EXTRACTION step instead, one stage later — the transcript
# lands and the recording still ends FAILED. Worth walking both at least once,
# since they look identical in the UI and only the DB tells them apart:
ANTHROPIC_API_KEY= npm run dev
```
```
with:
```
**Simulate failure: point transcription or extraction at nothing**

Before this check, restart the dev server with a broken config:

```bash
# Fails at the TRANSCRIPTION step (no transcript is ever written):
WHISPER_TRANSCRIBE_URL=http://localhost:1/inference npm run dev

# Or fail at the EXTRACTION step instead, one stage later — the transcript
# lands and the recording still ends FAILED. Worth walking both at least once,
# since they look identical in the UI and only the DB tells them apart:
ANTHROPIC_API_KEY= npm run dev
```
```

Replace line 197:
```
| 39 | Stop the dev server and change `OPENAI_API_KEY` back to a valid value. Restart: `npm run dev` | ⬜ Server restarts with valid API key |
```
with:
```
| 39 | Stop the dev server and change `WHISPER_TRANSCRIBE_URL` back to a working value. Restart: `npm run dev` | ⬜ Server restarts pointed at a reachable whisper-transcribe |
```

- [ ] **Step 3: Verify no stray references remain**

Run: `grep -n "OPENAI_API_KEY\|OpenAI\|openai" .env.example docs/QA-audio-ingest.md src/lib/ingest/transcribe.ts tests/ingest-transcribe.test.ts`
Expected: no output.

- [ ] **Step 4: Commit**

```bash
git add .env.example docs/QA-audio-ingest.md
git commit -m "docs(ingest): drop OpenAI references, document WHISPER_TRANSCRIBE_URL"
```

---

### Task 4: Deploy `whisper-transcribe` to Railway

**STOP before running any command in this task that mutates Railway state (`railway add`, `railway environment edit`, `railway up`). Confirm the target project/environment and get the user's explicit go-ahead first — this creates and builds a real cloud service, per this repo's AGENTS.md and the user's standing "confirm the target service before the first deploy in a session" rule. This is not a task a subagent should run unattended.**

**Files:** none (infrastructure only).

**Interfaces:**
- Produces: a running `whisper-transcribe` Railway service, private-network-only, health-checked at `/health`, reachable from `web` at `${{whisper-transcribe.RAILWAY_PRIVATE_DOMAIN}}:8080`. Task 5 depends on this existing and being healthy.

- [ ] **Step 1: Confirm Railway context**

Run: `railway status --json` — confirm this resolves to the family-tree project, and check the target environment (`production` unless told otherwise). Get the user's explicit confirmation of project/environment before proceeding.

- [ ] **Step 2: Create the service**

```bash
railway add --service whisper-transcribe
```

- [ ] **Step 3: Point it at the Dockerfile, no git source**

```bash
railway environment edit --service-config whisper-transcribe build.builder DOCKERFILE
railway environment edit --service-config whisper-transcribe build.dockerfilePath whisper-transcribe.Dockerfile
railway environment edit --service-config whisper-transcribe deploy.healthcheckPath /health
railway environment edit --service-config whisper-transcribe deploy.healthcheckTimeout 300
```

Do **not** run `railway domain` for this service — no public domain, per the spec's security rationale (§2).

Resource sizing: Railway auto-scales CPU/RAM/disk up to a ~32GB ceiling by default and does not expose manual instance sizing via the CLI — the spec's "≥1GB RAM" concern (§6) is satisfied automatically; no explicit sizing action is needed or possible here.

- [ ] **Step 4: Deploy**

```bash
railway up --service whisper-transcribe --detach -m "whisper-transcribe: self-hosted whisper.cpp server, replacing OpenAI"
```

This uploads the local repo as build context, but the Dockerfile doesn't `COPY` anything from it (it clones whisper.cpp directly inside the build stage) — the upload is just slower than strictly necessary, not wrong.

- [ ] **Step 5: Verify it's healthy**

```bash
railway logs --service whisper-transcribe --lines 100 --json
```
Expected: model-load log lines like the ones seen in Task 1's local run, no crash. Then confirm the healthcheck is green:
```bash
railway environment config --json
```
Look for the `whisper-transcribe` service's deployment status.

No commit for this task — it's infrastructure state, not repo state.

---

### Task 5: Wire `web` to `whisper-transcribe`, verify end-to-end, retire `OPENAI_API_KEY`

**STOP before running any mutating step in this task — same reasoning as Task 4. Get explicit confirmation before setting variables on `web` or removing `OPENAI_API_KEY`.**

**Files:** none (infrastructure + manual verification only).

**Interfaces:**
- Consumes: `whisper-transcribe`'s `RAILWAY_PRIVATE_DOMAIN`, healthy per Task 4.

- [ ] **Step 1: Set `WHISPER_TRANSCRIBE_URL` on `web`**

```bash
railway variable set 'WHISPER_TRANSCRIBE_URL=http://${{whisper-transcribe.RAILWAY_PRIVATE_DOMAIN}}:8080/inference' --service web
```

This triggers a redeploy of `web` (variable changes do by default). Confirm the redeploy succeeds:
```bash
railway logs --service web --lines 100 --json
```

- [ ] **Step 2: End-to-end verify with a real recording**

This cannot be verified by curl from a laptop (the service is private-network-only, by design). It has to go through the deployed app: record a short clip for real through the app's UI, and confirm in the DB or app UI that the recording moves `TRANSCRIBING` → `EXTRACTING` → `READY_FOR_REVIEW` (or a legitimate `FAILED` with a *new-shaped* error, not an OpenAI auth error) and that the transcript text is sane. Do this against whichever environment Task 4 targeted — do not treat a `main`-branch push as required first; `web` already has this variable and the new `transcribeAudio()` code only after `main` is pushed (see the broader audio-ingest handoff for the separate, larger "push `main`" decision, which is out of scope for this plan).

- [ ] **Step 3: Remove `OPENAI_API_KEY` from `web`**

Only after Step 2 passes:
```bash
railway variable delete OPENAI_API_KEY --service web
```

- [ ] **Step 4: Final full-suite sanity check**

Run: `npx vitest run`
Expected: PASS — this task made no code changes, so this simply confirms nothing else drifted since Task 3.

No commit for this task — it's infrastructure state, not repo state.
