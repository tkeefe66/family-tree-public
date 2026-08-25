# The person details page, rebuilt around who someone was — design

**This spec covers Project 1 of four.** Projects 2–4 (per-category capture,
voice memories, photos) are sketched at the end and get their own specs.

---

## The complaint

The details page records the binary skeleton of a life — born, married, died —
and nothing about the person. Its one content section is called **Facts**, which
is both wrong (much of it is guesswork nobody can confirm) and cold. Everything
sits on one long scroll: Facts, Names, Marital status, History, Danger zone.
Adding anything means picking a type from a dropdown and filling the same four
generic boxes whatever you picked.

Three separate problems, and only the first is about layout:

1. **There is nowhere to put a person.** No hobbies, no character, no stories, no
   sayings. The schema has had a `story` table since the beginning; no code has
   ever touched it.
2. **"Facts" asserts certainty the record doesn't have.** A birth year someone
   guessed from a headstone renders identically to one off a certificate.
3. **The page is an editor, not a page.** A permanently open add-form, an "Edit"
   disclosure under every row, and a revision log that members have no use for.

## What the schema already had

Four fully-designed tables that no application code touches:

| Table | Columns that matter here |
|---|---|
| `story` | `subjectType`/`subjectId`, `title`, `bodyText`, `authorUserId`, `aboutYear`, `audioR2Key`, `transcript` |
| `media` | `r2Key`, `mime`, `caption`, taken-date fields, `uploadedBy` |
| `media_tag` | photo → person, with a `boundingBox` for faces |
| `source` | where a claim came from; `event.sourceId` already points at it |

`story.authorUserId` is the byline. `story.aboutYear` puts a memory in time.
`story.audioR2Key` + `transcript` mean recorded voice was anticipated. All four
are already in `DOMAIN_TABLES`, so RLS covers them with no new work, and
`src/lib/backup/r2.ts` runs a working R2 client in production every night.

This design therefore adds three columns and builds UI for tables that exist.
It does not introduce a data model.

---

## Decisions taken

| Question | Decision |
|---|---|
| Navigation | Underline tabs, pinned name and dates above them |
| Tabs | Info · Personality · Stories (Photos joins in Project 4) |
| Default tab | Info |
| Below 900px | Tab row scrolls sideways with a fade edge |
| Info layout | Labelled rows, not chronological |
| Names, marital status | Rows inside Info, not sections of their own |
| History section | Deleted, not gated |
| Remove this person | Below the tabs, outside the tab system |
| Naturalization | Leaves the add picker, keeps its data |
| `OTHER` | Survives as "Something else" |
| Voice recordings | Play inline under their prompt — no separate tab |

Two of these deserve their reasoning recorded.

**The History section is deleted rather than made curator-only.** `/app/activity`
already renders the same revision log and already refuses non-curators
(`activity/page.tsx:59`). Gating the section in place would leave two curator-only
views of one log. The undo path for a *removed person* is unaffected — that
banner reads history directly in `page.tsx` and stays.

**Tabs are a real cost, taken deliberately.** Today a family member scrolling
past sees the whole record. Tabs hide three-quarters of it behind a click, which
is exactly why the page will feel calmer — and it means the default tab is the
one most people will ever read. Info is the default because it is the tab that
has content today for every person in the tree.

---

## 1. The tab shell

`page.tsx` keeps its data fetch and renders a tab bar plus one panel.

**Tabs are a URL query parameter** (`?tab=personality`), not client state. Three
reasons, in order of weight: a tab becomes linkable, so "look at Grandpa's
stories" is a URL someone can text; the back button behaves; and each panel stays
a server component, so no tab's data is fetched for a reader who never opens it.
The bar is `<Link>`s, so Next.js still navigates client-side.

An unknown or absent `tab` value falls back to Info rather than 404ing — a
mistyped URL should land somewhere sensible.

Markup is a `<nav>` of links, not ARIA tabs. The WAI tab pattern requires arrow-key
roving focus and `aria-selected` on elements that are not links; these *are* links
to distinct URLs, and describing them as tabs to a screen reader while they behave
as navigation is worse than describing them as what they are. The active link
carries `aria-current="page"`.

