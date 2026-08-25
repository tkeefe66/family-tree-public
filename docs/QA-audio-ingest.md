# QA — audio ingest Phase 1

**Last run:** Not yet run — this specific numbered walkthrough, against the dev-database test tenant below, has not been executed. This file is written and ready for manual verification against a real browser, following the format of `docs/QA-signup.md`. Every check below is marked with ⬜ (not yet run).

That's a narrower claim than "the feature has never been used," though: a real recording, by a real user, went through the feature end to end against **production** on 2026-08-24 — not this checklist, but genuine verification of the record → transcribe (self-hosted `whisper-transcribe`) → extract (Claude Opus 5) → review → accept path. See `AGENTS.md`'s "What is and is not verified" section and `docs/FOLLOWUPS-audio-ingest.md` for what that surfaced. This numbered walkthrough is still worth running for the cases it covers that a single ad hoc recording doesn't — permission gates, rate limiting, failure simulation, mobile fallback.

**Environment:** Local `npm run dev` (or production build `npm run build && npm start` on port 3100) against the dev database. Session minted as a CURATOR or MEMBER with sufficient permissions. Checks requiring specific permissions (e.g., CONTACT-write access denial) require a second session in a different role.

## Why this file exists

This repo has no component-test harness — vitest only, no jsdom, no Testing Library, no Playwright (`AGENTS.md`). The audio ingest feature (Tasks 1-14) includes client components (`RecordEntry`, `RecordSheet`, `ReviewScreen`, `SuggestionCard`) with zero automated test coverage. This walk is the only verification they will receive. Recording, uploading, and transcription/extraction happen only at the browser level, so end-to-end QA is mandatory.

## Setup

The dev database holds a multi-member tenant with enough people to test CONTACT-write access gates. Three accounts with known passwords enable switching roles:

```
npm run dev     # localhost:3000

# Sign in at /login. Accounts and passwords exist only in the dev database.

curator@example.test         CURATOR    can edit stories and contacts for anyone
member-read@example.test     MEMBER     can add stories only, no contact writes
member-write@example.test    MEMBER     can add stories and edit own contacts (test person must be linked to this member)
unrelated@example.test       MEMBER     linked to a different person; cannot write contacts for test person
```

**Test person:** A person created during schema setup or seeded for this test, with at least one existing story and one contact, so you can compare "nothing usable found" against success. If none exists:

**`tenant.id` and `person.id` are real `uuid` columns** — `'test-tenant'` and
`'test-person-id'` are not valid values and Postgres will reject them. Let the
defaults mint the ids and carry them forward with CTEs, rather than
substituting placeholders by hand:

```sql
-- In psql connected to the dev database (familytree), on the OWNER
-- connection (MIGRATIONS_DATABASE_URL) so RLS does not silently match
-- nothing — see AGENTS.md's "RLS is not an error, it is silence".
WITH t AS (
  INSERT INTO tenant (name, slug) VALUES ('Test Tenant', 'qa-audio-ingest') RETURNING id
), p AS (
  INSERT INTO person (tenant_id) SELECT id FROM t RETURNING id, tenant_id
), n AS (
  INSERT INTO person_name (tenant_id, person_id, given, surname, is_preferred)
  SELECT tenant_id, id, 'Test', 'Person', true FROM p RETURNING person_id
), u AS (
  -- app_user has no `status` column; display_name is NOT NULL.
  INSERT INTO app_user (email, display_name) VALUES
    ('curator@example.test',     'QA Curator'),
    ('member-read@example.test', 'QA Member (stories only)'),
    ('member-write@example.test','QA Member (write)'),
    ('unrelated@example.test',   'QA Member (unrelated)')
  RETURNING id, email
)
INSERT INTO membership (tenant_id, user_id, role, linked_person_id)
SELECT p.tenant_id, u.id,
       CASE WHEN u.email = 'curator@example.test' THEN 'CURATOR'::membership_role
            ELSE 'MEMBER'::membership_role END,
       CASE WHEN u.email = 'member-write@example.test' THEN p.id ELSE NULL END
FROM u CROSS JOIN p;

-- Note the column is membership.linked_person_id, not membership.person_id.
-- Read the ids back for the checks below:
SELECT t.id AS tenant_id, t.slug, p.id AS person_id
  FROM tenant t JOIN person p ON p.tenant_id = t.id
 WHERE t.slug = 'qa-audio-ingest';
```

