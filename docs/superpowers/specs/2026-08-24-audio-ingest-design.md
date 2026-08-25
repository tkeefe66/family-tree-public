# Audio ingest — record, transcribe, extract, review

**Date:** 2026-08-24
**Branch:** not yet cut
**Scope:** this document specs the full pipeline (capture → store → transcribe
→ extract → human review → commit) end to end, across every tab a person's
record has. **Implementation is phased** — see §9. Phase 1, the target for the
first implementation plan drawn from this spec, covers Personality, Stories,
and Contacts on a person who already exists. Phase 2 (structured Info-tab
extraction, and voice-driven new-person creation) is designed here at the same
fidelity but deliberately not scheduled yet.
**Depends on:** nothing that hasn't shipped. Touches no code from an
in-flight spec.

## 1. Problem

Recording a relative's memory today means typing it into `MemoryForm` by hand
— realistic for a short answer, unrealistic for "put your phone on record and
let Aunt Carol talk for twenty minutes." The `story` table already has
`audioR2Key`/`transcript` columns (`src/lib/db/schema.ts:301-302`) that no
code path has ever written — `StoryCreate`/`StoryPatch`
(`src/lib/db/repos/stories.ts:10-13`) explicitly omit both, and
`MemoriesPanel.tsx:23-27` carries a comment ("Playback is a later project...
a recording is announced and its transcript carries the content") that reads
as scaffolding for exactly this feature, never finished. This spec finishes
it, and extends the same idea to Contacts and — later — the structured Info
tab.

## 2. Architecture & pipeline

```
[Phone/Desktop browser]
   record (MediaRecorder) or upload a file, inside a bottom sheet over
   the person's page — see §5
        │
        ▼
  Server Action: mint a presigned R2 PUT URL
        │
        ▼
  Browser PUTs the audio blob DIRECTLY to R2 (never through the app server —
  Next's default Server Action payload cap is 1MB; a multi-minute recording
  is tens of MB)
        │
        ▼
  Server Action: confirm the object landed, then in ONE synchronous step:
        │  - create the `source` row (type=ORAL) up front, not inside the
        │    retryable background task below — this is what makes the
        │    background task safely retryable (see idempotency note in §7)
        │  - insert `recording` row: status=UPLOADED, sourceId set
        │  - kick off a detached background task in the same container,
        │    return immediately
        ▼
  [Background task — same long-running Node container, NOT serverless.
   Every step wrapped in try/catch that unconditionally sets status=FAILED
   on error, so one bad recording can never crash the whole process via an
   unhandled rejection.]
   1. status=TRANSCRIBING → call the STT provider (Whisper API — one REST
      call, no streaming) → transcript text, duration
   2. status=EXTRACTING → one call to Claude Opus 5, structured output,
      strict:true, schema built from the DB enums → a list of proposed
      suggestions (§4)
   3. in ONE transaction: write every `ingest_suggestion` row (PENDING),
      set status=READY_FOR_REVIEW. Zero suggestions extracted is a valid
      outcome, not a failure — the UI says so plainly.
        │
        ▼
  Review screen (polls recording.status; shows a spinner while processing)
   Field-by-field cards, grouped by tab. Accept → commit through the
   EXISTING repo for that field type (nameRepo / eventRepo / storyRepo /
   contactRepo / personRepo) — the pipeline never writes a domain table
   directly. sourceId = the recording's ORAL source, actor = the reviewing
   member, reason = "audio-ingest:<recordingId>". Edit → same, with the
   reviewer's corrected values. Reject → suggestion marked REJECTED, never
   written.
```

**The background task must not use the normal Server Action context.**
`runInTenant`/`requireMemberAction` (`src/lib/actions/context.ts`) require
`cookies()`, which a detached async closure doesn't have. The task calls
`withTenant(tenantId, ...)` (`src/lib/db/tenant.ts:7`) directly, with the
tenant id captured in closure before the originating action returns, and
writes through the repos directly rather than through the action layer.
**Never** import the ungated `db` handle from `src/lib/db/client.ts` for
"convenience" here — that's the exact silent-zero-rows RLS trap this
codebase's own comments warn against.

**Nothing about this survives a container restart on its own, and `web`
autodeploys on every push to `main` — routine, not an edge case.** A recording
mid-processing during a deploy is a normal occurrence this design has to
handle, not an outage. §7 covers the sweep that catches it.

## 3. Data model

Two new tables. Not reusing the existing dormant `media` table
(`src/lib/db/schema.ts`) — it's shaped for photo face-tagging (`exif`,
`boundingBox`), not a transcription pipeline; forcing reuse would bolt
unrelated columns onto it for no shared behavior.

