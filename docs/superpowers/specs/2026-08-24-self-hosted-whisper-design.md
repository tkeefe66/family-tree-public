# Self-hosted Whisper — replacing the OpenAI transcription dependency

**Date:** 2026-08-24
**Branch:** not yet cut
**Narrows:** `docs/superpowers/specs/2026-08-24-audio-ingest-design.md` §4's transcription choice (OpenAI Whisper API) — everything else in that spec (pipeline, data model, review UI, guardrails) is unchanged. This document replaces only the STT provider.
**Depends on:** Phase 1 of audio ingest, already shipped (`main`, commit `ddf2ff0` and earlier).

## 1. Why

Phase 1 shipped against OpenAI's hosted Whisper API, which needs its own vendor account and per-minute billing. The user asked to avoid that: self-host the Whisper model instead, so transcription has no external API dependency (or cost) beyond the compute this app's own Railway project already pays for.

## 2. Architecture

A new Railway service, `whisper-transcribe`, running a **custom Dockerfile** (the same pattern `backup.Dockerfile` already established for "this service needs something Railway's default image doesn't provide" — see its own header comment): compile `whisper.cpp`, download a quantized **"base"** model at build time (baked into the image, not fetched at runtime — avoids a cold-start network dependency on every deploy, mirrors how `backup.Dockerfile` does its one-time setup in the build stage rather than at container start), and run whisper.cpp's bundled `whisper-server` example, launched with an explicit `--host ::` (its default is `127.0.0.1`, which nothing outside the container could reach — Railway's private network is IPv6-only, the exact trap this repo's own `AGENTS.md` documents for any service reached via `*.railway.internal`) and `--convert` (see the format-support note below).

No public domain on this service. It's reached only over Railway's private network, from `web` — which is also exactly the mitigation whisper-server's own docs call for: it accepts arbitrary file uploads and, with `--convert` on, shells out to `ffmpeg`, and its maintainers explicitly warn against exposing it publicly/unsandboxed. "Private-network-only, no public domain" is that mitigation, not an unrelated networking choice.

```
[web container]
  runIngestPipeline → transcribeAudio(buffer, filename)
        │
        ▼
  POST http://whisper-transcribe.railway.internal:<port>/inference
  multipart: file=<audio>, response_format=verbose_json
        │
        ▼
[whisper-transcribe container — separate Railway service]
  whisper-server --convert --host :: <port>, "base" model baked into the image
  ffmpeg transcodes the upload to 16kHz mono WAV server-side, then whisper.cpp decodes it
```

**Audio format support — verified against whisper.cpp's actual source, and this is the one thing worth designing around carefully.** Without `--convert`, whisper-server's decode path (miniaudio + stb_vorbis) only reads WAV, MP3, FLAC, and Vorbis-in-Ogg — it does **not** decode MP4 containers or Opus audio. That's a real problem for this app specifically: Chrome/Firefox's `MediaRecorder` output is Opus-in-WebM and Safari's is AAC-in-MP4 — i.e. the two most common **live in-browser recordings**, exactly the feature's primary use case, would fail to decode. Only `.wav`/`.mp3` file uploads would work, which is why this is the kind of gap that looks fine in casual testing and breaks the moment someone actually records in a browser.

whisper.cpp already ships the fix: `--convert` runs every upload through `ffmpeg -i <file> -ar 16000 -ac 1 -c:a pcm_s16le <out>.wav` server-side before decoding, regardless of source format — confirmed as the maintainers' own intended production posture (their official reference Dockerfile already installs `ffmpeg`). This means:
- The Dockerfile's **runtime** stage needs `ffmpeg` installed (build stage doesn't need it).
- `transcribeAudio()` itself needs **no preprocessing** — the app's upload path is genuinely unchanged; the transcoding happens entirely server-side inside whisper-transcribe.
- One sharp edge worth a Dockerfile comment: whisper-server checks for `ffmpeg` at startup when `--convert` is set, and calls a clean `exit(0)` (not a crash, not a nonzero exit) if it's missing — a container that "ran fine and stopped" is a confusing thing to debug during a deploy, so the comment should say plainly what an early-clean-exit on this service means.

