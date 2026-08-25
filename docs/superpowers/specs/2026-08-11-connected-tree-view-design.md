# Connected tree view — design

The focus person's page (`/person/[id]`) is the screen the whole app orbits
around, and today it does not read as a family tree. It renders four
independent, horizontally-scrolling rows of tiles. Nothing is drawn between
them: a reader cannot see which parents are a couple, which sibling belongs to
which parent union, or which children came from which partner. The partner's
name in a children-group header is the only link, and it is a word, not a line.

This design replaces that layout with an actual genealogy chart — couples
joined by a marriage bar, a drop from each marriage to a sibling bar, stubs up
to each child — drawn on a pan/zoom surface.

Scope stays the four generation bands the page already covers. This is a
rendering and query-shape change, not a new traversal depth.

---

## What prompted it

Three specific complaints, from a screenshot of a QA tree:

1. **No connections.** "there is not 'tree connections' across people … just
   listing the spouse isn't enough, what happens when this tree scales out, we
   need connection points like reading a visual family tree design."
2. **Partner status is invisible.** `QA Spouse` and `QA 2` sit side by side as
   equals. One is a current partner and one is historic, and the page says
   nothing about which.
3. **A phantom family.** A "Partner not recorded" children-group appears
   alongside two named partners, with no children under it.

