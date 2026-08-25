# Deferrals resting on "nobody else has an account yet"

**Created:** 2026-08-13, during the multi-tenancy foundation design.
**Purpose:** `docs/FOLLOWUPS-union-editing.md:62-64` names the hazard —
*"A deferral resting on 'nobody else has an account yet' expires without warning and
without anyone deciding it should."* This is the register of those deferrals.

**How to use it.** Step 11 (opening signup) is gated on a deliberate pass through this
file. But note the column that matters: most of these expire on the **second user**, not
the second tenant. Inviting one more relative into the existing tree trips them.

**A standing rebuttal.** When a deferral is defended with "not reachable from a browser,"
cite `docs/GATE-contacts.md:375-380`, where this repo already recorded being wrong about
exactly that: *"would have been a defect whether or not those types were reachable from
the UI… Shipping them widened who could reach the leak; it did not create it."*

## Audit, 2026-08-13 (same day as creation)

Every row below was re-verified against the code on the `multi-tenancy` branch at
`170b84b`. This file was written on 2026-08-13 but several rows were transcribed from
gate docs describing older code, so two were **already false on the day they were
written** and several citations pointed at the wrong line or at a source comment.

Verdicts are recorded in place, dated, never deleted — the record has to show what was
believed and when, or the next audit re-derives it.

| Verdict | Rows |
|---|---|
| Still true, evidence holds | D2, D3, D4, D5, D8, D9, D13, D14, D16, D17, D19 |
| Still true, evidence corrected | D1, D6, D7, D10, D11, D12 |
| Partially true, overstated | D18 |
| **Now false — FIXED** | **D15** (fixed 2026-08-07, six days before this file was written), **D20** (fixed 2026-08-13, same day) |

**The lesson this file exists to teach, demonstrated on itself.** D15 was labelled a
"Step-11 blocker on its own" and had been fixed for six days. D1's finding was true and
its evidence was a source comment quoted as user-facing copy. A true finding with
fabricated evidence discredits the twenty rows around it, so evidence is now cited as
what it is: `file:line (comment)` where the line is a comment.

## Audit, 2026-08-14 — three rows closed by work, one premise corrected

| Verdict | Rows |
|---|---|
| **Now false — FIXED** | **D3** (`fbe96ab`), **D12** (`66a03c7`), **D17** (`66a03c7`, and see below) |
| Resolved as a product decision, not a defect | **D1** — open editing stands; the fix is to say what a role permits, not to gate it |
| Unchanged | D2, D4, D5, D6, D7, D8, D9, D10, D11, D13, D14, D16, D18, D19 |

**D3.** `setPassword` now requires the current password to replace one — the proof sits
there rather than in the route, so no unproofed path is left exported. First-time set
still needs none: it is reached from a magic-link or Google session that already proved
control of the address. Rate limited per account and per IP, and a successful change
revokes every *other* session. Order was load-bearing: revocation before the proof would
have let a borrowed session evict the real owner.

**D12.** `previewInvite` is limited per IP, checked before the token is looked at, so a
refusal costs nothing. Per-IP rather than global on purpose — a global key would let one
attacker lock every real invitee out of joining, and a test pins that.

**D17 — this row's premise was wrong.** It claimed the magic-link door stood alone on a
victim-keyed limit. `magic.ts:23` has had an IP key all along. The real defect was
underneath: `assertRateLimit` inserted before it counted, so a refused attempt still
wrote a row and an attacker's own rejections kept the window full — turning a one-hour
limit into a lockout lasting as long as they cared to continue, against keys that are the
victim's own email address. Now counts first. Two route tests asserted 21 rows after 21
requests, which was pinning that order rather than any intended behaviour; both updated.

**Three rows in a row whose stated evidence did not survive checking** (D15 and D20 on
2026-08-13, D17 today). The pattern is not sloppiness about *whether* something is broken
— all three described a real weakness — it is that the stated reason was reconstructed
rather than read. Verify the mechanism, not just the verdict.

---

## Decision, 2026-08-17 — the member-authority cluster is accepted, not open

D14, D22, D23 and D24 all describe one thing from four angles: **how much authority a
MEMBER holds.** Any member may invite (D14); a shared link carries no proof it reached
the invited address (D22); every member reads every invited email address (D23); an
open link is a bearer token that makes whoever opens it that person (D24).

Read individually each looks like an oversight. Together they are a design, and on
**2026-08-17 the owner confirmed it is the intended one** — asked directly whether a
member should be able to see and send invites, the answer was that all members can
invite other members, and the open-link behaviour was requested explicitly after
"just give me the link" was found to still demand an address.

So these four rows are **not open work and not a blocker**. They are a recorded
posture. What remains true, and is the reason they stay in this file rather than
being deleted:

- The four are coupled. Tightening any one of them without the others produces an
  inconsistent story — e.g. verifying the recipient of a link (D22) while any member
  can still mint an unverified open one (D24) buys nothing.
