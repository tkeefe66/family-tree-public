import { withTenant } from '@/lib/db/tenant'
import { db } from '@/lib/db/client'
import { tenant } from '@/lib/db/schema'
import {
  personRepo, nameRepo, unionRepo, eventRepo, placeRepo, sourceRepo, contactRepo,
} from '@/lib/db/repos'
import type { TenantTx } from '@/lib/db/tenant'

/** Who the fixture records as the author of everything it seeds.
 *
 *  A fixed uuid rather than a real `app_user` row on purpose: `revision.
 *  changed_by` and `*.created_by` carry no foreign key, and inserting an
 *  account here would show up in every test that counts members or lists
 *  users. It resolves to no display name, which is correct — the fixture is
 *  not a person. Tests that need an attributable author create their own
 *  `app_user` and pass its id (see tests/undo.test.ts).
 *
 *  Exported so a test can assert against the same value instead of
 *  re-typing it. */
export const SEEDED_BY = 'f1c70000-0000-4000-8000-000000000001'

export type PersonKey =
  | 'patrick' | 'nora' | 'james' | 'maryOBrien' | 'robert' | 'kate' | 'ellen' | 'daniel'
  | 'bridget' | 'george' | 'francis' | 'alice' | 'thomas' | 'margaret' | 'joseph'
  | 'liam' | 'emma' | 'mia'

export type UnionKey =
  | 'patrickNora' | 'bridgetUnknown' | 'jamesMary' | 'robertKate' | 'ellenDaniel'
  | 'ellenGeorge' | 'thomasMargaret' | 'josephLine' | 'liamEmma'

export type SullivanRefs = {
  tenantId: string
  /** The tenant's URL slug. Returned, not just generated, because routes and
   *  server actions are addressed by slug now — a test that drives the real
   *  action pipeline needs the same name the URL would carry. */
  slug: string
  people: Record<PersonKey, string>
  unions: Record<UnionKey, string>
}

// Tenant creation is an infrastructure write (no RLS): direct insert.
async function createTenant(opts: { legacyOpenInvites?: boolean } = {}): Promise<{ id: string; slug: string }> {
  const [t] = await db.insert(tenant).values({
    name: 'Sullivan Family', slug: `sullivan-${crypto.randomUUID().slice(0, 8)}`,
    legacyOpenInvites: opts.legacyOpenInvites ?? false,
  }).returning()
  return { id: t.id, slug: t.slug }
}

async function addPerson(tx: TenantTx, tenantId: string, opts: {
  given: string; surname: string; sex: 'M' | 'F' | 'U'
}): Promise<string> {
  const p = await personRepo.create(tx, { createdBy: SEEDED_BY, tenantId, sexAtBirth: opts.sex })
  await nameRepo.add(tx, {
    createdBy: SEEDED_BY,
    tenantId, personId: p.id, type: 'BIRTH',
    given: opts.given, surname: opts.surname, isPreferred: true,
  })
  return p.id
}