```
recording
  id, tenantId, personId (subject), createdBy (actor — the uploader)
  audioR2Key, durationSeconds
  sourceId → source (type=ORAL, citation e.g. "Audio recording, 2026-08-24")
  status: UPLOADED | TRANSCRIBING | EXTRACTING | READY_FOR_REVIEW | FAILED
  transcript, errorMessage (nullable)
  createdAt, updatedAt   -- the sweep's staleness check reads updatedAt

ingest_suggestion
  id, tenantId, recordingId → recording
  targetKind: NAME | EVENT | STORY | CONTACT | PERSON_FIELD
  proposedPayload (jsonb, immutable — exactly what the LLM proposed, shaped
                   like the matching Add-form's own fields)
  resolvedPayload (jsonb, nullable — set only if the reviewer edited before
                   accepting; null means "committed exactly as proposed")
  confidence: HIGH | MEDIUM | LOW (the LLM's own self-rating — a triage
              badge in review only, never drives auto-commit; distinct from
              `status`, which tracks human review, not extraction quality)
  status: PENDING | ACCEPTED | REJECTED
  resolvedBy, resolvedAt (nullable)
```

**Every suggestion is a proposed ADDITION.** Accept always calls
`Repo.add()`, never `Repo.update()`, even if the recording sounds like a
correction ("actually she was born in 1928, not 1930") — v1 proposes that as
a new, competing record, exactly like the app already supports two
disagreeing birth-date assertions side by side today. Matching an existing
row well enough to safely overwrite it is ambiguity this design does not
resolve inside an LLM extraction step; the reviewer can separately edit the
record afterward through the existing inline forms.

**Provenance is uneven across `targetKind`, and each kind needs its own
fix:**
- **STORY** (Phase 1): finally wires up `story.audioR2Key`/`.transcript`.
  Requires widening `StoryCreate` (currently omits both,
  `src/lib/db/repos/stories.ts:10-13`) to accept them — a small existing-code
  change, not a schema change. One recording's `audioR2Key` can be copied
  onto several `story` rows (one per prompt an interview happens to cover);
  it's a plain text column, not a foreign key, so repetition is fine.
- **CONTACT** (Phase 1): `contact_method` has no `sourceId` and no audio
  columns today. **This spec adds a nullable `sourceId` to `contact_method`**
  — small, additive, same pattern `event`/`person_name` already use — so a
  contact suggestion gets the same "came from this recording" citation
  everything else does. Confirmed with the user as in-scope (2026-08-24),
  not deferred.
- **NAME / EVENT** (Phase 2): use the existing `sourceId` column as-is —
  already free.
- **PERSON_FIELD** (Phase 2 — gender/notes/marital override): no citation
  mechanism. Accepted gap — these are single overwritable columns, not
  discrete cited facts, so there's nothing natural to cite.

**A suggested contact value must be encrypted at rest before it's ever
approved, not only after.** `contact_method.valueEncrypted` is never
plaintext (`src/lib/crypto/contact-crypto.ts`); a generic
`ingest_suggestion.proposedPayload` holding a phone number extracted from
speech would break that invariant if stored as plain jsonb text. CONTACT-kind
suggestions route their value through the same encryption primitive
`contactRepo` already uses at write time; the review UI decrypts only to
render the card.

## 4. Extraction pipeline

**Transcription:** OpenAI Whisper API — one REST call in, transcript text and
duration out. No streaming; this is a background batch job, not a live
captioning UI.

**Extraction:** one call to Claude Opus 5, `output_config.effort: "medium"`
(pattern-matching speech onto a known vocabulary, not deep multi-step
reasoning — `high`/`xhigh` would spend tokens for no quality gain here),
structured output with `strict: true`, and a JSON schema **built directly
from the DB enums** (event types, name types, contact types, story prompts)
rather than hand-maintained separately — Claude cannot propose a value the
schema doesn't allow, and the schema can't silently drift from the database.

Two things reduce review noise:
- The prompt includes a compact summary of the subject's *existing* record
  (current names, key event values, marital status, existing Story entries
  per prompt), so Claude skips re-proposing a fact already on file verbatim.
  A *different* value for something already recorded still gets proposed —
  see §3's "competing assertions" note, that's not an error case.