- The posture rests on the tenant being **one family who know each other**. It is
  reasonable at that scale and stops being reasonable at another. The trigger to
  revisit is a second tenant, or a tenant whose members are not all trusted equally
  — not a date.
- MEMBER is not read-only, and nothing in the UI says so. `person.ts` and `family.ts`
  carry no role checks, so every member is a full editor of the tree, and every invite
  a member sends creates another one. The word "MEMBER" on `/members` understates
  what it grants. That is worth a wording change even while the posture stands.

### Note, 2026-08-18 — the wording change shipped; the trigger has not been pulled

P2 (open signup — `.superpowers/sdd/2026-08-17-p2-open-signup/`) landed on this
branch. Recording exactly what that did and did not do to this section, rather
than leaving the reader to infer it:

- **Shipped: point 1 of the spec's §8**, the wording change this section
  already called for above. `/members` no longer renders the raw enum; it
  states what each role grants
  (`src/app/(authed)/t/[slug]/members/role-label.ts`), pinned by
  `tests/membership-role-label.test.ts`. That file's own header comment is
  explicit that it is wording only and narrows no permission.
- **NOT pulled: the revisit trigger.** Open signup is specced, and its
  supporting machinery (tenant creation, slug derivation, quotas, consent) is
  built and tested — but the public route (`/signup`, `/app/new`) is
  deliberately unbuilt on this branch (see `docs/QA-signup.md`). No account
  can reach it, so "a second tenant... whose members are not all trusted
  equally" has not actually happened yet. D14, D22, D23 and D24 remain a
  recorded posture, not reopened work.
- **The day a public signup route ships is the day this changes.** Whoever
  ships it owns updating this section — reopening the cluster as one coupled
  question, per the "expire" language above, not editing this note in place.
- **Re-verify rather than trusting the sentence above.**
  `grep -c ctx.role src/lib/actions/person.ts src/lib/actions/family.ts` still
  returns `0` for both files (checked 2026-08-18, at commit `21fb04c`).

### ⚠ Correction, 2026-08-18 (later the same day) — the note above checked the WRONG trigger

The note above is correct about the trigger it checked and wrong about the one
that matters. It asked whether a **second tenant** exists, found none, and
concluded the register's rows are "a recorded posture, not reopened work."

But the section immediately below this one is titled **`## Expire on the second
USER`**, and its own opening sentence is: *"These need no multi-tenancy at all.
They are live the moment a second person holds an account in the existing
tree."*

**A second person has held an account since 2026-08-17T22:12:22Z. A third has
too.** Production is one tenant with **three** memberships — one CURATOR and two
MEMBERs (`member-a@example.com`, `member-b@example.com`), both linked to a
person, neither revoked. `docs/OPS-account-deletion-2026-08-17.md` tabulates
exactly this state in its closing "Account state after" table, one day before
the note above was written.

So the correct verdict is split, and it was recorded as unsplit:

| Rows | Trigger | Status |
|---|---|---|
| D1, D2, D4–D11, D13, D16, D17 | second **USER** | **FIRED 2026-08-17. Live in production now.** |
| D14, D22, D23, D24 | second **TENANT** | Not fired at production scale yet, but reopening is now specced — see note below. |

**Evidence**, so the next auditor re-runs rather than re-reasons: query
`familytree` (NOT the Postgres service's default `railway` database, which is
empty) for `select role, count(*) from membership group by role` → `CURATOR 1,
MEMBER 2`. Person count is **32**, which also retires D18's "production holds 1
person" premise.

**What this cost, and why it is the same defect this file exists to document.**
The note above is not sloppy — it re-verified its `ctx.role` claim by grep, and
that grep was right. It checked a real condition carefully and drew a conclusion
about a *different* condition. Every prior audit here caught a false *verdict*
with true evidence, or a true verdict with fabricated evidence. This is a third
species: **true evidence, sound verdict, wrong question.** Re-reading the note
finds nothing wrong with it. Only re-reading it against the heading three lines
below catches it.

The standing instruction that follows: a row in this file can carry **more than
one** expiry trigger, and they do not fire together. Before recording that a
trigger has not been pulled, name which trigger, and check it against the
section the row actually lives in.

⚠ **D2 is closed rather than re-recorded** — see
`## 2. Undo's role boundary — DECIDED 2026-08-18: curator-only` in
`docs/FOLLOWUPS-held-decisions.md`. It was the sharpest of the fired rows: a
user-facing promise on `/members` ("a Curator … can undo changes") resting
entirely on a page-level `notFound()`, with two real MEMBERs able to reach the
Server Action directly.

### Note, 2026-08-23 — the second-tenant cluster reopened, as one question, per §13

