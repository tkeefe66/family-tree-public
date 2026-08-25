# Tree interaction — gate

Four changes to the click paths people actually use, deployed as `f9ffd2a` on
2026-08-11. No design doc: each came from a specific complaint about the live
app rather than from a planned piece of work.

---

## What shipped

**Clicking a person in `/tree` selects instead of navigating.** Every glance at
a relative used to cost a page load — the delay that made the chart feel slow to
move around in. A click now selects instantly and a panel beside the chart
offers their tree, their full record, and the four add actions.

**Remove from the tree** is on a person's own page, not only under Details &
history.

**The add-relative question names both people.** "Who is this parent?" read as
asking again about the person you had just chosen; it is now "Who is Thomas
Keefe's parent?" with options that answer it.

**A union with no visible partners no longer strands a marker.** Both parents
soft-deleted leaves a union that still has children, so it survived the
empty-union filter with nothing to draw at the top of it and defaulted its
junction to x=0 — a dot in the chart's corner trailing a line to children
several generations below.

## Automated

- `npx tsc --noEmit`, `npm run lint`, `npm run build` — clean.
- `npm test` — 666 passing.
- `LaidOutUnion.junction` became nullable, which turned the assumption into a
  type error at every site that made it: both layouts, the renderer, and three
  test files. That is the point of putting it in the type rather than in a
  default.

## In a browser

**13/13 on the selection panel**, at 1440px and 390px:

- Clicking a card does not navigate; the panel names who was picked.
- Selecting someone else moves the mark rather than adding a second.
- A drag pans without changing the selection.
- Panel actions navigate; every one clears the 44px tap floor.
- At 390px a tap selects, the panel sticks to the bottom, and the page does not
  scroll sideways.
- **With JavaScript off, all 29 cards are still working links.**

**6/6 on the remove button and the reworded question**, including that
dismissing the confirm leaves the person in place.

**17/17 unchanged on the focus page** (`scripts/qa-viewport.js`) — the shared
components moved and the renderer was rewired, so a green unit suite was not
sufficient evidence on its own.

## The bug worth recording

The first version of the click interception used the **bubble** phase, and
navigated anyway. `next/link` handles its own click and pushes the route, so a
handler on an ancestor in the bubble phase runs after the navigation is already
under way and `preventDefault` arrives too late. It has to be capture phase with
`stopPropagation`.

This is the kind of failure that looks like it works: the handler ran, the state
updated, and the page changed underneath it.

## Design notes

- **The cards stay real `next/link` anchors** and the panel intercepts their
  clicks, rather than the chart rendering buttons. That is what keeps the whole
  thing working with JavaScript off, keeps Tab and Enter reaching every person,
  and leaves modifier-clicks to the browser — someone asking for a new tab means
  it.
- **Remove sits on its own row below a rule**, measured at 117px clear of the
  last Add button. Everything above adds a relative; this one takes a person
  away, and on a phone a destructive control a thumb-width from four
  constructive ones is a mis-tap waiting to happen.
- **One delete path, not two.** `DangerZone` moved to the shared components
  directory and gained a label; the details page and the person page run the
  same soft delete.
- **`/tree` breaks out of the shell's 42rem reading column.** That width suits
  forms and a person's page; for a whole family it left the canvas about 330px
  once the panel took its share.

## NOT verified

- **Touch on `/tree` beyond a tap.** Drag-to-pan and pinch on the whole-tree
  view specifically were not exercised; the components are shared with the focus
  page, which is verified for both.
- **A screen reader on the panel.** `aria-live="polite"` announces the selected
  name and the chosen card carries `aria-current`, asserted mechanically. Nobody
  has listened to it.
- **The panel at a very large tree.** All checks ran against 29 people.
