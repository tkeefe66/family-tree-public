# Audio ingest — follow-ups

Found 2026-08-24/25 during the first real end-to-end production use of the
audio-ingest feature (Phase 1 shipped `main`, never exercised against
production before that night — see `docs/superpowers/plans/2026-08-24-self-hosted-whisper.md`
and its session for the five live production bugs that surfaced and were
fixed getting a single real recording to `READY_FOR_REVIEW`: missing R2
credentials on `web`, a missing CORS policy on the R2 bucket, `void
runIngestPipeline(...)` not reliably surviving past the Server Action
response, and two Anthropic strict-tool-schema violations). Once all five
were fixed, a real recording went all the way through and its suggestions
were accepted — confirming the pipeline itself works. What follows are two
gaps found immediately after that, both real, neither an emergency.

See `docs/superpowers/specs/2026-08-24-audio-ingest-design.md` for the
original design and `docs/QA-audio-ingest.md` for the manual QA checklist.

---

## Open: no next step after every suggestion is reviewed

**Reproduce:** record something, accept (or reject) every suggestion on the
review screen. The screen re-renders with "N reviewed, 0 left" and every
card shows its resolved state (`✓ Accepted`, etc.) — and stops there. No
"Done" button, no confirmation, no link back to the person page. The `←
Back` link at the top still works, but nothing on the finished state itself
tells the user they're finished or where to go next.

Component: `src/app/(authed)/t/[slug]/person/[id]/recordings/[recordingId]/review/ReviewScreen.tsx`
(exact path per the QA doc's route; find it there if this has moved).

**Why it matters:** a member who just spoke for two minutes about a
relative has no signal that their work is saved and no obvious next action
— stare at a static list, or guess that `← Back` is the way out. Small, but
it's the last thing every successful ingest run ends on.

**Shape of the fix (not designed, just sketched):** once `reviewed ===
total`, render a terminal state — a confirmation message plus a link back
to the person's detail page (`personDetailsPath` per `src/lib/paths.ts`,
matching this repo's own "never write a route literal outside paths.ts"
rule). Small enough to fold into the same pass as the Open item below if
they're picked up together, since both touch `ReviewScreen.tsx`'s
surrounding flow.

## Open: ingest suggestions can only be a Story or a Contact — never structured Info fields

**This is the substantial one.** The person's Info tab already has real
structured fields for exactly the kind of thing audio-ingest is for:
`event` rows with `type` values including `RESIDENCE`, `EDUCATION`,
`OCCUPATION`, `MILITARY`, etc. (`eventTypeEnum`, `src/lib/db/schema.ts:61`),
each with a linked `place`, `dateStart`/`dateEnd`, and provenance via
`sourceId` — rendered today in `InfoPanel.tsx`
(`src/app/(authed)/t/[slug]/person/[id]/details/_components/InfoPanel.tsx`)
under labels like "Residence" and "Education"
(`.../details/labels.ts:59,62`). A person can already carry this data —
it's just that nothing in the ingest pipeline can propose it.

`ingest_target_kind` (`src/lib/db/schema.ts`) is a two-value enum:
`['STORY', 'CONTACT']`. `extractSuggestions`'s tool schema
(`src/lib/ingest/extract.ts`) only ever asks Claude to classify a fact as
one of those two, so "Tom lived in Colchester, Vermont from 2007 to 2011
and attended college at St. Michael's" — a textbook RESIDENCE + EDUCATION
pair with real dates and a real place — has nowhere to go but a free-text
Story. It got filed as three separate Story entries in the first real
production test (screenshots in that night's session), which is correct
given today's schema and still not what the feature is for: "hold
structured facts as well as stories that aren't as simple as lived-here-
from-X-to-Y" is the actual point, per the person who built and is using
this app.

**Why this wasn't in Phase 1.** Checked directly:
`docs/superpowers/specs/2026-08-24-audio-ingest-design.md` (the original
design this shipped from) only ever scoped Story and Contact suggestions —
Event was never in the design, not a regression, not a bug tonight's
session introduced. It's a real scope gap in what got built, surfaced the
first time the feature ran against real speech about a real person's real
history.

**Shape of the fix (not designed — this needs its own
brainstorming/spec/plan pass, not an ad hoc patch):**

- Extend `ingestTargetKindEnum` with `EVENT` (migration; additive, safe to
  land ahead of the code per `docs/runbooks/production-migrations.md`'s
  rule).
- Extend `extractSuggestions`'s tool schema so an `EVENT`-kind suggestion
  can carry an event `type` (reuse `eventTypeEnum`'s values), a place as
  free text (Claude can't know a `place.id` — needs a resolution step, see
  below), `dateStart`/`dateEnd`/`dateText`, and a description. Every
  nullable field in that schema must use `anyOf`, not `type: [X, 'null']`
  — see this session's fix in the same file for why the array-type
  shorthand silently fails Anthropic's strict-mode validator.
- **Place resolution is the real design question.** Claude proposes a
  place as a string ("Colchester, Vermont"); the `event` table wants a
  `place.id`. Match against the tenant's existing `place` rows (fuzzy?
  exact?), create a new one, or let the human reviewer resolve it at
  Accept time (closest analogue: how a CONTACT suggestion's `resolved_payload`
  already lets a reviewer edit before it's committed — same idiom could
  extend to "confirm or create this place"). Needs a decision, not a guess.
- Review UI: `ReviewScreen.tsx`'s Accept/Edit/Reject needs an EVENT card
  shape (today it only renders Story/Contact shapes) and, on Accept, write
  through `eventRepo` (never a raw table write, per this repo's own
  convention) with proper `sourceId` provenance back to the recording.
- Whatever ships needs vitest coverage matching this codebase's existing
  ingest test conventions (`tests/ingest-extract.test.ts`,
  `tests/actions-ingest.test.ts`) — including, given tonight's actual
  failure mode, a schema-shape assertion like the one added to
  `tests/ingest-extract.test.ts` this session (every object node in the
  tool schema declares `additionalProperties: false`; every nullable field
  uses `anyOf`), since none of the existing mocked-response tests would
  ever catch either class of bug — both only surfaced against the real API.

Comparable in size to a real chunk of the original 15-task Phase 1 plan.
Route it through `superpowers:brainstorming` → a proper spec → a plan, not
a quick patch on top of an already-long session.