export async function seedSullivanFixture(
  opts: { legacyOpenInvites?: boolean } = {},
): Promise<SullivanRefs> {
  const { id: tenantId, slug } = await createTenant(opts)
  return withTenant(tenantId, async (tx) => {
    const people = {} as Record<PersonKey, string>
    const unions = {} as Record<UnionKey, string>

    // --- Generation 0 ---
    people.patrick = await addPerson(tx, tenantId, { given: 'Patrick', surname: 'Sullivan', sex: 'M' })
    people.nora = await addPerson(tx, tenantId, { given: 'Honora', surname: 'Kelly', sex: 'F' })

    const ballydehob = await placeRepo.create(tx, {
      createdBy: SEEDED_BY, tenantId, rawText: 'Ballydehob, Co. Cork, Ireland',
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.patrick, type: 'BIRTH',
      dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: '1850-01-01',
      dateText: 'abt. 1850', placeId: ballydehob.id, isPreferred: true,
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.patrick, type: 'DEATH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1917-03-04', isPreferred: true,
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.nora, type: 'DEATH',
      dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: '1900-01-01',
      dateText: 'before 1900', isPreferred: true,
    })

    unions.patrickNora = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.patrick, partnerBId: people.nora, type: 'MARRIAGE',
    })).id
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'UNION', subjectId: unions.patrickNora, type: 'MARRIAGE',
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR',
      dateStart: '1870-01-01', dateEnd: '1874-12-31',
      dateText: 'between 1870 and 1874', isPreferred: true,
    })

    // --- Generation 1: James, Robert, Ellen (children of Patrick & Nora) ---
    for (const [key, given, sex] of [['james', 'James', 'M'], ['robert', 'Robert', 'M'], ['ellen', 'Ellen', 'F']] as const) {
      people[key] = await addPerson(tx, tenantId, { given, surname: 'Sullivan', sex })
      await unionRepo.addChild(tx, {
        createdBy: SEEDED_BY,
        tenantId, unionId: unions.patrickNora, personId: people[key],
        relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
      })
    }

    // --- Unknown father: Bridget → Daniel ---
    people.bridget = await addPerson(tx, tenantId, { given: 'Bridget', surname: 'Walsh', sex: 'F' })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.bridget, type: 'BIRTH',
      dateQualifier: 'UNKNOWN', dateText: 'born at sea, year unknown', isPreferred: true,
    })
    people.daniel = await addPerson(tx, tenantId, { given: 'Daniel', surname: 'Walsh', sex: 'M' })
    unions.bridgetUnknown = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.bridget, partnerBId: null, type: 'UNKNOWN',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.bridgetUnknown, personId: people.daniel,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.daniel, type: 'DEATH',
      dateQualifier: 'AFTER', datePrecision: 'DAY', dateStart: '1901-03-31',
      dateText: 'after the 1901 census', isPreferred: true,
    })

    // --- Ellen's two marriages (remarriage with children from both) ---
    people.francis = await addPerson(tx, tenantId, { given: 'Francis', surname: 'Walsh', sex: 'M' })
    unions.ellenDaniel = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.ellen, partnerBId: people.daniel, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.ellenDaniel, personId: people.francis,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })

    people.george = await addPerson(tx, tenantId, { given: 'George', surname: 'Baker', sex: 'M' })
    people.alice = await addPerson(tx, tenantId, { given: 'Alice', surname: 'Baker', sex: 'F' })
    unions.ellenGeorge = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.ellen, partnerBId: people.george, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.ellenGeorge, personId: people.alice,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    // One-sided adoption: George adopts Francis; Ellen remains biological parent.
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.ellenGeorge, personId: people.francis,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'ADOPTED',
    })

    // --- Cousin marriage setup ---
    people.maryOBrien = await addPerson(tx, tenantId, { given: 'Mary', surname: "O'Brien", sex: 'F' })
    people.kate = await addPerson(tx, tenantId, { given: 'Kate', surname: 'Byrne', sex: 'F' })
    people.thomas = await addPerson(tx, tenantId, { given: 'Thomas', surname: 'Sullivan', sex: 'M' })
    people.margaret = await addPerson(tx, tenantId, { given: 'Margaret', surname: 'Sullivan', sex: 'F' })

    unions.jamesMary = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.james, partnerBId: people.maryOBrien, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.jamesMary, personId: people.thomas,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    unions.robertKate = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.robert, partnerBId: people.kate, type: 'MARRIAGE',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.robertKate, personId: people.margaret,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })

    // Conflicting birth assertions for Thomas
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.thomas, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: '1923-05-11', isPreferred: true,
    })
    const auntMary = await sourceRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, type: 'ORAL', title: 'As told by Aunt Mary', confidence: 'MEDIUM',
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.thomas, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1924-01-01',
      isPreferred: false, sourceId: auntMary.id,
    })
    // Thomas and Margaret both died (so Joseph's parents' generation is closed)
    for (const key of ['margaret'] as const) {
      await eventRepo.create(tx, {
        createdBy: SEEDED_BY,
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'BIRTH',
        dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1925-01-01', isPreferred: true,
      })
    }
    for (const key of ['thomas', 'margaret'] as const) {
      await eventRepo.create(tx, {
        createdBy: SEEDED_BY,
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'DEATH',
        dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '2001-01-01', isPreferred: true,
      })
    }

    // First cousins marry: Thomas ⚭ Margaret → Joseph
    unions.thomasMargaret = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.thomas, partnerBId: people.margaret, type: 'MARRIAGE',
    })).id
    people.joseph = await addPerson(tx, tenantId, { given: 'Seosamh', surname: 'Ó Súilleabháin', sex: 'M' })
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.thomasMargaret, personId: people.joseph,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    // Joseph's three name variants (BIRTH added by addPerson; demote it, prefer ANGLICIZED)
    await nameRepo.add(tx, {
      createdBy: SEEDED_BY,
      tenantId, personId: people.joseph, type: 'ANGLICIZED',
      given: 'Joseph', surname: 'Sullivan', isPreferred: true,
    })
    await nameRepo.add(tx, {
      createdBy: SEEDED_BY,
      tenantId, personId: people.joseph, type: 'NICKNAME', given: 'Joe', isPreferred: false,
    })
    await eventRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, subjectType: 'PERSON', subjectId: people.joseph, type: 'BIRTH',
      dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: '1948-01-01', isPreferred: true,
    })

    // --- Living generation ---
    people.liam = await addPerson(tx, tenantId, { given: 'Liam', surname: 'Sullivan', sex: 'M' })
    people.emma = await addPerson(tx, tenantId, { given: 'Emma', surname: 'Chen', sex: 'F' })
    people.mia = await addPerson(tx, tenantId, { given: 'Mia', surname: 'Sullivan', sex: 'F' })
    unions.josephLine = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.joseph, partnerBId: null, type: 'UNKNOWN',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.josephLine, personId: people.liam,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'UNKNOWN',
    })
    unions.liamEmma = (await unionRepo.create(tx, {
      createdBy: SEEDED_BY,
      tenantId, partnerAId: people.liam, partnerBId: people.emma, type: 'PARTNERSHIP',
    })).id
    await unionRepo.addChild(tx, {
      createdBy: SEEDED_BY,
      tenantId, unionId: unions.liamEmma, personId: people.mia,
      relationshipToParentA: 'BIOLOGICAL', relationshipToParentB: 'BIOLOGICAL',
    })
    for (const [key, dateStart] of [['liam', '1990-01-01'], ['emma', '1991-01-01'], ['mia', '2015-06-01']] as const) {
      await eventRepo.create(tx, {
        createdBy: SEEDED_BY,
        tenantId, subjectType: 'PERSON', subjectId: people[key], type: 'BIRTH',
        dateQualifier: 'EXACT', datePrecision: key === 'mia' ? 'DAY' : 'YEAR',
        dateStart, isPreferred: true,
      })
    }
    // Task 2 note: strict libphonenumber-js validation rejects 555-123-4567-style
    // numbers (not a real NANP exchange). Use a valid NANP number instead.
    await contactRepo.add(tx, {
      addedBy: SEEDED_BY, tenantId, personId: people.emma, type: 'PHONE_MOBILE', rawValue: '+1 212 555 0142',
    })
    await contactRepo.add(tx, {
      addedBy: SEEDED_BY, tenantId, personId: people.emma, type: 'EMAIL', rawValue: 'emma@example.com',
    })
    // Task 9: extends the redaction guarantee to a social profile, not just
    // phone/email. The handle contains a dot, so normalizeSocialProfile's
    // bare-input branch would try (and fail) to parse it as a hostname —
    // submit the full profile URL instead, which it canonicalizes to itself.
    await contactRepo.add(tx, {
      addedBy: SEEDED_BY, tenantId, personId: people.emma, type: 'INSTAGRAM',
      rawValue: 'https://www.instagram.com/sullivan.emma',
    })
    // Address review, finding 4: the redaction guarantee had never seen an
    // ADDRESS, which is the one type stored BYTE-IDENTICALLY to what the user
    // typed — phone, email and socials are all transformed by normalize()
    // before encryption, so a plaintext leak of those is a leak of a derived
    // string. A literal-substring check is therefore strictly more likely to
    // catch a real leak here than anywhere else.
    //
    // DELIBERATELY PURE ASCII, and it must stay that way. tests/
    // dump-redaction.test.ts decodes pg_dump's output as latin1, so a JS
    // string containing 'é' or 'Á' would be compared byte-for-byte against
    // the latin1 reading of its UTF-8 bytes and could never match — a
    // not.toContain assertion on a European address would pass vacuously even
    // if the address had genuinely leaked. (The alternative is to compare
    // against Buffer.from(addr, 'utf8').toString('latin1'); an ASCII address
    // needs no such translation and cannot be got wrong later.) The hex
    // assertion is unaffected either way. See SULLIVAN_ADDRESS in that test.
    await contactRepo.add(tx, {
      addedBy: SEEDED_BY, tenantId, personId: people.emma, type: 'ADDRESS',
      rawValue: '47 Harbour Road, Skibbereen, Co. Cork, P81 XY42',
    })

    return { tenantId, slug, people, unions }
  })
}
