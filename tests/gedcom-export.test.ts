import { describe, it, expect, beforeAll } from 'vitest'
import { seedSullivanFixture, type SullivanRefs } from '@/lib/fixtures/sullivan'
import { exportTenantGedcom } from '@/lib/gedcom/export'
import { adminQuery, resetDomainTables } from './helpers/db'

let refs: SullivanRefs
let share: string
let archive: string
const TODAY = new Date('2026-08-05')

beforeAll(async () => {
  await resetDomainTables()
  refs = await seedSullivanFixture()
  share = await exportTenantGedcom(refs.tenantId, { mode: 'share', today: TODAY })
  archive = await exportTenantGedcom(refs.tenantId, { mode: 'archive', today: TODAY })
})

describe('gedcom exporter', () => {
  it('emits valid envelope', () => {
    expect(share.startsWith('0 HEAD')).toBe(true)
    expect(share).toContain('2 VERS 5.5.1')
    expect(share.trimEnd().endsWith('0 TRLR')).toBe(true)
  })

  it('emits all 18 people in both modes', () => {
    expect(share.match(/^0 @I\d+@ INDI$/gm)).toHaveLength(18)
    expect(archive.match(/^0 @I\d+@ INDI$/gm)).toHaveLength(18)
  })

  it('renders qualified dates', () => {
    expect(archive).toContain('2 DATE ABT 1850')
    expect(archive).toContain('2 DATE BET 1870 AND 1874')
    expect(archive).toContain('2 DATE BEF 1900')
    expect(archive).toContain('2 DATE AFT 31 MAR 1901')
    expect(archive).toContain('2 DATE (born at sea, year unknown)')
  })

  it('emits conflicting birth assertions (both 1923 and 1924 for Thomas)', () => {
    expect(archive).toContain('2 DATE 11 MAY 1923')
    expect(archive).toContain('2 DATE 1924')
  })

  it('emits all three of Joseph name variants', () => {
    expect(archive).toContain('1 NAME Joseph /Sullivan/')
    expect(archive).toContain('1 NAME Seosamh /Ó Súilleabháin/')
    expect(archive).toContain('1 NAME Joe //')
  })

  it('share mode suppresses living people dates; archive does not', () => {
    expect(archive).toContain('2 DATE 1 JUN 2015') // Mia's birth
    expect(share).not.toContain('2 DATE 1 JUN 2015')
    expect(share).not.toContain('2 DATE 1990')      // Liam
  })

  it('unknown-father union yields a FAM with WIFE and no HUSB', () => {
    const fams = archive.split(/^0 /m).filter((b) => b.includes(' FAM'))
    const bridgetFam = fams.find((b) => b.includes('1 WIFE') && !b.includes('1 HUSB') && b.includes('1 CHIL'))
    expect(bridgetFam).toBeDefined()
  })

  it('one-sided adoption emits PEDI adopted with per-parent note', () => {
    expect(archive).toContain('2 PEDI adopted')
    expect(archive).toMatch(/2 NOTE parent_a: BIOLOGICAL, parent_b: ADOPTED/)
  })

  it('sources emitted with QUAY', () => {
    expect(archive).toContain('1 TITL As told by Aunt Mary')
    expect(archive).toContain('3 QUAY 2')
  })

  it('place raw text preserved', () => {
    expect(archive).toContain('2 PLAC Ballydehob, Co. Cork, Ireland')
  })

  it('contact info appears in NEITHER mode', () => {
    for (const out of [share, archive]) {
      expect(out).not.toContain('2125550142')
      expect(out).not.toContain('emma@example.com')
    }
  })
})

// These two branches (ALWAYS_HIDE / hideEntirely, and union-event suppression
// when any partner is suppressed) aren't exercised by the base Sullivan
// fixture above: it seeds no ALWAYS_HIDE person and no event on the
// liam+emma union. Fresh fixture + direct SQL mutation, isolated in its own
// describe/beforeAll so the assertions above are untouched.
describe('gedcom exporter — privacy edge cases', () => {
  let privRefs: SullivanRefs
  let shareP: string
  let archiveP: string

  beforeAll(async () => {
    await resetDomainTables()
    privRefs = await seedSullivanFixture()
    await adminQuery(
      `UPDATE person SET privacy_override = 'ALWAYS_HIDE' WHERE id = $1`,
      [privRefs.people.mia],
    )
    await adminQuery(
      `INSERT INTO event
         (tenant_id, subject_type, subject_id, type, date_qualifier, date_precision, date_start, is_preferred)
       VALUES ($1, 'UNION', $2, 'MARRIAGE', 'EXACT', 'DAY', '2014-06-14', true)`,
      [privRefs.tenantId, privRefs.unions.liamEmma],
    )
    shareP = await exportTenantGedcom(privRefs.tenantId, { mode: 'share', today: TODAY })
    archiveP = await exportTenantGedcom(privRefs.tenantId, { mode: 'archive', today: TODAY })
  })

  function indiBlocks(out: string): string[] {
    return out.split(/^0 /m).filter((b) => / INDI$/.test(b.split('\n')[0]))
  }

  function famBlocks(out: string): string[] {
    return out.split(/^0 /m).filter((b) => / FAM$/.test(b.split('\n')[0]))
  }

  // Mia's name is replaced with 'Private /Private/' in share mode, so she
  // can't be located by name there — find her via the family structure
  // instead: Liam (not hideEntirely, name intact) -> the FAM where he's
  // HUSB -> its CHIL xref -> Mia's INDI block.
  function miaBlock(out: string): string {
    const liam = indiBlocks(out).find((b) => b.includes('1 NAME Liam /Sullivan/'))
    expect(liam, 'Liam INDI block').toBeDefined()
    const liamRef = liam!.split('\n')[0].split(' ')[0]
    const fam = famBlocks(out).find((b) => b.includes(`1 HUSB ${liamRef}`))
    expect(fam, 'liam+emma FAM block').toBeDefined()
    const chilLine = fam!.split('\n').find((l) => l.startsWith('1 CHIL '))
    expect(chilLine, 'CHIL line in liam+emma FAM').toBeDefined()
    const chilRef = chilLine!.split(' ')[2]
    const block = indiBlocks(out).find((b) => b.startsWith(`${chilRef} INDI`))
    expect(block, 'Mia INDI block').toBeDefined()
    return block!
  }

  it('ALWAYS_HIDE (hideEntirely) replaces name and drops all events in share mode', () => {
    const block = miaBlock(shareP)
    expect(block).toContain('1 NAME Private /Private/')
    expect(block).not.toContain('Mia')
    expect(block).not.toContain('Sullivan')
    expect(block).not.toContain('BIRT')
  })

  it('union event is suppressed in share mode when any partner is suppressed', () => {
    expect(shareP).not.toContain('2 DATE 14 JUN 2014')
  })

  it('archive mode leaves the ALWAYS_HIDE person and the union event unsuppressed', () => {
    const block = miaBlock(archiveP)
    expect(block).toContain('1 NAME Mia /Sullivan/')
    expect(block).toContain('BIRT')
    expect(archiveP).toContain('2 DATE 14 JUN 2014')
  })
})
