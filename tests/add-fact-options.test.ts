import { describe, it, expect } from 'vitest'
import { eventTypeEnum } from '@/lib/db/schema'
import { INFO_ROW_LABEL, ALWAYS_SHOWN } from '@/lib/domain/info-rows'
import {
  EVENT_TYPE_ORDER, ADD_FACT_TYPE_ORDER, EVENT_TYPE_LABEL,
} from '@/app/(authed)/t/[slug]/person/[id]/details/labels'

const ALL_EVENT_TYPES = [...eventTypeEnum.enumValues].sort()

describe('the add-fact options', () => {
  // Divorce is a property of a union, not a person. Recording it here produced
  // "Divorce — 1975" in Facts directly above a Marital status reading
  // "Married" — the contradiction /union/[id] exists to make unreachable.
  it('does not offer Divorce', () => {
    expect(ADD_FACT_TYPE_ORDER).not.toContain('DIVORCE')
  })

  // Marriage is the same rule as Divorce, and it was the worse hole of the
  // two. A person-subject MARRIAGE event has no union to name the other
  // partner, and buildInfoRows had no Vitals/Life row for the type — so a
  // marriage saved from this picker was written to the database and then
  // rendered nowhere: invisible, and un-editable, because the only edit form
  // is the one attached to a row. A wedding belongs to a union
  // (/union/[id]), where "married to whom" is answerable.
  it('does not offer Marriage', () => {
    expect(ADD_FACT_TYPE_ORDER).not.toContain('MARRIAGE')
  })

  // Naturalization is a rare, narrow event type that cluttered a picker most
  // families never need — not that the data is unwanted (see the display
  // assertions below, which are exactly what pins that).
  it('does not offer Naturalization', () => {
    expect(ADD_FACT_TYPE_ORDER).not.toContain('NATURALIZATION')
  })

  it('still offers every other event type, in the display order', () => {
    expect(ADD_FACT_TYPE_ORDER).toEqual(
      EVENT_TYPE_ORDER.filter(
        (t) => t !== 'DIVORCE' && t !== 'MARRIAGE' && t !== 'NATURALIZATION',
      ),
    )
  })

  // ADD_FACT_TYPE_ORDER subtracts from EVENT_TYPE_ORDER, so a type missing
  // from the source list can never reach the picker. Pinned against the
  // schema enum rather than against EVENT_TYPE_LABEL — one hand-maintained
  // list checked against another proves only that both were edited together.
  it('is derived from a list naming every event type in the schema', () => {
    expect([...EVENT_TYPE_ORDER].sort()).toEqual(ALL_EVENT_TYPES)
  })

  // Every row that is shown even when empty carries an "add it" link, and
  // that link now names its own category so the picker opens on it — the row
  // key IS the event type. If a key here is not in the picker's list,
  // AddFactForm's validation silently falls back to BIRTH and the reader is
  // back to what this fixed: clicking Lived and being offered Birth.
  //
  // The failure is invisible in the UI (a picker on the wrong type still
  // works, it just lies about what you asked for), and no component test can
  // reach it, so this list-vs-list check is the only guard there is.
  it('offers every always-shown row a picker entry to preselect', () => {
    for (const key of ALWAYS_SHOWN) {
      expect(
        (ADD_FACT_TYPE_ORDER as string[]).includes(key),
        `the ${key} row ("${INFO_ROW_LABEL[key]}") shows when empty and links to the `
        + 'add-fact picker, but the picker cannot offer that type — the preselect '
        + 'will fall back to Birth',
      ).toBe(true)
    }
  })

  it('has a label for every type it offers', () => {
    for (const type of ADD_FACT_TYPE_ORDER) {
      expect(EVENT_TYPE_LABEL[type], `${type} has no picker label`).toBeTruthy()
    }
  })
})

describe('the fact display path', () => {
  // This used to assert EVENT_TYPE_ORDER covered EVENT_TYPE_LABEL, back when
  // FactsList mapped over EVENT_TYPE_ORDER to decide what to render. Nothing
  // renders from that array any more — buildInfoRows does the rendering —
  // so the guarantee it was making ("no fact type can go unrendered") had
  // quietly become a statement about two unused lists agreeing.
  //
  // The behavioural half of the guarantee, that buildInfoRows really does
  // produce a row for every event type on record, is in
  // tests/info-rows.test.ts against a live database. This is its label half:
  // a type with no INFO_ROW_LABEL entry still renders, but renders as
  // "NATURALIZATION" rather than "Naturalized".
  it('names every event type in the row-label map', () => {
    expect(Object.keys(INFO_ROW_LABEL).sort()).toEqual(ALL_EVENT_TYPES)
  })

  // Removing an input must never remove the data. Both of these left the
  // add-fact picker; both have records already on file that must keep
  // rendering, and INFO_ROW_LABEL is where their rows get their names.
  it('still labels Divorce and Marriage, whose input is gone but whose data is not', () => {
    expect(INFO_ROW_LABEL.DIVORCE).toBeTruthy()
    expect(INFO_ROW_LABEL.MARRIAGE).toBeTruthy()
  })
})
