import { describe, it, expect } from 'vitest'
import { contactTypeEnum } from '@/lib/db/schema'
import { LABELS } from '@/lib/db/queries/contacts'
import { CONTACT_TYPE_LABEL } from '@/app/(authed)/t/[slug]/person/[id]/details/labels'

const ALL_CONTACT_TYPES = [...contactTypeEnum.enumValues].sort()

// Two independently-maintained maps for the same enum, split across a
// layering boundary neither may cross (src/lib/db/queries/** can't import
// src/app/**, and there is no reason for the reverse either): LABELS (in
// src/lib/db/queries/contacts.ts) drives what a saved row actually renders
// as — ContactRow.label — and CONTACT_TYPE_LABEL (in this route's labels.ts)
// drives the ContactForm type picker's option text. They drifted once
// already, inside Task 8 itself (PHONE_MOBILE read "Mobile phone" in the
// picker and "Mobile" on the row it produced), caught only by eye during a
// browser walk — nothing automated would have noticed. This is what catches
// the next one.
//
// Each map is checked against the schema enum directly, not against the
// other map — comparing two hand-maintained lists to each other only proves
// they were edited together (same reasoning tests/add-fact-options.test.ts
// gives for pinning EVENT_TYPE_ORDER against the enum rather than against
// EVENT_TYPE_LABEL). Asserting on the KEY SET explicitly (not a loop over
// one map's own keys) is what catches a key missing entirely — a per-key
// loop over, say, LABELS's keys would silently skip a type CONTACT_TYPE_LABEL
// never gained at all.
describe('contact type labels stay in sync', () => {
  it('LABELS covers every contact_type enum value, exactly', () => {
    expect(Object.keys(LABELS).sort()).toEqual(ALL_CONTACT_TYPES)
  })

  it('CONTACT_TYPE_LABEL covers every contact_type enum value, exactly', () => {
    expect(Object.keys(CONTACT_TYPE_LABEL).sort()).toEqual(ALL_CONTACT_TYPES)
  })

  it('the two maps agree on the wording for every type', () => {
    for (const type of ALL_CONTACT_TYPES) {
      const label = CONTACT_TYPE_LABEL[type as keyof typeof CONTACT_TYPE_LABEL]
      expect(label, `${type}: CONTACT_TYPE_LABEL says "${label}", LABELS says "${LABELS[type]}"`)
        .toBe(LABELS[type])
    }
  })
})
