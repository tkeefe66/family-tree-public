import { withTenant } from '@/lib/db/tenant'
import { computeLivingStatus } from '@/lib/domain/living'
import { renderGedcomDate } from './date'
import { gatherSnapshot, type GedcomSnapshot } from './snapshot'
import type { Event, FamilyUnion, Person } from '@/lib/db/repos'

const QUAY = { UNVERIFIED: 0, LOW: 1, MEDIUM: 2, HIGH: 3 } as const
const PERSON_EVENT_TAG: Record<string, string> = {
  BIRTH: 'BIRT', DEATH: 'DEAT', BURIAL: 'BURI', IMMIGRATION: 'IMMI',
  NATURALIZATION: 'NATU', RESIDENCE: 'RESI', MILITARY: 'EVEN',
  OCCUPATION: 'OCCU', EDUCATION: 'EDUC', OTHER: 'EVEN',
}
const NAME_TYPE_TAG: Record<string, string | null> = {
  BIRTH: 'birth', MARRIED: 'married', RELIGIOUS: 'religious',
  NICKNAME: 'aka', ANGLICIZED: 'aka', ALTERNATE: 'aka',
}

// Deterministic ordering for xref assignment and record emission: created_at
// then id as a tiebreaker (rows inserted in the same DB transaction can share
// an identical now()-derived created_at in Postgres, since now() is frozen
// per-transaction — the id tiebreaker keeps output stable across runs).
function byCreated<T extends { createdAt: Date; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
}

// Same ordering, then stably moves preferred rows first (Array#sort is a
// stable sort per spec, so ties keep their created-order).
function preferredFirst<T extends { createdAt: Date; id: string; isPreferred: boolean }>(rows: T[]): T[] {
  return byCreated(rows).sort((a, b) => Number(b.isPreferred) - Number(a.isPreferred))
}

// Emit one line, folding long values into CONC/CONT per GEDCOM 5.5.1.
function line(out: string[], level: number, tag: string, value?: string) {
  if (value === undefined || value === '') { out.push(`${level} ${tag}`); return }
  const segments = value.split('\n')
  segments.forEach((seg, i) => {
    let tagNow = i === 0 ? tag : 'CONT'
    let levelNow = i === 0 ? level : level + 1
    while (seg.length > 200) {
      out.push(`${levelNow} ${tagNow} ${seg.slice(0, 200)}`)
      seg = seg.slice(200); tagNow = 'CONC'; levelNow = i === 0 ? level + 1 : levelNow
    }
    out.push(`${levelNow} ${tagNow} ${seg}`)
  })
}

// Emit a level-0 record-open line: `0 @I1@ INDI` / `0 @F1@ FAM` / `0 @S1@ SOUR`.
function record(out: string[], xref: string, tag: string) {
  out.push(`0 ${xref} ${tag}`)
}

/** GEDCOM's SEX tag admits only M/F/U. Anything else must collapse to U rather
 * than emit a non-standard value other tools would misread. Lossy by
 * necessity: GEDCOM 5.5.1 has no representation for the others. */
export function gedcomSex(value: Person['sexAtBirth']): 'M' | 'F' | 'U' {
  return value === 'M' || value === 'F' ? value : 'U'
}