`docs/superpowers/specs/2026-08-23-member-authority-cluster-design.md`
reopens D14/D22/D23/D24 together, as the "not editing this note in place"
instruction above requires, rather than tightening any one in isolation.
The verdict: **D24 changes, D14/D22/D23 are reconfirmed.** New tenants
(created after this ships) get `tenant.legacy_open_invites = false`, which
blocks addressless bearer-token invite links — D24's zero-binding case. The
existing `keefe` tenant is backfilled `true` and keeps every current
behavior. D14 (any member invites), D22 (address-bound link delivery,
unverified at accept), and D23 (every member reads every pending invite) are
left unchanged for every tenant, legacy and new, with reasoning recorded in
that spec rather than silently carried forward.

This is a **spec, not yet shipped** — the migration and code change have not
landed. A second note belongs here once they do, since "specced" and
"shipped" are different facts.

**Update, 2026-08-23:** this work is complete on its own branch — see the note directly below for its status once it lands on `main` and deploys.

### Note, 2026-08-23 — complete on branch, not yet merged or deployed

The migration and code from `docs/superpowers/plans/2026-08-23-member-authority-cluster.md`
are done on the `member-authority-cluster` branch, all tasks reviewed clean:
`tenant.legacy_open_invites` exists in the schema, `_sendInvite` refuses an
addressless invite when a tenant's flag is `false`, and D14/D22/D23 remain
exactly as before. **Not yet true of `main` or of production** — the branch
has not merged, so nothing here has deployed and the migration has not run
against `familytree`. Once it merges and deploys, verify rather than assume:
`select slug, legacy_open_invites from tenant order by created_at` should
show `keefe` as the only `true` row. Take a manual backup first (`AGENTS.md`:
a schema change blinds the restore drill for up to 24 hours). Update this
note again once that query has actually been run against production, with
the real result.

### Note, 2026-08-24 — merged, deployed, and verified

Merged to `main` (`28a493a`), migration `0021_furry_wildside` applied to
production (`familytree`) before the push, per
`docs/runbooks/production-migrations.md`. Manual backup taken first
(`backups/nightly/2026-08-24.dump.enc`). Deploy confirmed `SUCCESS` on `web`
at the same commit as local and `origin` `main`. The actual query, run
against production, not assumed:

```
select slug, legacy_open_invites from tenant order by created_at
 slug  | legacy_open_invites
-------+---------------------
 keefe | true
```

One row, `keefe`, `true` — exactly the predicted result, and the only tenant
that exists in production as of this date. `tenant.legacy_open_invites`
defaults `false` for every row inserted from here on, per the column
definition (`src/lib/db/schema.ts`), so no further verification is owed until
a second tenant actually exists to check it against.

## Expire on the second USER

These need no multi-tenancy at all. They are live the moment a second person holds an
account in the existing tree.