**The only code change to the already-shipped pipeline is inside `transcribeAudio()` itself** (`src/lib/ingest/transcribe.ts:1-34`). Its signature and return type are unchanged — `Promise<{ text: string; durationSeconds: number }>` — so `pipeline.ts` and everything downstream of it needs zero changes; they only ever depended on this one function's contract, never on which provider sat behind it.

What changes inside the function:
- The `fetch` target moves from `https://api.openai.com/v1/audio/transcriptions` to `http://whisper-transcribe.railway.internal:<port>/inference`.
- The `Authorization: Bearer ${OPENAI_API_KEY}` header is dropped entirely — nothing to authenticate against on a private-network-only internal service.
- `form.append('model', 'whisper-1')` is dropped — the self-hosted server has exactly one model baked in, there's nothing to select.
- `form.append('response_format', 'verbose_json')` stays exactly as it is today — same field name, same required value (plain `json` still returns only `{"text": ...}` on whisper-server too).
- The duration-reading logic (`transcribe.ts:23-32`) **needs no change at all** — verified directly against whisper-server's source: `verbose_json` returns a top-level `duration` field, computed from the actual decoded sample count (true seconds of audio, not an approximation), read exactly the way the current code already reads `data.duration`. The original spec draft flagged this as an open item requiring a segment-timestamp fallback; that fallback isn't needed.
- Bonus, not previously planned: whisper-server exposes `GET /health` → `{"status":"ok"}` once the model is loaded — worth wiring into this service's Railway healthcheck path.

## 3. Cleanup — OpenAI references to remove

`OPENAI_API_KEY` becomes entirely unnecessary once this ships. Remove it from:
- `.env.example:13`
- `docs/QA-audio-ingest.md` — the whole "which key is at fault" troubleshooting passage (lines 75-76, 82, 184, 197) either needs deleting or rewriting to describe the new failure mode (the internal whisper-transcribe service being unreachable/cold, not a bad API key).
- Railway: the `OPENAI_API_KEY` service variable on `web`, once this is live (not before — `main` still runs the OpenAI path until this ships).

## 4. Testing

`tests/ingest-transcribe.test.ts` already mocks `fetch` at the module boundary — no live network call happens in the test today, and that doesn't change. What changes is only the asserted URL (`.../inference` instead of `api.openai.com/...`) and the absence of an `Authorization` header/`model` field. The response shape and the missing-duration hard-failure test both stay as they are — `verbose_json`'s `duration` field behaves identically to what the existing mock already models.

## 5. Error handling

No change needed. If `whisper-transcribe` is unreachable, still cold-starting, or returns an error, `transcribeAudio()` throws the same way an OpenAI failure does today, and `pipeline.ts`'s existing try/catch (already reviewed, already has its own test coverage) routes that straight to `FAILED` — this path doesn't know or care which provider is behind `transcribeAudio()`.

## 6. Deployment

New to this change, on top of audio-ingest Phase 1's existing outstanding ops items:
- Deploy the new `whisper-transcribe` service (custom Dockerfile, no public domain, private networking only, `GET /health` wired as the Railway healthcheck).
- **Size it at ≥1GB RAM, not a bare 512MB hobby default.** The "base" model's own footprint is ~388MB, but whisper-server decodes the *entire* upload into an in-memory PCM buffer before inference — at this app's own 30-minute recording cap, that's roughly another 115MB, plus a concurrent `ffmpeg` subprocess once `--convert` is on. Worst case for a long recording plausibly approaches 500-600MB before general container overhead. (Requests are serialized by the server's own internal lock, so this is a single-request ceiling to size for, not something that multiplies with concurrent recordings — comfortably matching this app's 3-member tenant / 10-recordings-per-day cap.)
- Remove `OPENAI_API_KEY` from `web` once `whisper-transcribe` is confirmed working (§3).
- No new migration, no new app-facing env var on `web` (the internal service URL can be a plain Railway private-domain reference, same pattern `web`'s other internal service references already use — no secret involved).