- One recording can yield multiple STORY suggestions across different
  prompts (LIKE/FUN/SAYING/STORY) — an interview naturally touches several;
  each becomes its own suggestion card, not one blob.

A recording that yields nothing usable (silence, off-topic, inaudible) is
`READY_FOR_REVIEW` with zero suggestions and a plain message — distinct from
`FAILED`, which means the pipeline itself errored.

**Guardrails** (cost/abuse would otherwise be unbounded): max recording
length **30 minutes**, enforced client-side pre-upload and re-checked
server-side from Whisper's reported duration; a max file size enforced on the
presigned PUT's content-length condition; a daily per-user cap of **10
recordings**, via the existing `assertRateLimit` primitive
(`src/lib/rate-limit.ts`) rather than a new mechanism. All three numbers are
defaults to tune, not fixed requirements.

## 5. UI/UX

Validated against mockups during design (rendered via the brainstorming
skill's visual companion; not committed — the decisions below are captured
here in full since those files don't persist).

**One entry point per person, not one per tab.** A single recording can seed
suggestions across Personality/Stories/Contacts at once, so "Record or upload
audio about `<name>`" is a page-level call-to-action visible from any tab,
not duplicated per tab.

**Recording opens as a bottom sheet over the current tab, not a new page.**
No "Back" to lose your place mid-interview; tap outside or the close control
to dismiss. Contains: a large record button, a live timer, and a file-upload
option presented alongside it (not buried in a menu) — because iOS Safari's
`MediaRecorder` codec support is genuinely inconsistent across versions, and
the flow checks `MediaRecorder.isTypeSupported()` before offering live
recording, degrading straight to "record with your phone's own app, then
upload here" when nothing usable is available. Person selection already
happened by virtue of being on their page, so the sheet opens straight to
"tap to start" — minimal friction mid-conversation.

**Processing:** the sheet (or a small status area) shows `recording.status`
with a spinner, polling every few seconds — no websockets anywhere in this
app, staying consistent. `READY_FOR_REVIEW` routes to the review screen.
`FAILED` shows the plain-language error with **Retry** (re-runs the pipeline
against the already-uploaded audio, no re-recording needed) and **Discard**.

**Review** reuses the exact field components the existing Add-forms already
use (`AddNameForm`, `AddFactForm`, `MemoryForm`, `ContactForm`'s fields) —
pre-filled from `proposedPayload` instead of blank. Cards are grouped by
section, read-only by default, with **Accept / Edit / Reject**. Edit reveals
the same inputs as editing an existing fact, with **Save & accept** and
**Cancel edit** — the latter collapsing back to read-only using the same
`closest('details')`-style pattern `CancelButton` (`src/app/ui/CancelButton.tsx`)
already established elsewhere on this page, rather than inventing a second
collapse mechanism.

## 6. Permissions

No new tier. The Record entry point shows if the member can write to *any*
of Info/Personality/Stories/Contacts for that person. In review, each
suggestion's Accept/Edit is gated by the **same predicate that already gates
manual edits to that section** — `mayEditStory` for STORY, whatever gates
Contacts writes today for CONTACT, and so on — mirroring how the existing UI
already conditionally shows Add/Edit affordances per section. Nothing new to
build beyond calling the existing checks; if a member's access changes
between recording and review, Accept simply fails at the real repo's own
permission check, same as any other edit today.

## 7. Error handling

- A recording stuck in `TRANSCRIBING`/`EXTRACTING` past **15 minutes** is
  claimed by a lightweight polling sweep (same idiom as the existing
  `backup-nightly` cron, `scripts/backup-nightly.ts`) and marked `FAILED`
  with "processing timed out" — **not** silently auto-retried, to avoid a
  runaway cost loop on a genuinely bad input. The human retries manually.
  This sweep is the minimum viable substitute for "at-least-once" processing
  given §2 already ruled out a real job queue as overkill for this scale —
  it is required for correctness, not optional polish.
- **Idempotency:** because the `source` row is created eagerly and
  synchronously (§2/§3), the only retryable unit of work left is "write all
  suggestion rows and flip to READY_FOR_REVIEW" — done in one transaction
  (§2 step 3), so a sweep-triggered retry from `EXTRACTING` either fully
  commits or fully rolls back, never half-writes duplicate suggestions.
- STT/LLM errors (rate limit, timeout, malformed response) are caught
  per-step and surface a plain-language message, never a raw stack trace.
- Upload failures happen before any `recording` row exists — the row is only
  created once the presigned PUT is confirmed to have landed in R2 — so a
  dropped mobile connection mid-upload never leaves an orphaned processing
  row; the browser just retries the upload.

## 8. Testing

No component-test harness exists in this app (vitest only — no jsdom, no
Testing Library, no Playwright), so this follows the codebase's existing
split:

- **Automated (vitest):** RLS isolation for `recording` and
  `ingest_suggestion` (same pattern as `tests/rls-isolation.test.ts`); the
  sweep's claim-and-timeout logic; Accept/Edit/Reject action permission
  gating and correct repo dispatch per `targetKind`; `sourceId`/revision
  wiring on Accept; a test asserting CONTACT `proposedPayload`/
  `resolvedPayload` are encrypted at rest, never plaintext. The extraction
  JSON schema is validated against the DB enums directly; actual Whisper/
  Claude calls are mocked in tests, never exercised live in CI.
- **Manual:** a new `docs/QA-audio-ingest.md`, following the
  `QA-contacts.md`/`QA-invites.md` convention — the real record → transcribe
  → extract → review flow exercised in an actual browser, desktop and
  mobile, including the file-upload fallback path.

## 9. Phasing

**Phase 1** (this document's implementation target): Personality, Stories,
and Contacts, on a person who already exists. Everything in §§2-8 above is
scoped to make Phase 1 fully buildable on its own — `targetKind: NAME |
EVENT | PERSON_FIELD` and the Phase-2-only provenance notes in §3 are
specced now so Phase 2 doesn't require redesigning the pipeline, not because
Phase 1 needs them.

**Phase 2** (designed, not scheduled): structured Info-tab extraction (names,
events — higher misparse risk given strict typed fields: date
qualifiers/precision, place resolution, enum-typed event categories) and
voice-driven new-person creation (the "Add a parent for Thomas Keefe"
moment). Both reuse this document's pipeline, data model, and review UI
unchanged — only the extraction schema and entry point differ.

**Explicitly out of scope for both phases**, per decisions made during
design (2026-08-24): a recording never auto-creates a *second* person from a
name mentioned in passing (e.g., a spouse or sibling named mid-story) — that
stays a manual "Add relative" action; and a suggestion never overwrites an
existing record, only adds a new one (§3).

## 10. Open numbers to confirm during implementation

Not architectural, but called out so they're deliberate, not accidental:
max recording length (30 min), daily per-user recording cap (10), and the
stuck-recording sweep's timeout threshold (15 min) are all defaults proposed
during design, not values verified against real usage. Revisit after Phase 1
ships if they turn out too tight or too loose.

### Note, 2026-08-24 — max file size: waived, not implemented

§4's max-file-size guardrail is **not implemented** in Phase 1. A presigned
`PutObjectCommand` can't carry a `content-length-range` condition the way a
presigned POST policy can — enforcing this properly means switching the
upload mechanism from presigned PUT to presigned POST, a bigger change than
this phase's implementation plan absorbed. In its place: Whisper's own
input-size ceiling and the (now server-side-enforced, see the note below)
30-minute duration cap both fail an oversized recording out of the pipeline
after upload, not before — so an oversized non-audio file can still land
fully in R2 before being rejected downstream. Accepted as low-severity for
this app's scale (a 3-person tenant); revisit if presigned-POST support is
ever added for another reason.

### Note, 2026-08-24 — two provenance/visibility gaps this document didn't flag

Found during the Phase 1 implementation's final whole-branch review, worth
recording here since both are spec-level tradeoffs rather than code defects:

- **`recording.transcript` stores whatever was said, in plain text** —
  including a phone number or address spoken aloud, even though the
  *suggestion* built from that same value is deliberately encrypted (§3).
  The transcript column was never meant to carry the same secrecy guarantee
  as `contact_method.value_encrypted` — it's the source record, not the
  contact record — but that asymmetry wasn't stated explicitly here. Whoever
  extends this feature's redaction/dump-guard coverage should know the
  transcript is the wider surface, not just `ingest_suggestion`.
- **A pending CONTACT suggestion's decrypted value is visible to any tenant
  member who reaches the review URL**, with no `contact_access`-style log
  and no visibility-tier gating before Accept — §3/§6 deliberately gate only
  Accept/Edit, not viewing, which matches "the recording is a record
  everyone in scope can see" but not this app's usual SELF/CURATORS
  asymmetry for an *approved* contact. Low practical exposure (no recordings
  list surfaces the URL), but worth a deliberate decision, not a silent gap,
  if this is ever revisited.