| # | Deferral | Evidence | What breaks |
|---|---|---|---|
| D1 | **No role check on any graph mutation.** `ctx.role` appears zero times in `actions/person.ts` and `actions/family.ts`. Any MEMBER can soft-delete a person or rewrite parents, spouses and children. **Re-verified 2026-08-13: still true**, `grep -c ctx.role` returns 0 for both files. | `plans/2026-08-06-phase-1b-tree.md:16` — justified as open editing. ⚠ **Evidence corrected 2026-08-13:** this row cited `members/page.tsx:31` as user-facing copy. It is a **source comment** (`// Curators administer the tree; a member reads it.`) above `const isCurator`. No such sentence is rendered anywhere. | Nothing in the UI *claims* curators-only editing, so this is not a broken promise — it is an **unstated** rule. `/members` renders the raw enum (`{m.role}`, `page.tsx:51`) with no explanation, so a MEMBER has no way to learn what their role does or does not permit, and the honest answer today is "everything except member administration and Activity". |
| D2 | ⚠ **FIXED 2026-08-18** — undo is now curator-only, enforced in `_undoRevision` as its first statement and pinned by `tests/undo-role-gate.test.ts`. The decision and what it costs (D8 stands) are recorded in `docs/FOLLOWUPS-held-decisions.md`. Everything below describes the state before that fix and is kept for the record. **HELD 2026-08-14 — `docs/FOLLOWUPS-held-decisions.md`.** The D1 answer (open editing) inverts which side is the defect. **`undoRevisionAction` has no role gate.** `_undoRevision` never reads `ctx.role`; the wrapper is `runInTenant` only. | `undo.ts:611-625,764` | The curator check at `activity/page.tsx:59-61` guards the *page*; `undo-actions.ts:17` is an independently reachable POST. Any member handed a revision id — as the removal banner does at `details/page.tsx:92` — can undo any change in the tree. ⚠ **Note added 2026-08-18 (P2, this branch).** The curator-only undo boundary lives *entirely* in that page-level `notFound()` gate — its own comment at `activity/page.tsx:55-57` calls itself "the real guard." `src/lib/actions/undo.ts` (re-checked: `grep -n role src/lib/actions/undo.ts` matches only the word "admin" inside a comment at line 749, no `ctx.role` read anywhere) and `undo-actions.ts` (the Server Action itself) carry no role check of their own. That gap is **pre-existing, not introduced by P2** — this row already described it on 2026-08-14. What P2 changes is the stakes: Task 10's `MEMBERSHIP_ROLE_BLURB` (`src/app/(authed)/t/[slug]/members/role-label.ts`) now tells every reader on `/members` that a Curator, specifically, can "manage members and undo changes" — a user-facing promise resting entirely on the same page-level gate this row already flagged as the only guard. Worth closing before this reads as a broken promise rather than an unstated rule. |
| D3 | **`/api/auth/password/set` requires only a session.** No current-password proof, no rate limit, no session revocation. ⚠ **FIXED 2026-08-14 (`fbe96ab`).** setPassword requires the current password to replace one; rate limited per account and per IP; a successful change revokes every other session but keeps the current one. | `api/auth/password/set/route.ts:18` | A borrowed session becomes permanent independent credentials, and the owner is never signed out. |
| D4 | **A curator may suppress a `SELF` contact they cannot read**, not undoable from Activity. | `GATE-contacts.md:87-89,449-455` | Zero cost when curator == owner. With a second member, silent destruction of someone's private data. |
| D5 | **Contact ids are enumerable at `_updateContact`**, pinned by a test as accepted. | `GATE-contacts.md:437-440` | Tolerable only while every authenticated caller is trusted. |
| D6 | **`MEMBERS` is the default visibility for every new contact.** Still true 2026-08-13 — `schema.ts:278`, `.default('MEMBERS')`. | `GATE-contacts.md:84-89` (citation widened by one line 2026-08-13: the word "(default)" is on `:84`, not inside `:85-89`); `schema.ts:278` is the authority | With one member, "MEMBERS" is functionally private. With two it silently means "the whole tree," and the default was never re-evaluated against that. |
| D7 | **`contact_access` is written and never read.** No query, no page, no export. Still true 2026-08-13. | ⚠ **Evidence corrected 2026-08-13:** previously cited `details/_components/actions.ts:308`, a source comment. The verifiable form: `grep -rn contactAccess src/` returns exactly two hits — the import and the INSERT at `repos/contacts.ts:160` (⚠ **line corrected 2026-08-17:** cited as `:156` on 2026-08-13; `:156` is the `ContactAccessDenied` throw. The INSERT moved, the finding did not — this is the second time D7's *evidence* has drifted while its verdict held). Zero SELECTs, in `src/` or `scripts/`. | The reveal log is meaningless with one viewer and becomes the primary privacy control with two. Nobody has specified who reads it or when. |
| D8 | **Undo is curator-only, so a member cannot undo their own mistake.** | `GATE-person-details-tabs.md:143-147` | Compounds with the "Widowed" option that writes a death event for a third party (`GATE-second-relationship.md:52-58`). |
| D9 | **Member removal is a hard DELETE** — no `deleted_at`, no undo. | `GATE-tree-home-and-admin.md:26-28` | Irreversible destruction of another person's access. |
| D10 | **Promotion to curator is never announced** — "they find out by seeing Activity appear in their nav." Still true 2026-08-13. | `GATE-tree-home-and-admin.md:113-114` (was cited as `:111-114`, which is D11's bullet; split 2026-08-13) | Silent privilege grant. |
| D11 | **A removed member's name stays in `revision`**, which the append-only trigger makes unremovable by the app. Still true 2026-08-13. | `GATE-tree-home-and-admin.md:111-112` (see D10 — the two rows shared one citation until 2026-08-13); mechanism at `drizzle/0001_rls.sql:30-34` | Privacy exposure of a departed person, with no repair path short of an owner-run purge. Note the purge is possible: `revision_no_update` is a row-level `BEFORE UPDATE OR DELETE` trigger the owner can drop — see D18. |
| D12 | **`previewInvite` has no rate limit.** Still true 2026-08-13: `invites.ts:157` takes a bare token and calls no `assertRateLimit`, while `sendInvite` does (`:66`). ⚠ **FIXED 2026-08-14 (`66a03c7`).** Limited per IP, before the token is looked at. Per-IP not global — a global key would let one attacker lock out every real invitee. | `GATE-phase-1c.md:104`. ⚠ **Corrected 2026-08-13:** this row put *"the only traffic is the owner"* in quotation marks. **That sentence appears nowhere in the repo** — `grep -rn "only traffic" docs/` matches this file and nothing else. The gate doc records the deferral with a different rationale: *"(256-bit tokens, one indexed lookup)"*. | An unauthenticated, unthrottled public endpoint. |
| D13 | **Accept is four un-transactioned statements.** A mid-way failure burns the invite with the membership created; "recoverable via magic link." | `GATE-phase-1c.md:105-106` | "Recoverable" means the operator hand-repairs. With real relatives it is a support request to the only DBA. |
| D14 | **Any member may invite**, with no per-tenant cap. | `specs/2026-08-07-invites-design.md:37-38` | Any member grows the tenant with no curator involved. |
| D15 | ~~**Invite email HTML is unescaped**~~ — **FIXED 2026-08-07, in `6c2f9a2` ("fix: close multi-tenant membership check + escape invite email HTML"), six days before this file was written. This row was false on the day it was created.** | `src/lib/email/invite-mail.ts:11-18` defines `escapeHtml` (`&`, `<`, `>`, `"`, `'`) and `:39-41` applies it to all three interpolations — `inviterName`, `tenantLabel` (the escaped `treeLabel(tenantName)`), `personName` — before the `html` branch at `:42-47` uses them. The `text` branch at `:35-38` uses the raw values deliberately and correctly: it has no markup to inject into. `link` is never user-supplied: `actions/invites.ts:77,79` builds it from `BASE_URL` and the token `inviteRepo.create` minted at `invites/repo.ts:35` via `generateToken()` — `randomBytes(32).toString('base64url')` (`auth/tokens.ts:19-22`). Re-verified 2026-08-13 by reading the code, not the comment. Covered by `tests/invite-mail.test.ts`. | **Nothing. It was labelled "Step-11 blocker on its own" and was not a blocker.** Recorded, not deleted, because the failure mode is this file's subject: a deferral transcribed from `plans/2026-08-07-phase-1c-invites.md:744-749` (the plan that *scheduled* the fix) and never checked against the code that landed it. |
| D16 | **Removing a member from one tree ends their sessions everywhere.** Sessions carry no tenant. | `actions/members.ts:83-85` (comment acknowledges it) | Written for one tree. Becomes a cross-tenant side effect any curator can trigger at will. ⚠ **Diverged on purpose, 2026-08-18 (takedown branch).** `_removeMember` still revokes unconditionally, as this row describes. `takedownPersonAction` (`actions/takedown.ts`) does not: it revokes only when the affected account holds **no membership left anywhere**, and otherwise leaves other trees' sessions alone. Both are deliberate and each is right for its own operation — `_removeMember`'s subject is "your access to this tree just ended," where staying signed in elsewhere is not a hazard; takedown's subject is a privacy request, where signing someone out of an unrelated family's tree as a side effect is a real, if small, harm the spec (§3.4) explicitly chose to avoid. Recorded at both call sites per the spec's own instruction — see the comment beside `revokeAllSessions` in `members.ts` and the one in `takedown.ts`'s `takedownPersonAction`. |
| D17 | **Victim-keyed auth rate limits** — `pw:${email}`, `magic:email:${email}`, with insert-before-count so the window never drains under load. ⚠ **PREMISE WRONG, then FIXED 2026-08-14 (`66a03c7`).** magic.ts:23 has always had an IP key; this row never checked. The real defect was insert-before-count, which let refusals keep the window full indefinitely. Now counts first. | `current.ts:112`, `magic.ts:22`, `rate-limit.ts:13-16` | Self-inflicted-only with one user. With two, an unauthenticated attacker locks any known user out of two of the three front doors. The team chose the safe key for invites (`invites.ts:64-65`) and the opposite here. |
| D18 | **No repair path for corrupt data**, deferred because "production has zero person records today." **Partially true — overstated in two places, corrected 2026-08-13.** | `HANDOFF-phase-1b-gate.md:163-165` — note its subject is *already-committed graph cycles*, which a code audit cannot find. The `revision`-jsonb claim opposite was a different deferral spliced into the same row. | The premise expired at `GATE-phase-1b.md:168` (four people) and nobody re-checked; production holds **1** person as of 2026-08-13 (`specs/2026-08-13-multi-tenancy-foundation-design.md:23-36`, and the drill row counts in `runbooks/restore-drill.md`'s 08-12/08-13 entries), so it is non-zero and the deferral stands. ⚠ **"Permanently unrepairable" is false.** `revision_no_update` is a row-level `BEFORE UPDATE OR DELETE` trigger (`drizzle/0001_rls.sql:30-31`): it does fire for the owner, but the owner can drop it, and it does not fire on `TRUNCATE`. What is actually blocked is repair *by the app* — `app_rw` holds `INSERT, SELECT` only (`:34`). The same overstatement is flagged in `specs/2026-08-13-multi-tenancy-foundation-design.md:180-183`. |
| D19 | **The marriage-invariant audit query** was declared moot "because the tenant was emptied." | `FOLLOWUPS-union-editing.md:247-261` | Kept explicitly "for whenever a GEDCOM import lands." Every new tenant reintroduces the surface. |
| D20 | **`normalizePhoneE164` hardcodes `defaultCountry: 'US'`**, and it feeds `value_hash`. The hardcoding is still true. **The consequence stated here was already false when this row was written** — see opposite. | `src/lib/crypto/contact-crypto.ts:90-94` (was cited as `:79-96`, which is the doc comment); `GATE-contacts.md:596-633` (that section was rewritten the same day for the same reason) | ⚠ **"Rejects Irish and UK local numbers" is FALSE since `c2b3722` (2026-08-13, "every phone number saves, because a refused number is a lost one"), which landed hours before this file was written.** `normalizePhoneE164` now refuses nothing: `if (!parsed \|\| !parsed.isValid() \|\| parsed.ext) return raw.trim()`. `PhoneNumberError` no longer exists and must not come back (`contact-crypto.ts:6-16`). ⚠ **The planning consequence is therefore also wrong.** "The only cheap moment is inside the Part 1 re-hash pass" assumed every stored phone is canonical, so one re-hash could reinterpret them all. It cannot: an unrecognised number **bypasses canonicalisation entirely and hashes on its raw text**, exactly as ADDRESS does. Changing `defaultCountry` reinterprets only the recognised-but-ambiguous subset; the verbatim rows are unaffected by it and already carry the two-spellings-two-hashes cost (`contact-crypto.ts:84-89`). A re-hash pass is still the cheap moment for the **tenant-scoped HKDF** change (Part 1), but `defaultCountry` is no longer coupled to it. |

| D21 | **`_reissueInvite` is a revoke and a send with no transaction around them.** `inviteRepo` writes on the plain `db` handle, not on the caller's tenant tx, so the revoke commits before the send runs. A send-guard failure — person claimed or removed in the meantime, sender over the hourly cap — leaves the old invite cancelled with no replacement. **Added 2026-08-17** with the feature. | `src/lib/actions/invites.ts` — `_reissueInvite`, the `try` around `_sendInvite`; pinned by `tests/invite-reissue.test.ts` ("re-runs the send-time guards, and says the old link is gone when one fails"). | Same shape as D13, and the same mitigation: the error message tells the sender the old link is gone and to send a fresh invite. It is a dead invite, never a wrong one — the failure direction is safe. The test asserts the current, non-atomic behaviour deliberately, so making it atomic will fail that test rather than pass silently. |
| D22 | **A link-delivered invite has nothing proving it reached the invited address.** `deliver: 'link'` returns the accept token to the sender to text or mail themselves. Every guard is identical to the email path — the invite is still bound to `invite.email`, and `acceptInvite` still creates the `app_user` under that address — but under `deliver: 'email'` the delivery *is* the proof that whoever opens the link controls the address, and that proof does not exist here. Whoever opens the link becomes that person in the tree, holding an account keyed to an email they may not control. **Added 2026-08-17** with the feature, at the owner's explicit request. | `src/lib/actions/invites.ts` — the `InviteDelivery` doc comment and the `deliver === 'link'` branch. UI copy carrying the warning: `person/[id]/invite/_components/InviteForm.tsx`. Compare `acceptInvite`'s header comment, which states the possession-proves-control assumption the email path supplies. | The sender vouching for the recipient replaces the mail system doing it. That is the owner's own judgement to make for a relative whose phone number they know, and it is stated on screen at the moment of sending. It stops being one person's judgement the moment D14 (any member may invite) meets a member who mis-sends a link — the recipient of a wrong-number text gets a working account, not a dead one. Revisit alongside D14. |
| D23 | **Every member reads every pending invite's email address.** `listInvitesFor` used to split by role — a member saw only what they sent — and now returns `listForTenant` for everyone. So each member reads the address of everyone invited and not yet joined. That is a wider audience than the same datum gets as a `contact_method` row, which `mayReadContact` gates by `MEMBERS`/`CURATORS`/`SELF`; this list gates by tenant and nothing else. **Added 2026-08-17 at the owner's explicit request**, to fix a concrete confusion rather than on principle: because `_sendInvite` has no role check (D14), a member could always mint an invite and then not see it listed beside anyone else's, so two members inviting the same relative each saw only their own attempt and the second was refused as already-invited with the conflicting row invisible. | `src/lib/actions/invites.ts` — `listInvitesFor`. Pinned by `tests/invite-revoke.test.ts` ("shows a member every invite in the tenant, not only their own", plus the tenant-isolation case for a member). Row-level management gating: `invites/page.tsx` — `InviteRowView.canManage`. | The read widened; the writes did not. `_revokeInvite` and `_reissueInvite` still require sender-or-curator, and the page computes `canManage` per row so the buttons match the rule the server enforces rather than appearing and then refusing. The residue is disclosure only, and it is disclosure to people who are already members of the same family tree. Revisit alongside D14 and D22 — the three are one question about how much authority a MEMBER holds. |
| D24 | **An OPEN invite link is a pure bearer token.** `deliver: 'link'` with no address mints an invite whose `email` is NULL; whoever opens it and signs in with any account becomes that person in the tree. This goes further than D22, which at least bound the resulting account to an address the sender chose — here the sender chooses nobody, and `acceptOpenInvite` adopts whatever session the visitor arrives with. A forwarded, screenshotted, or mis-sent link is a working grant of that person's identity, including their `MEMBERS`-visible contact rows and (per D14) the ability to invite further people. **Added 2026-08-17 at the owner's explicit request**, after "just give me the link" was found to still demand an email. | `src/lib/actions/invites.ts` — `acceptOpenInvite` and the `isOpen` branch of `_sendInvite`; the two cross-refusal guards there are what keep this path separate from the addressed one. Pinned by `tests/invite-open.test.ts`, including "binds whichever account is signed in — the link is the only authority". Slot uniqueness: `invite_live_open_person_unique` (migration `0013_open_invites`). | Mitigated only by the 7-day TTL, one-live-link-per-person, and the fact that accepting still requires the visitor to authenticate as *somebody* — so the resulting account is at least a real, verified address, and the join is attributable. Not mitigated at all against the link reaching the wrong person: nothing checks who opens it, by construction. The UI says so at the moment of sending. Revisit with D14 and D22; if any of the three is tightened the other two should be reconsidered in the same pass. |
| D25 | **The Activity feed byline renders an unmasked account display name for a taken-down subject.** Takedown masks a taken-down person's `app_user.display_name` on three member-visible surfaces via `MASKED_DISPLAY_NAME` (`src/lib/domain/masked-name.ts`) — the members list (`tenantMembers`, `src/lib/auth/current.ts:151`), the invites list's "Invited by" column (`src/lib/invites/repo.ts:248`), and story bylines (`src/lib/db/queries/memories.ts:100`). A fourth surface does not: the Activity feed byline, built by `attachChangedByNames`, which reads `appUser.displayName` straight into `changedByName` with no takedown check at all. **Left deliberately, accepted at the final review, 2026-08-18.** | `src/lib/actions/undo.ts:449` (`attachChangedByNames`) and `:478` (`changedByName: r.changedBy ? (nameById.get(r.changedBy) ?? null) : null` — no `MASKED_DISPLAY_NAME` reference anywhere in the file). The accepted rationale: `/t/[slug]/activity` is curator-only — `src/app/(authed)/t/[slug]/activity/page.tsx:57`, `if (membership.role !== 'CURATOR') notFound()` — and today production has exactly one CURATOR, who is also the only account that can execute a takedown, so the feed shows them nothing they did not already know when they clicked the button. | That reasoning is single-curator-shaped, which is exactly the class this register's "Expire on the second USER" heading exists for — read literally here as "second **curator**." A second curator would see an unmasked account name on a takedown they did not initiate and might not otherwise be able to attribute. Not a leak of tree data — the taken-down person's record is still hidden everywhere else — but a leak of *which account* the subject holds, to a curator who did not act on the takedown. |
| D26 | **"An account cannot rejoin the tree while its takedown stands" is only half-enforced.** The masking in D25's three sites keys on `takedown.subject_user_id`, the account the cascade recorded for the person when it ran. `_sendInvite` refuses to invite the **target person** while they hold a live takedown (`src/lib/actions/invites.ts:68`, `if (await takedownRepo.liveFor(tx, input.personId))`), and `acceptInvite` / `acceptOpenInvite` refuse when an **existing membership row** is linked to a different person (`src/lib/actions/invites.ts:383` and `:464`, `already.linkedPersonId !== row.personId`). But the cascade **deletes** the membership row (`src/lib/actions/takedown.ts:166-169`, `await tx.delete(membership).where(...)`), so on the next accept for that same email there is no existing row for either guard to compare against. Nothing stops a curator re-inviting the same address **to a different person** while the original takedown stands — the invite and accept flow never check the invited/accepting account's id against a live `takedown.subject_user_id`. **Accepted at the final review, 2026-08-18.** | `src/lib/actions/invites.ts:68` (target-person guard), `:383` and `:464` (different-person guard, in `acceptInvite` and `acceptOpenInvite` respectively); `src/lib/actions/takedown.ts:166-169` (the membership delete inside the cascade transaction). | **Fails safe, not open.** The result is a fresh, legitimate membership for the re-invited person, whose account id still happens to equal the old `takedown.subject_user_id` — so D25's three masking sites would over-mask that now-live, unrelated identity (hide a name that need not be hidden) until the original takedown is retracted. It requires a deliberate curator action (re-inviting the same address to a different person, without retracting first), not an accident, and no data leaks either way. The fix, if ever wanted: refuse an invite to an email whose account id is a live `takedown.subject_user_id`. |

**What "still true, evidence holds" was checked against**, so the next auditor re-runs
rather than re-reasons: D2 — `undo.ts:611` `_undoRevision` takes `ctx` and never reads
`ctx.role`; its only wrapper is `runInTenant` (`:767`); `undo-actions.ts:17` `submitUndo`
is a `'use server'` export reachable independently of `activity/page.tsx:61`'s
`notFound()`. D3 — `password/set/route.ts:4-7` checks only `getCurrentUser()`, then
`:18` sets the password. D4/D5 — `GATE-contacts.md:449-455` and `:437-440`, both pinned
by tests. D8 — `GATE-person-details-tabs.md:143-147`. D9 — `GATE-tree-home-and-admin.md:26-28`.
D13/D14 — `GATE-phase-1c.md:105-106`, `specs/2026-08-07-invites-design.md:37-38`.
D16 — `actions/members.ts:83-85`, comment intact. D17 — `auth/current.ts:112`,
`auth/magic.ts:22` key on the email; `src/lib/rate-limit.ts:13-16` inserts before it
counts; `actions/invites.ts:64-66` keys on the *sender*. D19 — `FOLLOWUPS-union-editing.md:247-261`.

## "Not reachable from a browser"

Live instances, each defended on reachability rather than correctness:

- `_addEvent` accepts any event type for a PERSON subject — `FOLLOWUPS-union-editing.md:299-302`
- Duplicate `child_link` rows have no unique index
- `findSingleParentUnion` has no `ORDER BY`
- `story.audio_r2_key`, `media.exif`, `media_tag.bounding_box` are writable and unreachable

Precedent for why this reasoning fails: `contact_method.visibility` was decorative from
phase 0 until 2026-08-12 (`specs/2026-08-12-contacts-design.md:40-41`), and
`contactRepo.reveal` was unlogged and unauthorized for a week
(`plans/2026-08-05-phase-0-foundation.md:996`).

## Subsystems with no tenant story

Not deferrals exactly — work nobody has written down. Recorded here so the multi-tenancy
sequence does not silently omit them.

- **Media / R2 keys.** `media`, `media_tag` and `story.audio_r2_key` exist with RLS and
  **zero application code** — no upload, no repo, no serving route. `backup/r2.ts:27` is
  `getFromR2(key)` against one bucket with no tenant check. Choosing
  `t/<tenantId>/media/<uuid>` costs a paragraph now and an object-copy migration after the
  first upload.
- **Email is single-tenant end to end.** One global `EMAIL_FROM`, defaulting to Resend's
  shared sandbox sender (`mailer.ts:24`). No per-tenant sender, no bounce or complaint
  webhook, no suppression list, no unsubscribe — so one tenant's bad invites damage the
  shared domain reputation for all, with no signal. `mailer.ts:43,47` logs recipient
  addresses in plaintext.
- **Rate limiting has no tenant dimension**, and `rate_limit_hit` stores raw email
  addresses in plaintext with no RLS (created in `0002_free_trauma.sql:13`, after
  `0001_rls.sql`, and never added to it). Its only cleanup is inside the nightly backup
  job — if the cron stops, the table grows unbounded and every `count(*)` degrades
  (`rate-limit.ts:14-16` counts on every call). Adding `tenant_id` is additive and cheap
  now. *Corrected 2026-08-13: this said "in a swallowed try/catch". The catch is at
  `scripts/backup-nightly.ts:71-75` and it is deliberate and documented — a cleanup
  failure must not abort the backup — and it `console.error`s rather than swallowing. The
  real weakness is weaker and worth stating accurately: the failure surfaces only in a
  cron log nobody is alerted on.*
- **`session` and `magic_link` are never pruned.** Both hold email, IP and user-agent
  forever, both outside RLS.
- **`tenant.created_by` and `tenant.plan` have zero reads and zero writes.** Every
  `created_by` is NULL. Step 6 must write both — one line now, archaeology later.
- **Activity has no index for its own query.** `listRecentRevisions` (`undo.ts:455-457`)
  sorts by `changed_at` with no supporting index. *Corrected 2026-08-13: this said "the
  only revision index is `(tenant_id, table_name, record_id)`." There are two —
  `revision_tenant_record_idx` and the partial `revision_group_id_idx` (`schema.ts:326-327`)
  — but neither covers `changed_at`, so the conclusion is unchanged.* Fine at one tenant,
  a full scan per tenant later.
- **Permission predicates carry no tenant.** `ContactViewer` and `StoryViewer` are safe
  only because every caller is already inside a `withTenant` transaction — an invariant
  held by convention and tests, not types.
- **`membership.linked_person_id` is not a foreign key.** Nothing at the database level
  stops a membership in one tenant pointing at a person in another.
- **No component-test harness exists.** Every permission-dependent UI is verified only by a
  manual browser walk, and `GATE-contacts.md:695-698` records that the walk never used a
  MEMBER who is neither owner nor curator — the one viewer class multi-tenancy makes
  common. *(Citation corrected 2026-08-13 from `:654-667`, which is the restore-drill
  paragraph. The written-but-unrun walk that would close this is `docs/QA-contacts.md`,
  whose C-tier and `C6` do use an unrelated member.)*