export function buildGedcom(snap: GedcomSnapshot, opts: { mode: 'share' | 'archive'; today: Date }): string {
  const out: string[] = []
  const iRef = new Map<string, string>()
  const fRef = new Map<string, string>()
  const sRef = new Map<string, string>()
  byCreated(snap.persons).forEach((p, i) => iRef.set(p.id, `@I${i + 1}@`))
  byCreated(snap.unions).forEach((u, i) => fRef.set(u.id, `@F${i + 1}@`))
  byCreated(snap.sources).forEach((s, i) => sRef.set(s.id, `@S${i + 1}@`))

  const placeById = new Map(snap.places.map((p) => [p.id, p]))
  const eventsBySubject = new Map<string, Event[]>()
  for (const e of snap.events) {
    const list = eventsBySubject.get(e.subjectId) ?? []
    list.push(e); eventsBySubject.set(e.subjectId, list)
  }
  const status = (p: Person) => computeLivingStatus({
    person: p, events: (eventsBySubject.get(p.id) ?? []), today: opts.today,
  })

  // HEAD
  line(out, 0, 'HEAD'); line(out, 1, 'SOUR', 'FAMILYTREE'); line(out, 1, 'GEDC')
  line(out, 2, 'VERS', '5.5.1'); line(out, 2, 'FORM', 'LINEAGE-LINKED')
  line(out, 1, 'CHAR', 'UTF-8'); line(out, 1, 'SUBM', '@SUB1@')
  record(out, '@SUB1@', 'SUBM'); line(out, 1, 'NAME', 'Family Tree Export')

  const emitEvent = (level: number, tag: string, e: Event) => {
    line(out, level, tag, tag === 'EVEN' ? (e.description ?? undefined) : undefined)
    const d = renderGedcomDate(e)
    if (d) line(out, level + 1, 'DATE', d)
    const pl = e.placeId ? placeById.get(e.placeId) : undefined
    if (pl) line(out, level + 1, 'PLAC', pl.rawText)
    if (e.sourceId && sRef.has(e.sourceId)) {
      line(out, level + 1, 'SOUR', sRef.get(e.sourceId))
      const src = snap.sources.find((s) => s.id === e.sourceId)!
      line(out, level + 2, 'QUAY', String(QUAY[src.confidence]))
    }
  }

  // INDI records
  for (const p of byCreated(snap.persons)) {
    const st = status(p)
    const suppress = opts.mode === 'share' && st.suppress
    record(out, iRef.get(p.id)!, 'INDI')
    // names
    const names = preferredFirst(snap.names.filter((n) => n.personId === p.id))
    if (opts.mode === 'share' && st.hideEntirely) {
      line(out, 1, 'NAME', 'Private /Private/')
    } else {
      for (const n of names) {
        line(out, 1, 'NAME', `${n.given ?? ''} /${n.surname ?? ''}/`.trim())
        const t = NAME_TYPE_TAG[n.type]
        if (t && !(n.isPreferred && n.type === 'BIRTH')) line(out, 2, 'TYPE', t)
        if (n.type === 'ANGLICIZED') line(out, 2, 'NOTE', 'anglicized')
      }
    }
    line(out, 1, 'SEX', gedcomSex(p.sexAtBirth))
    // events (skip entirely when suppressed)
    if (!suppress) {
      const evs = preferredFirst(eventsBySubject.get(p.id) ?? [])
      for (const e of evs) emitEvent(1, PERSON_EVENT_TAG[e.type] ?? 'EVEN', e)
    }
    // family links (always emitted, even when suppressed)
    for (const cl of snap.childLinks.filter((c) => c.personId === p.id)) {
      if (!fRef.has(cl.unionId)) continue
      line(out, 1, 'FAMC', fRef.get(cl.unionId))
      const rels = [cl.relationshipToParentA, cl.relationshipToParentB]
      if (rels.includes('ADOPTED')) line(out, 2, 'PEDI', 'adopted')
      else if (rels.includes('FOSTER')) line(out, 2, 'PEDI', 'foster')
      if (rels.some((r) => r !== 'BIOLOGICAL')) {
        line(out, 2, 'NOTE', `parent_a: ${cl.relationshipToParentA}, parent_b: ${cl.relationshipToParentB}`)
      }
    }
    for (const u of byCreated(snap.unions.filter((u) => u.partnerAId === p.id || u.partnerBId === p.id))) {
      line(out, 1, 'FAMS', fRef.get(u.id))
    }
  }

  // FAM records
  const personById = new Map(snap.persons.map((p) => [p.id, p]))
  const husbWife = (u: FamilyUnion): { husb?: string; wife?: string } => {
    const a = u.partnerAId ? personById.get(u.partnerAId) : undefined
    const b = u.partnerBId ? personById.get(u.partnerBId) : undefined
    const result: { husb?: string; wife?: string } = {}
    for (const p of [a, b]) {
      if (!p) continue
      if (p.sexAtBirth === 'F' && !result.wife) result.wife = iRef.get(p.id)
      else if (!result.husb) result.husb = iRef.get(p.id)
      else result.wife = iRef.get(p.id)
    }
    return result
  }
  for (const u of byCreated(snap.unions)) {
    record(out, fRef.get(u.id)!, 'FAM')
    const hw = husbWife(u)
    if (hw.husb) line(out, 1, 'HUSB', hw.husb)
    if (hw.wife) line(out, 1, 'WIFE', hw.wife)
    for (const cl of snap.childLinks.filter((c) => c.unionId === u.id)) {
      if (iRef.has(cl.personId)) line(out, 1, 'CHIL', iRef.get(cl.personId))
    }
    const anyPartnerSuppressed = [u.partnerAId, u.partnerBId].some((id) => {
      const p = id ? personById.get(id) : undefined
      return p && opts.mode === 'share' && status(p).suppress
    })
    if (!anyPartnerSuppressed) {
      for (const e of preferredFirst(eventsBySubject.get(u.id) ?? [])) {
        emitEvent(1, e.type === 'MARRIAGE' ? 'MARR' : e.type === 'DIVORCE' ? 'DIV' : 'EVEN', e)
      }
    }
  }

  // SOUR records
  for (const s of byCreated(snap.sources)) {
    record(out, sRef.get(s.id)!, 'SOUR')
    line(out, 1, 'TITL', s.title)
    if (s.citation) line(out, 1, 'NOTE', s.citation)
    if (s.url) line(out, 1, 'NOTE', s.url)
  }

  line(out, 0, 'TRLR')
  return out.join('\n') + '\n'
}

export async function exportTenantGedcom(
  tenantId: string,
  opts?: { mode?: 'share' | 'archive'; today?: Date },
): Promise<string> {
  const snapshot = await withTenant(tenantId, gatherSnapshot)
  return buildGedcom(snapshot, { mode: opts?.mode ?? 'share', today: opts?.today ?? new Date() })
}