Wherever a check below quotes a tenant id, person id, or user id, substitute
the real uuid from that last query — none of them are literals you can paste.

## Traps

Carry these forward even though checks are unrun:

- **Rate limit is per user per day.** The 11th recording attempt by the same user in a calendar day is refused. Attempts reset at UTC midnight.
- **Transcription requires `WHISPER_TRANSCRIBE_URL` to point at a reachable, healthy `whisper-transcribe` service.** If it's unset, unreachable, or the service is still cold-starting (loading the model), the recording fails at the *transcription* step and shows FAILED almost immediately.
- **Extraction requires a valid `ANTHROPIC_API_KEY`, and it is a separate failure.** The pipeline is two calls, not one: whisper-transcribe transcribes (`WHISPER_TRANSCRIBE_URL`), then Claude extracts suggestions (`ANTHROPIC_API_KEY`, `src/lib/ingest/extract.ts`). With transcription working but `ANTHROPIC_API_KEY` unset, the recording still reaches FAILED — but only after transcription succeeds, so `recording.transcript` is populated and `recording.status` passed through `EXTRACTING` on the way. Do not read every FAILED recording as a transcription-service problem; check whether a transcript landed before concluding which stage is at fault.
- **A recording that transcribes to empty ("silence") shows the "nothing usable was found" state,** not an error. This is a success path, not a failure.
- **MEMBER without contact-write access cannot Accept/Edit a CONTACT suggestion,** but the card is visible and renders all the same (to avoid silent loss of information). Check the button state, not console errors.
- **Mobile recording may fall back to file upload if `MediaRecorder` is unavailable.** On old iOS or Android browsers, the mic path may not appear; confirm the file-upload fallback is reachable without using it.
- **Network interruption during transcription is simulated by either:**
  - Disconnecting network mid-request (dev tools Network > Offline)
  - Temporarily setting `WHISPER_TRANSCRIBE_URL` to an unreachable value (`WHISPER_TRANSCRIBE_URL=http://localhost:1/inference npm run dev`)
  - Either method shows a FAILED card with Retry/Discard buttons

## Checks — desktop Chrome, record via mic

Record a 5-10 second audio clip at each step. Target voice transcription: "Add a story about my grandfather's arrival in America" (or similar — ensure the text includes both a person reference and a detail).

| # | Do | Expect |
|---|---|---|
| 1 | At a person's detail page, tap "Add audio" (or equivalent entry point) | ⬜ Bottom sheet appears with record button (mic icon) and file-upload fallback link |
| 2 | Tap record button; speak for 5 seconds; tap stop | ⬜ Waveform animates during recording. After stop, "Uploading…" appears. Record button is disabled until upload completes |
| 3 | Wait for upload to complete | ⬜ Sheet closes. Page redirects to review screen. Review card(s) appear with transcription visible (not placeholder text) |
| 4 | Transcribed text is readable and recognizable as your spoken input | ⬜ Confirm no truncation, no encoding errors, no garbled output |

**Desktop Chrome, file-upload fallback**

| # | Do | Expect |
|---|---|---|
| 5 | At a person's detail page, tap "Add audio" and then tap the file-upload fallback link | ⬜ File picker opens. Desktop Chrome allows `.wav`, `.mp3`, `.m4a`, `.webm` per browser defaults |
| 6 | Select a pre-recorded audio file (or generate one: `ffmpeg -f lavfi -i anullsrc -t 5 test.wav`) | ⬜ File uploads. "Uploading…" appears. Progress is visible (if applicable) |
| 7 | Wait for upload and transcription | ⬜ Sheet closes. Page redirects to review screen. Transcribed audio appears in review card(s) |