**The bar is data-driven.** A tab is `{ key, label, href, count }`, and Photos is
added by appending an entry in Project 4 — not by editing markup in three places.

**Below 900px** the bar is a horizontally scrolling flex row with
`scroll-snap-type: x proximity` and a right-edge mask. At 390px with the app's
18px floor about three labels are visible; the mask is what says there are more.
Labels never shrink — the font floor is not negotiable on this page.

## 2. Info

Labelled rows: a left column naming the category, a right column holding the
value. Grouped under three quiet headings — **Names**, **Vitals**, **Life**.

| Row | Source |
|---|---|
| Known as | the preferred `person_name` |
| Nickname / Birth name / Religious name / … | remaining `person_name` rows, by type |
| Born · Died · Buried | `event` of type BIRTH / DEATH / BURIAL |
| Married | derived marital status + the union's partner |
| Lived · Worked · Served · School · Came from | RESIDENCE / OCCUPATION / MILITARY / EDUCATION / IMMIGRATION |
| Naturalized | NATURALIZATION, rendered only when a record exists |
| Something else | OTHER, free label |

**Which empty rows show.** A core set — Born, Died, Lived, Worked, School —
renders even when empty, as *"Not recorded yet — add it"*, because that is the
strongest available nudge to fill a gap. Every other category appears only once it
has content. Without that split, a newly added person opens on twelve empty rows
and reads as a form to complete rather than a page about someone.

**Competing assertions survive.** The row shows the preferred assertion by
`pickPreferred`'s existing rule (flagged `is_preferred`, else oldest — unchanged).
Any others render beneath it as a smaller "also recorded" line, as they do today.
This page still offers no way to merge or resolve them; that remains a later phase.

**Editing.** Clicking a row's value opens the edit form in place. The permanent
per-row "Edit" disclosure is gone — it is what made the page read as administrative.

**Adding.** One "+ Add information" control at the bottom, plus each empty core
row being its own affordance — its "Not recorded yet — add it" copy is a link to
that control, which is a closed `<details>` until something opens it. The Names
group carries its own "+ Add a name" disclosure for the same reason: a name
variant is added, never edited in place, so it is a group affordance rather than
a row one. No add form is ever mounted open — a blank form standing between two
rows of a person's life is what this page is getting away from. The type picker
stays in this project; replacing it with per-category forms is Project 2.

The picker does not offer Marriage or Divorce. Both belong to a union
(`/union/[id]`), which is the only place "married to / divorced from whom" is
answerable, and a person-subject wedding has no partner to name. Records of
either that already exist still render — removing an input never removes data.

## 3. Personality and Stories

Both render `story` rows for the person, grouped by a new `prompt` column.

```
Personality           Stories
  LIKE    What were they like?        STORY   (one heading per story,
  FUN     What did they do for fun?            from story.title)
  SAYING  Things they always said
```

Each entry shows its body, a byline from `authorUserId` → `app_user.displayName`,
optionally `aboutYear`, and a "not certain" tag when flagged. A prompt with no
entries still renders its question with an invitation beneath it — **the empty
state is the feature**, and a page for someone nobody has written about yet should
be four questions asking to be answered, not a blank shell.

Prompts are set in the display serif so they read as questions being asked rather
than form labels.

**Several answers to one prompt is the normal case, not a conflict.** Three people
describing the same person differently is the point; nothing here resolves or
merges, unlike the event rows above.

**Who may edit what.** Any member may add. The author may edit or remove their own
entries; curators may edit or remove any. This is an assumption — nobody specified
it — and it is the conservative reading: a memory is someone's own words, so
another member silently rewriting it would be worse than the alternative.

**Removal is soft.** `story` has no soft-delete columns today; this adds them, in
keeping with the standing rule that nothing in this app is destroyed.

## 4. Uncertainty

A boolean on both `event` and `story`. When set, the entry renders with a quiet
"not certain" pill — not a warning colour, not an error. It is the honest answer to
the word "Facts": some of this is guesswork, and the page could not say so.