All three are addressed here. (3) turns out to be a real `family_union` row
with `partner_b_id` null and no live child links — see
[Empty unions](#empty-unions).

---

## Decisions taken

| Question | Decision |
|---|---|
| Layout ambition | Connected chart **on a pan/zoom canvas** |
| Canvas scope | Bounded focus view (4 bands), panned — not the whole tenant |
| Rendering | Layout computed **server-side**; a thin client island adds pan/zoom |
| Former partners | Line style **and** status text (redundant encoding) |
| Empty unions | Hidden when they carry no partner **and** no children |
| Mobile | One layout everywhere; the viewport scrolls both axes |

---

## 1. Query layer: keep the union structure

### The problem

`getFocusBundle` currently returns:

```ts
parents: PersonCard[]
grandparents: PersonCard[]
siblings: PersonCard[]
unions: { unionId, partner, marriage, type, children }[]
```

The first three are flat, deduped arrays. **Which grandparent couple produced
which parent is discarded. Which parent union each sibling belongs to is
discarded.** An edge that does not exist in the data cannot be drawn on screen.
No amount of CSS fixes this; the bundle has to stop flattening.

The fourth field is closer — it is already union-shaped — but it collapses the
union to "the other partner", which is the right shape only for the focus
person's own unions, not for ancestor unions where neither slot is the focus.

### The new shape

```ts
/** A union's standing, derived from data the query already loads. */
export type UnionStatus = 'CURRENT' | 'DIVORCED' | 'WIDOWED' | 'ENDED'

export type TreeUnion = {
  unionId: string
  /** By slot, not by "the other one" — an ancestor union has no focus person
   *  in it, so there is no "other" to be relative to. Either may be null. */
  partnerAId: string | null
  partnerBId: string | null
  marriage: MarriageDetails | null
  type: FamilyUnion['type']
  status: UnionStatus
  /** Ordered; the layout places children left-to-right in this order. */
  childIds: string[]
}

export type TreeGraph = {
  focusId: string
  /** Every person the chart draws, stored exactly once. */
  people: Record<string, PersonCard>
  grandparentUnions: TreeUnion[]  // produce the parents
  parentUnions: TreeUnion[]       // produce the focus person and siblings
  focusUnions: TreeUnion[]        // produce the children
}
```

Parentage is now an edge: person `X` appears in union `U`'s `childIds`. That
set *is* the connector list the renderer draws.

`TreeGraph` replaces `parents`, `grandparents`, `siblings`, and `unions` on
`FocusBundle`. `focus`, `maritalStatus`, `maritalStatusIsDerived`, and
`maidenName` are unchanged.

### Why ids, not embedded cards

A person can appear in two unions in the same band (a parent who is also a
partner in a cousin marriage). Embedding `PersonCard` objects would store them
twice and invite the renderer to draw them twice. The by-id `people` map makes
"one person, one node" a property of the data rather than a rule the renderer
has to remember.

This also *simplifies* the existing cousin-marriage guarantee. Today
`profile-queries.test.ts` asserts exactly 4 grandparents, not 8, and that
holds because of explicit `dedupe()` calls on flattened id arrays. Under
`TreeGraph` the shared grandparent union appears once in `grandparentUnions`
with two entries in `childIds`, and the two parents resolve to the same
`people` entries. The dedup becomes structural.

### Status derivation

`getFocusBundle` already loads everything needed and throws it away per-union:
`familyUnion.isCurrent`, `divorcedUnionIds` (from `loadUnionEvents`), and
`partnersWithDeath` (from `loadPeopleWithDeath`). All three exist solely to
feed `deriveMaritalStatus`, which reduces them to one person-level status.

Per-union status, in a new pure helper beside `deriveMaritalStatus` in
`src/lib/domain/marital-status.ts`:

```ts
export function deriveUnionStatus(facts: UnionFacts): UnionStatus {
  if (facts.hasDivorceEvent) return 'DIVORCED'
  if (facts.partnerHasDeath) return 'WIDOWED'
  if (!facts.isCurrent) return 'ENDED'
  return 'CURRENT'
}
```

Ordering note: `DIVORCED` outranks `WIDOWED` here, the reverse of
`deriveMaritalStatus`, and deliberately. At person level, widowhood is the
better word for someone's present state. At union level, the question is how
*this* union ended — a divorced couple where one later dies ended in divorce.

`ENDED` covers `is_current = false` with no divorce event on record: a
partnership that ended without one, or a marriage whose divorce was never
entered.

`UnionFacts` already carries all four inputs and needs no change.

### Empty unions

A union is **empty** when it has `childIds` empty **and fewer than two visible
partners**. It carries no information, and it is what produced the "Partner
not recorded" group in the screenshot.

The "fewer than two" wording matters and the obvious phrasing is wrong. "Both
slots empty" would not catch the actual case: in the screenshot's phantom
union the focus person *is* `partner_a`, so one slot is very much occupied.
What makes it carry nothing is that there is no second person and no child —
it asserts only that Tom exists, which the page already says. By the same
rule a union holding two visible partners and no children stays: that is a
recorded marriage, and the marriage itself is the information.

Two ways one arises, both real:

- `_addChildToPerson` with no co-parent creates a union with
  `partner_b_id: null` (`family.ts`, the `findSingleParentUnion` branch). If
  that child is later soft-deleted, the union survives with nothing in it.
- A partner person is soft-deleted. `loadCardMap` filters soft-deleted people,
  so the slot resolves to nothing while the union row stays live — exactly the
  case `unionLine`'s doc comment describes for a widowed person.

**Rule: the query drops empty unions from `TreeGraph`.** A union with children
but no visible partner is *not* empty and stays, drawn as an unknown-parent
node — single-parent families and soft-deleted spouses are both real records
whose children must remain reachable.

Filtering in the query, not the renderer, keeps "what the chart shows" a
property of one testable function. It is scoped to `TreeGraph`:
`getPersonBundle`'s `ownUnions` is untouched, so the details page and the
union page still see every union, and a hidden empty union stays reachable and
deletable there. Nothing is soft-deleted; no row the user did not ask to
delete is destroyed.

---

## 2. Layout: a pure function

`src/lib/domain/tree-layout.ts`

```ts
export function layoutTree(graph: TreeGraph): TreeLayout
```

No DOM, no React, no measurement. Coordinates in abstract units. The current
layout lives entirely in CSS and cannot be tested; this one is a pure function
over data and is unit-tested directly.

### Primitives

| Primitive | Geometry |
|---|---|
| Person node | fixed `W × H` card at `(x, y)` |
| Marriage bar | horizontal segment joining two partner cards |
| Union junction | the marriage bar's midpoint |
| Drop | vertical, junction → sibling bar |
| Sibling bar | horizontal, spanning the children's centres |
| Stub | vertical, sibling bar → a child's top edge |

A union with one visible partner has no bar; its junction sits under that
card. A union with one child has no sibling bar; the drop and stub are one
line.

### Algorithm

Four fixed generation bands, each at a constant `y`. Widths assigned
bottom-up:

1. A union's subtree width is `max(partner cards + bar, sum of children
   subtree widths + gutters)`.
2. Children are placed left-to-right in `childIds` order within that span.
3. The union's marriage bar is centred over the children's midpoint.
4. One left-to-right pass shifts any overlapping sibling subtree right.
5. The focus person's centre is recorded as `anchor`, so the viewport can
   open centred on them.

Four bounded bands means one pass suffices — no iterative relaxation.

### Known limitation: crossings

This is a DAG, not a tree. A person can be a child of one union and a partner
in another, and a cousin marriage makes two parents share grandparent unions.
Tidy-tree layout assumes disjoint subtrees; this graph does not have them.

**Lines will cross, and that is correct.** A crossing line *is* the cousin
marriage. No layered edge-routing is built. If crossings ever become
unreadable in a real tree, that is a follow-up with real cases to test
against, not a speculative feature now.

### Constraint this forces: fixed card size

Coordinate math needs known card dimensions before render. `PersonCardTile`
gains a fixed-size variant for chart use.

This is a real behavioural change. Today a long name
("Christopher Fitzgerald-Sullivan") wraps freely and the tile grows. In the
chart it gets a fixed box, a two-line clamp, and a `title` attribute carrying
the full name. Names longer than two lines truncate visually — the full text
stays in the DOM and in the accessible name, so nothing is lost to a screen
reader or to search.

The 18px type floor is not negotiable and is not touched; the box is sized
around it.

---

## 3. Rendering

One `<svg aria-hidden="true">` carrying every connector, with absolutely
positioned real `<a>` cards layered over it, both inside a `.canvas` element
sized to the layout's bounds.

Not `<foreignObject>`: the cards stay genuine links with real Atkinson text at
the 18px floor, selectable, and reachable by the keyboard.

### Visual language

All from existing tokens in `src/app/ui/tokens.css`; no new colors.

- **Current union** — a double marriage bar: two 1px `--color-border-strong`
  strokes 3px apart. The `═` of a printed genealogy chart.
- **Ended union** (`DIVORCED` / `WIDOWED` / `ENDED`) — a single 2px stroke with
  `stroke-dasharray: 6 5`, plus a text line beneath the bar: `Divorced 1998`,
  `Widowed`, or `Former partner`. The line style and the words are redundant
  on purpose, so the distinction survives greyscale printing, low vision, and
  a screen reader.
- **Descent lines** (drop, sibling bar, stub) — always solid
  `--color-border-strong`. Descent is never "former".
- **Union junction** — a small ring that *is* the link to `/union/{id}`,
  replacing today's "With QA Spouse" text link. Wrapped in an invisible 44px
  hit target so it clears the tap floor.
- **Focus person** — the existing `emphasis` treatment, unchanged.

Adoption (`child_link.relationship_to_parent_a/b`) is deliberately **not**
styled. A second dash vocabulary would collide with the ended-union dash and
teach the reader that dashed means two different things. Out of scope; a
follow-up if it is wanted.

### Accessibility

Absolute positioning decouples visual position from DOM order, so DOM order is
chosen freely: cards are emitted **band by band, left to right** — reading
order.

- An `sr-only` heading opens each band (`Grandparents`, `Parents`,
  `This generation`, `Children`), preserving today's landmark structure.
- Each card carries an `sr-only` relationship sentence
  (`Child of Diana Keefe and Michael Keefe`).
- The `<svg>` is `aria-hidden` — it is decoration; every relationship it draws
  is stated in text.

No duplicated shadow markup. The screen-reader experience must not regress
against today's page, which is the main risk an absolutely positioned canvas
introduces.

---

## 4. Pan/zoom island

`TreeViewport` — a client component wrapping the server-rendered canvas as
`children`. The server computes the layout and ships finished markup; the
client only applies a transform. This keeps the codebase's server-first shape
and keeps `layoutTree` testable as a pure function.

- `transform: translate(x, y) scale(k)` on the canvas element.
- **Pointer Events** for drag — one code path for mouse, trackpad, and touch.
- Two-pointer pinch to zoom.
- `⌘/Ctrl + wheel` to zoom. **Plain wheel scrolls the page**; hijacking it
  would trap the reader and strand the summary and action row below the chart.
- 48px `+` / `−` / `Reset` buttons (`--control-height`) so zoom is reachable by
  keyboard and without fine pointer control.
- Opens centred on `layout.anchor`, scale clamped to `[0.4, 1.5]`.
- `prefers-reduced-motion` — no inertia, no animated recentre.

**No-JS behaviour:** the viewport is `overflow: auto`. Without the island the
chart is still fully drawn, fully readable, and reachable by scrolling. The
island is an enhancement, never the thing that makes the page work.

Clicking a person navigates to `/person/{id}` exactly as today; the chart
re-renders centred on them.

---

## 5. What is removed

From `src/app/(authed)/person/[id]/page.module.css`: `.row`, `.rowLabel`,
`.rowTiles`, `.rowTilesCompact`, `.unionGroups`, `.unionGroup`, `.unionLabel`,
`.unionChildren`, `.noChildren`.

From `page.tsx`: the four `<section>` row blocks.

Kept unchanged: the `?added=` banner and its maiden-name prompt, the summary
card, and the action row. The banner's `newMarriage` lookup moves from
`unions.find(u => u.partner?.id === …)` to a search of `graph.focusUnions` for
a `MARRIAGE`-typed union with the added person in either slot.

`unionLine` in `person/labels.ts` keeps its role — the chart's marriage caption
is the same string — but its `'Partner not recorded'` fallback is now only
reachable for a union that has children and no visible partner, which is the
case it was written for.

This replaces the entire visual layer of the app's central screen. It is the
largest UI change since the page was built.

---

## 6. Testing

**`layoutTree` (pure, `tests/tree-layout.test.ts`):**

- No two person nodes overlap.
- Every child's stub lands within its union's sibling bar.
- A union with one child produces a straight line, not a zero-width bar.
- A union with one visible partner puts the junction under that card.
- The cousin-marriage fixture places the shared grandparent union exactly once.
- `anchor` is the focus person's centre.

**Query (`tests/profile-queries.test.ts`, extended):**

- `TreeGraph` shape: each band's unions, `childIds` membership, `people`
  holding each person once.
- The existing 4-grandparents assertion, re-expressed against
  `grandparentUnions`.
- `deriveUnionStatus` per branch, including the divorce-outranks-death case.
- An empty union is absent from `TreeGraph` — specifically the focus-person
  case, where one slot holds the focus person and the other is null. The
  naive "both slots null" rule passes every other test and fails this one.
- A partner-less union **with** children is present.
- A two-partner union with **no** children is present.
- `getPersonBundle.ownUnions` still returns the empty union — the filter is
  scoped to the chart.

**Rendering (`tests/smoke.test.ts` or a new page test):** the page renders for
a person with no relatives at all, and for the cousin-marriage fixture.

---

## Out of scope

- Adoption / non-biological link styling.
- Layered edge routing to avoid crossings.
- Expanding beyond the four bands without a navigation.
- Any change to `getPersonBundle`, the details page, or the union page.
- Cleaning up or deleting existing empty union rows.