## Checks — mobile Safari (iOS), record via mic

iOS version 14.5+ with Safari. Test on an iPhone or iPad simulator in Xcode, or on a real device.

| # | Do | Expect |
|---|---|---|
| 8 | Navigate to a person's detail page on iOS Safari; tap "Add audio" | ⬜ Bottom sheet appears. Check whether record button (mic) is present |
| 9 | If mic is present: tap record button; speak for 5 seconds; tap stop | ⬜ Waveform animates. After stop, "Uploading…" appears. Upload completes and redirects to review |
| 10 | If mic is NOT present (MediaRecorder unsupported): confirm file-upload fallback is reachable | ⬜ File-upload link is present and tappable. File picker opens on tap |
| 11 | If file fallback was reachable: select an audio file and complete upload | ⬜ File uploads and redirects to review as in check 7 |

## Checks — mobile Chrome (Android)

Android 8+. Test in Chrome on an Android device or emulator (Android Studio).

| # | Do | Expect |
|---|---|---|
| 12 | Navigate to a person's detail page on Android Chrome; tap "Add audio" | ⬜ Bottom sheet appears. Check whether record button (mic) is present |
| 13 | If mic is present: tap record button; speak for 5 seconds; tap stop | ⬜ Waveform animates. After stop, "Uploading…" appears. Upload completes and redirects to review |
| 14 | If mic is NOT present: confirm file-upload fallback is reachable | ⬜ File-upload link is present and tappable. File picker opens on tap |
| 15 | If file fallback was reachable: select an audio file and complete upload | ⬜ File uploads and redirects to review |

## Checks — review screen, STORY suggestions

After any successful recording, the review screen displays suggestion card(s). Test STORY-type suggestions first (these are simpler and have no permission gates).

| # | Do | Expect |
|---|---|---|
| 16 | Review screen shows one or more STORY suggestion cards | ⬜ Each card displays: suggested text, a "STORY" label or badge, Accept / Edit / Reject buttons (all enabled for any MEMBER) |
| 17 | Tap "Accept" on a STORY suggestion | ⬜ Card disappears. On the person's Stories tab, the accepted text now appears as a new story row, attributed to the current user as the author |
| 18 | Make a second recording that yields a STORY suggestion; on the review card, tap "Edit" | ⬜ Modal or inline form opens showing the extracted text as editable. Text is pre-selected and ready to change |
| 19 | Change the text and tap "Save" | ⬜ Modal closes. Card updates to show the new text. Accept the edited card |
| 20 | Check the Stories tab: the accepted story carries the EDITED text, not the original proposal | ⬜ Edited text is live in the person's story list |
| 21 | Make a third recording; on the review card, tap "Reject" | ⬜ Card disappears from the review screen. Check the Stories tab: no new story appears. Rejection leaves zero trace in the person's record |

## Checks — review screen, CONTACT suggestions

CONTACT suggestions have permission gates and contact-write access requirements. Test with two sessions: one as a CURATOR (full access) and one as a MEMBER without contact-write access to the test person.

**Session 1: CURATOR (full permissions)**