Deliberately *not* modelled as a confidence scale. `source.confidence` already
exists for sourced claims; this is the cruder, human question — does anyone
actually know? — and a three-point scale would invite a precision nobody has.

## 5. What moves and what goes

| Today | After |
|---|---|
| `FactsList` + `AddFactForm` + `EditFactForm` | Info panel components |
| `NamesList`, `MakePreferredButton` | rows inside Info |
| `MaritalStatusForm` | a row inside Info |
| `HistoryList` | deleted |
| `DangerZone` | unchanged, moved below the tab panel |

`_components/` will hold more files than the four-file page it replaces. That is
intended: one component per panel plus a shared tab bar, each small enough to hold
in view, rather than one file that renders a whole page.

---

## Schema changes

Three columns and one enum. All additive, all defaulted, none rewriting a row.

```sql
CREATE TYPE story_prompt AS ENUM ('LIKE', 'FUN', 'SAYING', 'STORY');
ALTER TABLE story ADD COLUMN prompt story_prompt NOT NULL DEFAULT 'STORY';
ALTER TABLE story ADD COLUMN is_uncertain boolean NOT NULL DEFAULT false;
ALTER TABLE story ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by uuid;
ALTER TABLE event ADD COLUMN is_uncertain boolean NOT NULL DEFAULT false;
```

`story` holds no rows in production — checked against the live database on
2026-08-11, not inferred from the absence of code — so the `prompt` default is a
formality rather than a backfill decision.

The JSONB `attributes` column on `event` belongs to Project 2 and is deliberately
not included here, so this project ships without a migration that touches the
table every existing person depends on.

## Testing

- **Story actions**: add, edit, remove for author and curator; refusal when a
  member edits someone else's entry; soft delete leaves the row and hides it.
- **Query layer**: memories grouped by prompt with bylines resolved; a person with
  no stories returns every prompt empty rather than an empty list, since the
  panels render prompts, not rows.
- **Info assembly**: the preferred assertion wins per category; extra assertions
  appear as "also recorded"; a category with no events yields the empty-row marker
  only for the core five.
- **Tab routing**: an unknown `?tab=` value renders Info; each known value renders
  its own panel.
- **The existing suite stays green untouched.** `person-labels`, `profile-marital`,
  `maiden-name`, `actions-person` and `audit-regression` all cover data this page
  reads. If one needs editing, the change reached further than intended.
- **Browser**: both breakpoints, tab row scrolling at 390px, and the empty state
  for a person with nothing recorded — the state this design is most about.

## Out of scope

- Per-category capture forms and the `event.attributes` column (Project 2).
- Recording, uploading and transcribing audio (Project 3). The columns exist;
  nothing creates a recording and **nothing plays one**. Where `hasAudio` is set,
  `MemoriesPanel` announces "A recording — transcript below." and renders the
  transcript in place of the body. It deliberately builds no player: a control
  that cannot play anything is worse than the sentence that says so.
- Photos, upload and face tagging (Project 4).
- Resolving or merging competing assertions — still a later phase.
- `source` UI. Events still carry `sourceId`; nothing here adds a way to create
  one. **Correction after the fact:** the old `FactsList` showed "per <source
  title>" on an also-recorded line, and the Info tab's labelled rows do not — so
  the display this spec promised to keep was in practice dropped along with that
  component. Surfacing sources again is open work, not a shipped feature.
- `person.notes`, which is captured on the create form and rendered nowhere. It
  overlaps "What were they like?" and should probably be migrated into a story or
  dropped — but deciding that is not this project.

## The projects after this one

2. **Per-category capture** — JSONB `attributes` on `event`, a field registry per
   category, and the type picker replaced by clicking the category you want to fill.
3. **Voice memories** — record from a phone, store in R2, play inline, transcript.
   Needs decisions this spec does not make: automatic transcription versus typed,
   and what a 90-second upload does on rural cellular.
4. **Photos** — upload, gallery, tagging, over `media` and `media_tag`.
