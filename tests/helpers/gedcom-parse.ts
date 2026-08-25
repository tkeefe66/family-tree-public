// Test-only GEDCOM parser: adapts the real `parse-gedcom` package's unist
// tree into the flat GNode shape our round-trip assertions want. This code
// exists purely so the round-trip test can exercise a genuine third-party
// parser against our exporter's output — never import from src/.
import { parse } from 'parse-gedcom'

export type GNode = { level: number; xref: string | null; tag: string; value: string; children: GNode[] }

// Shape of the unist nodes `parse-gedcom` actually returns (its own .d.ts
// types the tree as unist's generic `Parent`, which erases these fields —
// verified against runtime output instead of the types).
type GedNode = {
  type: string
  value?: string
  data?: { xref_id?: string; pointer?: string; formal_name?: string }
  children?: GedNode[]
}

function toGNode(node: GedNode, level: number): GNode {
  return {
    level,
    xref: node.data?.xref_id ?? null,
    tag: node.type,
    // `parse-gedcom` puts xref-shaped values (e.g. `@I1@`) in data.pointer
    // instead of .value; plain text values land in .value.
    value: node.data?.pointer ?? node.value ?? '',
    children: (node.children ?? []).map((c) => toGNode(c, level + 1)),
  }
}

export function parseGedcom(text: string): GNode[] {
  const root = parse(text) as unknown as { children?: GedNode[] }
  return (root.children ?? []).map((c) => toGNode(c, 0))
}