| # | Do | Expect |
|---|---|---|
| 22 | Make a recording with content like "My email is john@example.com" or "Call me at +353 87 123 4567" | ⬜ Review screen shows a CONTACT suggestion card (not STORY). Card displays contact type (e.g., "Email" or "Mobile"), the extracted value, and Accept / Edit / Reject buttons (all enabled) |
| 23 | Tap "Accept" on a CONTACT suggestion | ⬜ Card disappears. Navigate to the person's Contacts tab. A new contact row appears with the contact type and a masked value (e.g., `j•••@example.com` for email, `•••` for phone). The row is readable and not clipped |
| 24 | If ORAL source citation is surfaced in the UI (e.g., "Source: ORAL" or similar), confirm it appears on the accepted contact row | ⬜ Confirm no crash, no layout shift. Source label or badge is visible. Phase 1 does not require ORAL to have its own display; confirming it doesn't crash anything is sufficient |
| 25 | Make a second recording with a different contact; on the review card, tap "Edit" | ⬜ Modal opens showing the extracted contact value as editable. Current contact type is shown and may be changeable (depending on implementation) |
| 26 | Change the contact value and/or type, then tap "Save" | ⬜ Modal closes. Card updates to show the new value. Accept the edited card |
| 27 | Check the Contacts tab: the accepted contact has the EDITED value, not the original proposal | ⬜ Edited value is live. Masking still applies |
| 28 | Make a third recording with a CONTACT suggestion; on the review card, tap "Reject" | ⬜ Card disappears. Check the Contacts tab: no new contact appears. Rejection leaves zero trace |

**Session 2: MEMBER without contact-write access to the test person**

| # | Do | Expect |
|---|---|---|
| 29 | As a MEMBER linked to a DIFFERENT person, navigate to the test person's detail page. Make a recording that yields a CONTACT suggestion | ⬜ Review screen shows the CONTACT suggestion card. Card is visible and readable (same layout as a CURATOR sees) |
| 30 | Inspect the Accept and Edit buttons on the CONTACT card | ⬜ Both buttons are disabled (greyed out or marked `:disabled`), OR tapping them shows a refusal message like "Only a curator can change contact details for someone else" |
| 31 | Reject button behavior: check whether Reject is available to a MEMBER without write access | ⬜ If Reject is available: pressing it removes the card from review. If Reject is also gated: tapping shows the same refusal message as Accept/Edit |
| 32 | Verify that the unavailable buttons do not submit any data or log errors | ⬜ Inspect browser console: no network requests, no errors. Refusal is clean |

## Checks — review screen, nothing usable found

A recording that yields zero extractable suggestions (silence, speech in an unsupported language, noise only, etc.) shows a success message, not an error.

| # | Do | Expect |
|---|---|---|
| 33 | Make a recording of 5 seconds of silence (room noise only, no speech) | ⬜ Upload completes. Review screen appears with a single message card reading "Nothing usable was found in that recording" or similar wording |
| 34 | The message is styled as a neutral state, not an error (e.g., not red text, not an error icon) | ⬜ Visual treatment is consistent with "no results" rather than "failure" |
| 35 | Tap a "Done" or "Back" button to dismiss the message | ⬜ Message disappears. Person's detail page reappears. No story or contact was added |

## Checks — FAILED recording, Retry/Discard flow

A recording failure (network error, transcription API failure, permission denial) shows Retry and Discard buttons. Retry re-runs transcription without re-uploading the audio file.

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

| # | Do | Expect |
|---|---|---|
| 36 | Make a recording and upload it | ⬜ Upload completes (audio is stored). Review screen appears but shows a FAILED state instead of suggestion card(s). Message reads "Something went wrong" or similar. Buttons show "Retry" and "Discard" |
| 37 | Tap "Discard" | ⬜ Review screen closes. Person's detail page reappears. The recording row is NOT deleted — it still exists with `status = FAILED` and `error_message = 'Discarded by reviewer.'` (query the DB to confirm; there's no recording-history UI in Phase 1 to see this from). The uploaded audio is still stored in R2 but no suggestion was ever attempted |
| 38 | Make a second recording and let it reach FAILED state again | ⬜ FAILED card with Retry/Discard appears |
| 39 | Stop the dev server and change `WHISPER_TRANSCRIBE_URL` back to a working value. Restart: `npm run dev` | ⬜ Server restarts pointed at a reachable whisper-transcribe |
| 40 | Tap "Retry" on the FAILED card | ⬜ Transcription/extraction re-runs against the stored audio (no re-upload). Suggestion card(s) appear on success, or a fresh FAILED state if extraction still fails |

