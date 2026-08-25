# Phase 1b gate report (2026-08-06)

Task 11 of `docs/superpowers/plans/2026-08-06-phase-1b-tree.md`. Verified against
production at `https://web-production-ec45b.up.railway.app`, real Postgres, real
browser (headless Chrome via puppeteer-core).

**Verdict: phase 1b passes.** Two defects were found by the gate and both are fixed,
deployed, and re-verified live.

---

## What the gate found before it could start

Two blockers the plan did not anticipate, both invisible to the local suite:

1. **`origin/main` was 24 commits behind local `main`.** The deployed web service was
   running `00585a4` ("revision history and one-tap undo" — Task 6). Tasks 7–10 and
   the *entire* hardening plan had never been pushed, let alone deployed. The plan's
   opening premise, "Push is already autodeployed", was false. Pushed with approval;
   `7cd3648` deployed clean.
2. **Migration `0003_graph_integrity` had never run on prod.** Prod sat at `0002`, so
   `revision.group_id` did not exist. Since `recordRevisions` now always emits
   `group_id`, every revision-recording write — i.e. every edit in this verification —
   would have failed with `42703`. Applied via `railway run --service backup npm run
   db:migrate`; `group_id`, its partial index, and the `family_union_distinct_partners`
   CHECK are all present now.

---

## Live verification transcript

Sign-in used the real magic-link flow: `/login` → email → link consumed → session.
The rest of the pass ran on a directly-minted session cookie (see *Deliverability*
below), which was revoked through `/api/auth/signout` at the end.

| Step | Result |
|---|---|
| Unauthenticated `/app` | redirects to `/login` |
| Magic-link request → email → consume | session created, lands authenticated on `/app` |
| Cold-start empty state | "Start your family tree" + *Add yourself* / *Add someone else* — correct for a zero-person tenant |
| *Add yourself* → `/person/new?self=1` | DateField live preview showed "Will save as: 11 May 1991" |
| Person created | `membership.linked_person_id` = the new person ✓ |
| Add parent (Robert Keefe, "abt 1960") | union with one filled slot + child_link to Tom; renders "b. 1960" |
| Add spouse (Anna Rossi, MARRIAGE) | `family_union` type MARRIAGE, both partner slots set |
| Add child (Mia Keefe, 2020) | child_link under Tom⚭Anna, both parents BIOLOGICAL |
| Focus view, three generations | Parents / This generation / Children, child grouped under "⚭ With Anna Rossi" |
| Focus view at 390 × 844, `hasTouch` | `scrollWidth` 390 = `innerWidth`, zero overflowing elements; generation row scrolls in its own container |
| Re-center by real touch tap | `page.tap` on Robert's card navigates and re-centers ✓ |
| `/app/activity`, `/members`, `/account` | all render; no `pageerror`, no console errors, no blank sections |

### The load-bearing check: bare-year date + undo

This is the shape of the Critical fixed in `3a85c43` (node-pg parses jsonb, drizzle
parses it again, so a stored `"1992"` reads back as the number `1992` and undo refuses
with "This has changed since that edit"). The gate was its first contact with a real
browser and a real database.

Edited Tom's birth `11 May 1991` → `1992`, then undid it:

```
03:09:42  date_precision  "DAY" -> "YEAR"          group=5037a67f
03:09:42  date_start      "1991-05-11" -> "1992-01-01"  group=5037a67f
03:09:42  date_text       "11 May 1991" -> "1992"       group=5037a67f
03:09:45  date_precision  "YEAR" -> "DAY"          group=06749a2b reason=undo:21e9e27e…
03:09:45  date_start      "1992-01-01" -> "1991-05-11"  group=06749a2b reason=undo:21e9e27e…
03:09:45  date_text       "1992" -> "11 May 1991"       group=06749a2b reason=undo:21e9e27e…
```

The fact returned to `11 May 1991` with no error alert. Confirmed working:
the jsonb `customType` fix, `group_id` grouping, `collapseRevisionGroups` (five
changed columns → one history row, one Undo button), and undo-as-append-only-revision.

Value exports across the `'use client'` boundary — the silent-failure risk flagged in
the handoff, which `tsc`, `npm run build`, and all 336 tests are blind to — are fine:
`activity/page.tsx` and `HistoryList.tsx` both render their collapsed rows correctly.

> **Amendment, 2026-08-11.** `HistoryList.tsx` no longer exists. The person-details
> History section it rendered was deleted in `03dc3ad` on the `person-details-tabs`
> branch, which replaced that page with three tabs; `/app/activity` is now the only
> revision renderer and the only undo surface. What this report verified was true of
> the code as it stood, and is left as written — but a reader tracing
> `collapseRevisionGroups`' consumers today will find one, not two.

---

## Defects found and fixed (`e4605ec`)

