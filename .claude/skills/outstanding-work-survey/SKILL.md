---
name: outstanding-work-survey
description: Use when asked what work is outstanding, unfinished, deferred, or next in the family-tree repo — "what's left", "where did we leave off", "what plans do we have", "what should I pick up" — or when resuming after a gap, or before writing a new plan or spec here.
---

# Outstanding-Work Survey (family-tree)

**REQUIRED BACKGROUND:** Use `resuming-unfinished-work` for the method. This skill
adds only what is local: where this repo parks open work, and why you cannot trust
what it says there.

## Where open work is parked

Six doc families, and **`GATE-*` is not the only one** — `HANDOFF-*` holds several
open items including an unapproved skill proposal.

| Family | Holds |
|---|---|
| `docs/GATE-<branch>.md` | What shipped per branch, plus deferrals and unverified claims |
| `docs/DEFERRALS-*.md` | **The register of deferrals resting on "nobody else has an account yet."** Cross-cuts every other family and gates opening signup, so a survey that skips it misses the highest-stakes open work in the repo |
| `docs/HANDOFF-*.md` | Parked follow-ups, human-only actions, open proposals |
| `docs/FOLLOWUPS-*.md` | Items blocked on a product decision |
| `docs/OPS-*.md` | Production interventions whose effects still show in the app |
| `docs/runbooks/` | Whether a thing is a deployed service or a manual procedure |
| `docs/QA-*.md` | Manual walks that are written but may never have been run |

`DEFERRALS-*` needs the **hardest** verification of the six, not the least: its rows
are transcribed from other docs, so they inherit those docs' staleness *and* add a
copy. The 2026-08-13 audit found two of twenty rows false on the day the file was
written — one of them labelled a hard blocker and fixed six days earlier — plus six
citations pointing at the wrong line or at a source comment quoted as user-facing
copy. Its own header now carries a dated verdict table; read that before the rows,
and re-verify anything you intend to act on.

## Do not grep for known headings — dump them all

The heading vocabulary here is inconsistent and drifts. An earlier version of this
skill shipped a five-pattern grep that found **5 of roughly 20** sections: it used
`Known, accepted` (comma) which matches none of the 8 `## Known and accepted`
headings, it was case-sensitive against `NOT VERIFIED` while three files say
`## NOT verified` and one says `## Still NOT verified`, and its `GATE-*` glob could
not reach `HANDOFF-*` at all.

So enumerate instead of predicting:

```bash
grep -rn '^## ' docs/*.md docs/runbooks/*.md
```

`DEFERRALS-*` parks its work in **table rows, not headings**, so this sweep sees its
four section headings and none of its twenty items. Read the tables.

Read every heading that sounds like unfinished business. It is a short list and the
cost of scanning it is far below the cost of a pattern that silently finds a quarter.

## Then verify each item before reporting it

**`GATE-*` docs have no completion markers and are never re-edited.** Nothing in them
records that an item was later fixed, so a survey that repeats them over-reports open
work badly. Confirmed examples: `GATE-phase-1c.md`'s deferred list contains items
since closed by `drizzle/0006_invite_live_email_unique.sql` and by `changeMemberRole`
in `src/lib/actions/members.ts`; `GATE-person-profile.md`'s entire "Deferred" opener
(union editing) shipped.

`FOLLOWUPS-*` is the opposite and needs its own care: completions are marked
`DONE <date> (sha)` **inline in the body**, under headings that still read `Open` or
`Worth doing`. Grepping headings alone overcounts.

Before reporting any item as open: grep for the symbol, run the check, or look for the
migration. One command usually settles it.

## Check for verification artifacts on disk

`.superpowers/mobile-check/` and `.superpowers/prod-check/` hold screenshots from
past QA walks. Their mtimes can postdate the merge whose gate doc calls the same
thing unverified — that is how `GATE-person-details-tabs.md` came to list 390px and
the Personality tab as never walked when both had been shot. Compare file mtimes
against the relevant merge commit before repeating a `NOT verified` claim.

`.superpowers/sdd/<date>-<feature>/` holds per-task ledgers; its absence is good
evidence a plan is genuinely unstarted.

Free evidence in the same spirit: Railway's `web` build runs `next build`, so a
successful deployment closes any gate item claiming the build was never run.

## Repo-specific gotchas

| Thing | Reality |
|---|---|
| `web` service | Autodeploys every push to `main` |
| `backup` service | Deploys via `railway up`; **its deployments carry no `commitHash`**, so the one-liner in `railway-cli` throws on it rather than answering |
| Railway CLI default | `backup`, not `web` — pass `--service web` explicitly |
| Restore drill | A **quarterly manual runbook**, not a service. Diff `docs/runbooks/restore-drill.md`'s log against migrations landed since; grants and RLS changes trigger a re-run |
| Component tests | None exist — devDeps are vitest only, no jsdom/RTL/playwright. A green suite says nothing about client behavior |
| Lint | One known pre-existing warning in `tests/rls-isolation.test.ts`; zero *errors* is the bar |
| Dependabot CI | A PR can fail only at `Secret scan` (gitleaks 403 under dependabot's read-only token) with every test passing. Check which *step* failed before calling a bump broken |

No counts appear in this skill on purpose. The previous version said "ten of twelve
plans" and was wrong the next day.
