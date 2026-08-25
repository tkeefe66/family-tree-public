# The whole-tree view — design

The focus page draws four fixed bands: grandparents, parents, this generation,
children. That covers "who is this person" and, as the click-through model
confirms, you can walk anywhere from it — your aunt is on your mother's page,
her husband is on hers.

What it cannot do is show the family *at once*. Aunts, uncles and cousins are
never on your own chart, and no amount of panning reveals them, because
`getFocusBundle` never loads them. Seeing the family as one shape needs a
different query, a different layout, and its own route.

This adds that view. The focus page is untouched.

---

## Decisions taken

| Question | Decision |
|---|---|
| Replace the person page, or add a view? | **Add.** "Tree" in the nav becomes the whole-family chart; person pages keep their focused window |
| Who appears | **Everyone** in the tenant, including branches linked only by marriage and people not yet linked to anyone |
| Coping with size | Pan, zoom, fit — the island that already exists |
| Scale target | A thousand people is a **ceiling to not fall over at**, not near-term data |
| Sequencing | Whole tree first; search and virtualization are a **separate** later piece, driven by measurements taken here |

---

## 1. Two views, one renderer

```
getFocusBundle  → TreeGraph    → layoutTree       ─┐
                                                   ├→ TreeChart(layout, …)
getFamilyGraph  → FamilyGraph  → layoutWholeTree  ─┘
```

`TreeChart` becomes a pure renderer over an already-computed layout: cards,
marriage bars, dashes for ended relationships, junction links, the sr-only
structure, and the pan/zoom island. Both views draw identically because both
draw through the same component — which is also what stops them drifting apart
as either changes.

Its props move from `{ graph }` to:

```ts
type TreeChartProps = {
  layout: TreeLayout
  people: Record<string, PersonCard>
  unions: TreeUnion[]
  focusId: string | null
  /** Screen-reader label for a generation band, or null for none. */
  bandLabel: (band: number) => string | null
}
```

`TreeUnion` needs no change — it already carries partners, status, marriage,
type and `childIds`, with no band assumption anywhere in it. Only `TreeGraph`'s
three banded arrays are specific to the focus view, and they stay there.

`TreeLayout` loosens in exactly one way: `band` becomes `number` rather than
`0 | 1 | 2 | 3`. The focus layout keeps emitting 0–3.

## 2. The query

```ts
export type FamilyGraph = {
  people: Record<string, PersonCard>
  unions: TreeUnion[]
}

export async function getFamilyGraph(tx: TenantTx): Promise<FamilyGraph>
```

Four batched reads for the whole tenant, no per-person queries: live people
(through the existing `buildCards`, which already batches names and events),
live unions, all child links for those unions, and the union events feeding
`deriveUnionStatus`.

**Deliberately not filtered.** A person with no unions and no child links is
still in `people`, and the layout draws them as a single-card island. Someone
entered but not yet connected must never silently vanish — that is the whole
point of "everyone".

The empty-union rule from the focus view (`isEmptyUnion`) still applies: a union
with no children and fewer than two visible partners carries no information and
is dropped. Here it takes its natural form, since there is no focus person whose
presence in a slot confuses the count.

**Cleanup carried along:** `buildCards` gets exported. `src/lib/db/queries/union.ts`
already reimplements it because it was unexported —
`docs/FOLLOWUPS-union-editing.md` calls that the highest-value cleanup on its
list — and this adds a third caller. Adding a field to `PersonCard` currently
means remembering to change two places; after this, one.

## 3. Generations must be computed

The hard part, and the reason this is a new layout function rather than a wider
`layoutTree`. Four fixed bands become as many generations as the data has, and
nothing in the data says which is which.

### Partners first, then longest path

Not a fixed-point relaxation — a two-stage pass that terminates by
construction:

1. **Contract partners.** Union-find over every union's two partners. Each
   resulting component is one generation by definition: a couple sits level.
2. **Layer the component DAG.** For each union whose partners form component
   `X`, and each child in component `Y`, add edge `X → Y`. Layer by longest
   path in topological order: `layer(Y) = max(layer(X) + 1)` over all parent
   components `X`, or 0 with none.
3. `generation(person) = layer(component(person))`.

Longest path, not shortest: a person with a grandparent on one side and a parent
on the other must sit below both, and shortest path would place them beside
their own parent.

**Why this shape rather than iterating to a fixed point:** the iterative version
is easy to write and hard to be sure about — you have to argue it converges.
Contracting partners first makes the remaining graph a plain DAG over
components, and a DAG has a topological order, so one pass is provably enough.

### The case that makes it interesting

Partners genuinely a generation apart — an uncle marrying a niece — are already
representable and do occur in real genealogy. Contraction puts them in one
component, so they are drawn level and the niece's generation is pulled up to
her husband's. Her siblings stay where they were, so the line from her parents
to her runs one band shorter than theirs.

That is a **visual compromise, not a data change**, and it is the honest one: a
chart with a fixed row per generation cannot draw a couple both level and at
different depths. Recorded here so it is not rediscovered as a bug.

### Corrupt data must not blank the page

A cycle in the component DAG means someone is their own ancestor.
`assertNoCycleForEdge` and `assertNoCycleForUnionPartner` prevent that on every
write path, so it should be unreachable — but a chart that throws a 500 on bad
data is worse than one that draws it oddly.

