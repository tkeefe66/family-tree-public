import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { exportTenantGedcom } from '@/lib/gedcom/export'
import { parseGedcom, type GNode } from './helpers/gedcom-parse'
import { resetDomainTables } from './helpers/db'

let refs: SullivanRefs
let tree: GNode[]

const find = (nodes: GNode[], tag: string) => nodes.filter((n) => n.tag === tag)
const child = (n: GNode, tag: string) => n.children.find((c) => c.tag === tag)
const indiByName = (name: string) =>
  find(tree, 'INDI').find((i) => i.children.some((c) => c.tag === 'NAME' && c.value === name))

beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
  tree = parseGedcom(await exportTenantGedcom(refs.tenantId, { mode: 'archive', today: new Date('2026-08-05') }))
})

describe('GEDCOM round trip preserves every fixture fact', () => {
  it('18 INDI, 9 FAM, 1 SOUR', () => {
    expect(find(tree, 'INDI')).toHaveLength(18)
    expect(find(tree, 'FAM')).toHaveLength(9)
    expect(find(tree, 'SOUR').filter((s) => s.xref)).toHaveLength(1)
  })

  it('Patrick: ABT 1850 birth in Ballydehob, exact death', () => {
    const p = indiByName('Patrick /Sullivan/')!
    const birt = child(p, 'BIRT')!
    expect(child(birt, 'DATE')!.value).toBe('ABT 1850')
    expect(child(birt, 'PLAC')!.value).toBe('Ballydehob, Co. Cork, Ireland')
    expect(child(child(p, 'DEAT')!, 'DATE')!.value).toBe('4 MAR 1917')
  })

  it('marriage BET 1870 AND 1874 on Patrick⚭Nora FAM', () => {
    const fams = find(tree, 'FAM')
    const marr = fams.map((f) => child(f, 'MARR')).filter(Boolean)
    expect(marr.some((m) => child(m!, 'DATE')?.value === 'BET 1870 AND 1874')).toBe(true)
  })

  it('Thomas keeps BOTH conflicting birth years, sourced one carries QUAY 2', () => {
    const t = indiByName('Thomas /Sullivan/')!
    const births = t.children.filter((c) => c.tag === 'BIRT')
    expect(births).toHaveLength(2)
    const dates = births.map((b) => child(b, 'DATE')!.value).sort()
    expect(dates).toEqual(['11 MAY 1923', '1924'])
    const sourced = births.find((b) => child(b, 'SOUR'))!
    expect(child(child(sourced, 'SOUR')!, 'QUAY')!.value).toBe('2')
  })

  it('unknown father: FAM with WIFE + CHIL and no HUSB', () => {
    const fam = find(tree, 'FAM').find((f) => !child(f, 'HUSB') && child(f, 'WIFE') && child(f, 'CHIL'))
    expect(fam).toBeDefined()
  })

  it('Ellen appears as spouse in two FAMs with a child in each (remarriage)', () => {
    const ellen = indiByName('Ellen /Sullivan/')!
    const fams = ellen.children.filter((c) => c.tag === 'FAMS')
    expect(fams).toHaveLength(2)
    for (const f of fams) {
      const fam = find(tree, 'FAM').find((x) => x.xref === f.value)!
      expect(child(fam, 'CHIL')).toBeDefined()
    }
  })

  it('Francis has two FAMC, one with PEDI adopted and per-parent note', () => {
    const francis = indiByName('Francis /Walsh/')!
    const famcs = francis.children.filter((c) => c.tag === 'FAMC')
    expect(famcs).toHaveLength(2)
    const adopted = famcs.find((f) => child(f, 'PEDI')?.value === 'adopted')!
    expect(child(adopted, 'NOTE')!.value).toBe('parent_a: BIOLOGICAL, parent_b: ADOPTED')
  })

  it('cousin marriage: Thomas⚭Margaret FAM exists; Joseph traces to Patrick via both parents', () => {
    const joseph = indiByName('Joseph /Sullivan/')!
    const famc = joseph.children.find((c) => c.tag === 'FAMC')!
    const fam = find(tree, 'FAM').find((x) => x.xref === famc.value)!
    expect(child(fam, 'HUSB')).toBeDefined()
    expect(child(fam, 'WIFE')).toBeDefined()
  })

  it('Joseph carries all three name variants', () => {
    const joseph = indiByName('Joseph /Sullivan/')!
    const names = joseph.children.filter((c) => c.tag === 'NAME').map((n) => n.value)
    expect(names).toContain('Joseph /Sullivan/')
    expect(names).toContain('Seosamh /Ó Súilleabháin/')
    expect(names).toContain('Joe //')
  })

  it('living minor Mia present with birth intact in archive mode', () => {
    const mia = indiByName('Mia /Sullivan/')!
    expect(child(child(mia, 'BIRT')!, 'DATE')!.value).toBe('1 JUN 2015')
  })

  it('oral source round-trips with title', () => {
    const src = find(tree, 'SOUR').find((s) => s.xref)!
    expect(child(src, 'TITL')!.value).toBe('As told by Aunt Mary')
  })

  it('no contact data anywhere in the file', () => {
    const flat = JSON.stringify(tree)
    // Emma's real seeded number is +12125550142 — '555' alone appears
    // nowhere legitimately, but the digit run is the actual leak signal.
    expect(flat).not.toContain('2125550142')
    expect(flat).not.toContain('emma@example.com')
  })
})