**1. A blank optional field counted as a change.** `EditFactForm` posts every field on
every submit, so an untouched description arrives as `''`. Stored against a NULL
column that registered as a change and wrote a revision — so one user action produced
*two* history rows and *two* Undo buttons, the second reading `description: (empty) →`.
`placeText` already normalized `''` → null; `description` did not, on either
`_addEvent` or `_updateEvent`. Fixed with a shared `normalizeText` helper. Three
regression tests added (blank on update, whitespace-only, blank on add). Re-verified
live: one edit now yields exactly one history row.

Note the pre-fix revision rows are still in prod history — `revision` is append-only
and rejects UPDATE even for the admin role, by design. They are cosmetic.

**2. CI was red and the secret scan was not running.** `actions/checkout` defaults to a
shallow clone, but gitleaks scans the pushed commit *range* (`base^..head`); the base's
parent is absent, so it aborted with "unknown revision", logged **"scanned ~0 bytes"**,
and exited non-zero. Every other CI step passed — so this was a red build *and* a
security control that had silently stopped scanning. Fixed with `fetch-depth: 0`.
Verified: the next run scanned 3.47 KB and reported "no leaks found".

---

## Local checks (post-fix)

| Check | Result |
|---|---|
| `npm test` | 34 files, **336 tests**, 0 failing (was 333; +3 regression tests) |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors, 1 pre-existing warning (`tests/rls-isolation.test.ts`) |
| `npm run build` | clean, 19 routes |
| CI on `main` | green at `e4605ec` |

---

## Findings that are NOT blocking, for 1c

- ~~**Resend has no verified sending domain, and that blocks 1c.**~~ **RESOLVED
  2026-08-06**, same day. `tomkeefe.ai` is now `verified` in Resend and `EMAIL_FROM` is
  `Family Tree <no-reply@tomkeefe.ai>`.

  The records had in fact been added, but one level too deep — at
  `resend._domainkey.mail.tomkeefe.ai` and `send.mail.tomkeefe.ai`, while Resend was
  watching the apex. DNS queries against the apex therefore came back empty and the
  domain sat at `not_started`. Recreated at the apex-relative names via the Porkbun API,
  confirmed against Porkbun's authoritative nameserver, then verified. DMARC was already
  present at `_dmarc.tomkeefe.ai`.

  Diagnostic worth keeping: query the registrar's authoritative nameserver directly
  (`dig @curitiba.ns.porkbun.com`) rather than a public resolver — it answers instantly
  with no caching, which separates "not created" from "not propagated". And list the
  whole zone before concluding a record is missing; probing only the names you expect
  hides records that were created somewhere adjacent.

  Stale `mail.tomkeefe.ai` copies of the DKIM/SPF/MX records remain in the zone. They
  are inert (nothing sends from that subdomain) but are a second copy of the signing
  key, so they are worth removing.

  **Correction to an earlier draft of this report:** it claimed sign-in mail was
  "unreliable — only one of three links arrived, and delivered mail lands in Gmail's
  Trash." Both halves were wrong. Resend's `GET /emails` reports `last_event:
  delivered` for all three. The two I could not find were almost certainly collapsed
  into the same Gmail thread (identical subject and sender); `search_threads` shows only
  one message per thread and `get_thread` returned a permissions error, so I never
  actually enumerated them and mistook "not returned by my query" for "not delivered."
  The Trash labels are real but post-delivery — the first observation showed the message
  in INBOX/UNREAD — so they indicate something moved it afterward, not spam filtering.
  Deliverability is not a known problem; the missing domain is.
- **History summaries expose raw column names** — "date_precision: DAY → YEAR;
  date_start: 1991-05-11 → 1992-01-01". Correct and undoable, but not the plain
  language the rest of the UI uses. Worth a humanizing pass when the history area is
  next touched.
- The parked follow-ups in `docs/HANDOFF-phase-1b-gate.md` all still stand
  (`collapseRevisionGroups` being opt-in presentation-layer, undo's duplicated
  single-field/group paths, `findSingleParentUnion` lacking `ORDER BY`, possible
  duplicate `child_link` rows, `unionRepo.updateChild` having no production caller).
- **Live RLS verification is still deferred.** This gate exercised one tenant with one
  member; it did not prove cross-tenant isolation against a running DB. The tenancy
  audit remains static-code-only.

## State left in production

The Keefe tenant now holds four real people — Tom (linked to the account), Robert,
Anna, Mia — with the unions and child links above. Tom's birth date was restored to
`11 May 1991` after the undo tests. Keep or clear as you prefer; nothing here is
throwaway fixture data, and clearing means soft-delete, not DELETE.

## Still human-only

- Add `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` to the local `.env`.
- Confirm the backup cron's first *unattended* 07:00 UTC fire.
- Start the Resend custom domain — see the deliverability finding above.