Kahn's algorithm; anything still unprocessed when the queue empties is in a
cycle. Those components are placed one layer below the deepest resolved layer,
in id order, and the count is returned on the layout as `cyclicComponents` so
the page can say so rather than quietly lying.

## 4. Horizontal placement

Per connected component, left to right, with a gap between components:

**Amended after implementation.** What follows was the design; it did not
survive contact with a real tree, and the shipped algorithm is different in two
ways worth recording.

*`componentOf` had to become a second union-find.* The partner-contraction in §3
groups a couple and nothing else, which is right for deciding generations and
wrong as a definition of "family". Using it for placement drew one lineage as
fourteen unrelated households, each laid out from its own origin with a gap
between. Placement now uses a separate disjoint-set that merges parent-child
links as well.

*Positions are reserved, not corrected.* Steps 2 and 4 below — walk down
assigning x, then centre each couple over their children — feed each other:
centring moves a couple, the collision pass moves their neighbours, which moves
the next family. On a 29-person tree that produced a chart 13,788 units wide,
about 475 per person for a card 176 wide. The shipped version places a family's
children first, learns the span they occupy, and centres the couple over exactly
that, so nothing outside the span ever moves. Same tree: 5,032 units, 174 per
person.

The original steps, for the record:

1. **Order roots** — the lowest-generation members of the component, sorted by
   display name then id, so the picture is stable between loads. (The same
   determinism problem the focus view already hit with unordered child links.)
2. **Walk down.** For each union, place its children left to right in
   `childIds` order; recurse. First visit wins a person's x, which is what keeps
   one person one card when a cousin marriage makes them reachable twice.
3. **Collision pass per generation**, left to right, pushing right — the same
   pass `placeAncestorBand` already does for the focus view.
4. **Centre bottom-up.** Each union's partners centre over their children where
   that does not collide.

Crossings are accepted, exactly as in the focus view: the graph is a DAG, and a
crossing line *is* the cousin marriage. No edge routing.

Single-card islands — people with no relationships yet — are components of one,
placed after the connected ones.

## 5. Accessibility

"Grandparents / Parents / This generation / Children" does not generalize.
"Generation 6" tells a screen-reader user nothing about their family.

Bands are labelled **relative to the viewer**, whose own person is known from
`membership.linkedPersonId`:

| Offset from viewer | Label |
|---|---|
| 0 | Your generation |
| −1 | Your parents' generation |
| −2 | Your grandparents' generation |
| −3 | Your great-grandparents' generation |
| beyond −3 | *N* generations above you |
| +1 | Your children's generation |
| +2 | Your grandchildren's generation |
| beyond +2 | *N* generations below you |

With no linked person — a member who has not been connected to the tree —
labels fall back to "Generation *N*", counting from the top. Stated plainly
rather than pretending to a relationship that is not recorded.

Cards keep their "Child of X and Y" sentence, and DOM order stays
generation-by-generation, left to right. The `<svg>` stays `aria-hidden`.

## 6. Route and navigation

- **`/tree`** — the new whole-family chart.
- The nav's "Tree" link points at `/tree` instead of `/app`.
- `/app` keeps its existing job — resolve the viewer to a person and redirect —
  because every post-add redirect already relies on it.
- The viewer's own card carries the existing `emphasis` treatment, so their
  focused page is one tap from the whole chart.
- A tenant with no people renders `/app`'s existing cold-start empty state
  rather than an empty canvas, and a user with no membership is redirected as
  every other authed page already does.

## 7. Scale, measured rather than asserted

A synthetic fixture builds a tree of *N* people — a branching family with
several generations, cousin marriages, and a disconnected in-law branch.

Measured and **written into the gate document as real numbers**:

- `layoutWholeTree` wall time at 100 / 500 / 1000 people.
- Rendered DOM node count, and how it behaves on a 390 px viewport.
- The width in abstract units at 1000 people, and the scale that would require.

Two different ceilings, reported separately: where it stops being **fast**, and
where it stops being **readable**. The second will arrive first — at a thousand
people, fit-to-screen is the family's shape, not its names.

A test asserts the layout stays under a stated time budget for 1000 people, so
a later change that makes it quadratic fails rather than merely feeling slow.

## 8. Testing

**`layoutWholeTree` — generations (pure, no database):**

- A three-generation chain lands on 0, 1, 2.
- Siblings share a generation; their children share the next.
- Longest path wins: a person with a parent in one branch and a grandparent in
  another sits below both.
- A couple is always level, including the uncle-and-niece case, and the niece's
  siblings do not move.
- Two disconnected families both start at generation 0 and do not overlap.
- A person with no relationships is their own component and is drawn.
- A cycle in the data does not throw; the members land in a band and
  `cyclicComponents` is non-zero.

**`layoutWholeTree` — placement:** no two cards overlap; every stub lands within
its sibling bar; components do not overlap; the same graph lays out identically
twice.

**Query:** everyone appears, including an unlinked person; empty unions are
dropped; a soft-deleted person is absent and their union's slot reads null.

**Renderer:** the focus page renders unchanged after the props refactor — the
existing focus tests are the regression net for that.

## Out of scope

- **Person search**, and **viewport virtualization**. The next piece, driven by
  §7's numbers.
- **Collapsing branches.** Rejected for now: it would mean the tree you see is
  never quite the whole tree, which is the opposite of the request.
- **Changing the focus page.** Its layout, query and four bands stay exactly as
  they are.
- **Repairing existing data** — split couples, unordered siblings.