## Checks — rate limit, 11th recording in a day

The rate limit is 10 recordings per user per day. The 11th attempt is refused with a plain-language message.

| # | Do | Expect |
|---|---|---|
| 41 | As a single user, make 10 successful recordings (accept, reject, or complete each one to clear the review screen). Use multiple test people if needed to speed up the test | ⬜ Every recording succeeds. Upload completes. Review screen appears with suggestions or "nothing usable" message. No rate-limit message |
| 42 | Attempt an 11th recording for the same user on the same calendar day | ⬜ "Recording limit exceeded. You've reached 10 recordings today. Try again tomorrow." (or similar message). Record button is disabled or recording action is refused. Sheet may remain open or close automatically |
| 43 | Verify the message is plain language, not a code or error stack | ⬜ User-friendly wording is present. Suggests the retry trigger (tomorrow, midnight UTC) |

**Known limitation:** Resetting the rate limit during testing requires database access:

The key format is `ingest:<app_user.id>` — one colon, the bare user uuid, set
in `src/lib/actions/ingest.ts` (`assertRateLimit(\`ingest:${ctx.user.id}\`, …)`).
There is no `recording:user:` prefix anywhere in the codebase.

```bash
# Substitute the real app_user.id, or clear every ingest key at once.
psql "$MIGRATIONS_DATABASE_URL" -c "
  DELETE FROM rate_limit_hit
   WHERE key = 'ingest:<app-user-uuid>';
"

# Everyone, if you don't want to look the id up:
psql "$MIGRATIONS_DATABASE_URL" -c "DELETE FROM rate_limit_hit WHERE key LIKE 'ingest:%';"
```

Use the OWNER connection (`MIGRATIONS_DATABASE_URL`) if `app_rw` has no DELETE grant.

## Production — read-only

Do not run interactive checks against production. Verify deployment only:

| # | Do | Expect |
|---|---|---|
| P1 | `railway deployment list --service web --json` | ⬜ Deployed commit matches `origin/main`. Status: `SUCCESS` |
| P2 | `SELECT COUNT(*) FROM recording WHERE tenant_id = 'keefe';` on the OWNER connection | ⬜ Count is stable across multiple queries. No new recording rows appear due to testing |

## Open questions and known gaps

- **Audio format support** is browser-dependent. Chrome/Firefox on desktop support `wav`, `mp3`, `webm`. Mobile browsers may have different codecs. If a file picker refuses an otherwise-valid file, try another format.
- **`MediaRecorder` on Safari** has been added in iOS 14.5 but may have quirks. If the mic path appears but recording fails silently, the fallback must work.
- **ORAL source display** is not yet specified for where/how it appears. Check `src/lib/db/entities/contact.ts` for the `source` field; if no UI component explicitly renders it, the test is "confirm it doesn't crash", not "confirm it displays".
- **Editing a contact's type** (e.g., changing Email to Mobile) is not in Phase 1's scope. If the UI prevents it, note that. If it allows it, test both the edit and the acceptance.
- **Permission model for Reject** is unclear for MEMBERS. If Reject is available to a MEMBER without contact-write access (because suppression is less destructive than accept), that is fine and expected. If it is gated to CURATOR-only, that is also fine. Document what you find.
- **Accessibility features** (keyboard navigation, screen reader support) are not in Phase 1's scope and should not block this walk. If a feature is missing, note it in the report but do not fail the check.

## What this file is not

This file is a ready-to-run checklist for a human tester, not evidence that the feature works. Every check is marked ⬜ (not yet run). The code has been built, tested with vitest, and linted — but end-to-end browser testing is manual and must be performed before any claims are made about the feature's readiness.

Read a `⬜` as "written and ready to walk, not yet walked in a browser," following the convention in `docs/QA-signup.md`.
