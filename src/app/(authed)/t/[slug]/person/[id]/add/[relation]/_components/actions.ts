'use server'

import { redirect } from 'next/navigation'
import {
  addParentAction, addSiblingAction, addSpouseAction, addChildAction, addChildToPersonAction,
  endUnionAction, type EndUnionReason,
  type NewOrExisting,
} from '@/lib/actions/family'
import type { ChildLink } from '@/lib/db/repos'
import { parseGender } from '../../../../labels'
import { RELATION_UNION_TYPE, nextStepPath, NEXT_STEPS, type NextStep } from './relation'

// Same reasoning as person/new/actions.ts and details/_components/actions.ts:
// the library actions in @/lib/actions/family.ts are plain async functions,
// not themselves 'use server', so this route-local file is the actual
// Server Action RelativeForm's <form action> invokes. One action handles
// all four relations (parent/spouse/child/sibling) — which Task-5 builder
// to call, and how to shape its input, is decided entirely from the
// `relation` hidden field plus which optional fields the form rendered.
export type AddRelativeFormState = {
  error: string | null
  /** What was submitted, echoed back on a refusal.
   *
   * React 19 resets a form once a Server Action settles, restoring every
   * control to its `value` / `checked` ATTRIBUTE. Fields with no attribute
   * empty out, and — worse — fields with one revert to it: the relationship
   * selects snapped back from ADOPTED to BIOLOGICAL, which is not lost typing
   * but a different fact, saved on the retry with nothing on screen to say it
   * changed.
   *
   * Seeding those attributes from what was actually submitted is what the
   * reset is designed to restore, so it repairs both cases at once and needs
   * no JavaScript: the server re-renders with the reader's own values. */
  values?: Record<string, string>
}

/** The fields worth handing back. Listed explicitly rather than iterating the
 * FormData, so a field added later is a deliberate decision to echo it and not
 * an accident — and so nothing unexpected rides along in form state. */
const ECHOED_FIELDS = [
  'mode', 'given', 'middle', 'preferred', 'surname', 'birthSurname', 'sex', 'birth',
  'birthPlace', 'existingId', 'marriedOn', 'marriedAt', 'unionId', 'thenNext',
  'relationshipToParentA', 'relationshipToParentB',
  'alsoParentOf', 'alsoParentRelationship',
] as const

function submitted(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {}
  for (const field of ECHOED_FIELDS) {
    const v = formData.get(field)
    if (typeof v === 'string') values[field] = v
  }
  return values
}

type Relation = 'parent' | 'spouse' | 'partner' | 'child' | 'sibling'

// Mirrors NewOrExisting's own two-shape union exactly (see family.ts) — the
// `{ error }` third case is local to this form only, for the one thing the
// action layer can't distinguish from a real "not found": an empty existing-
// person selection reaching the server despite the <select required>
// (JS disabled, or the browser skipping validation). Left unfilled, that
// would resolve to `{ existingId: '' }` and surface as personRepo.get's
// generic "Person not found" instead of a message that actually explains
// what to do.
function readNewOrExisting(formData: FormData): NewOrExisting | { error: string } {
  const mode = formData.get('mode')
  if (mode === 'existing') {
    const existingId = String(formData.get('existingId') ?? '').trim()
    if (!existingId) return { error: 'Choose a person from the list.' }
    return { existingId }
  }

  const given = String(formData.get('given') ?? '').trim()
  const middle = String(formData.get('middle') ?? '').trim()
  const preferred = String(formData.get('preferred') ?? '').trim()
  const surname = String(formData.get('surname') ?? '').trim()
  const birthSurname = String(formData.get('birthSurname') ?? '').trim()
  const birthText = String(formData.get('birth') ?? '')
  const birthPlaceText = String(formData.get('birthPlace') ?? '').trim()
  return {
    given,
    middle: middle || undefined,
    preferred: preferred || undefined,
    surname: surname || undefined,
    birthSurname: birthSurname || undefined,
    // Shared with person/new/actions.ts rather than re-checked locally: two
    // copies of "which gender values are real" is exactly how the widened
    // enum gets silently dropped on one form and not the other.
    sex: parseGender(formData.get('sex')),
    birth: birthText.trim() ? { text: birthText } : undefined,
    birthPlaceText: birthPlaceText || undefined,
  }
}

// `slug` is bound by the caller (`.bind(null, slug)` in the client island), so
// it arrives ahead of useActionState's own two arguments — see Next 16's
// forms guide, "Passing additional arguments". It names the tree this write
// belongs to; the action layer re-resolves the caller's membership in THAT
// tree rather than inferring one from the session.
export async function submitAddRelative(
  slug: string,
  _prevState: AddRelativeFormState,
  formData: FormData,
): Promise<AddRelativeFormState> {
  const relation = String(formData.get('relation') ?? '') as Relation
  // The route's own person — always the anchor for every flow: the child
  // in addParentAction, the personId in addSpouseAction/addSiblingAction/
  // addChildToPersonAction. Also where every flow redirects back to on
  // success, since that's the focus view the "Add X" link was clicked from.
  const personId = String(formData.get('personId') ?? '')

  // Every refusal below carries the submitted values back with it. A refusal
  // that empties the form is not a validation message, it is a punishment.
  const fail = (error: string): AddRelativeFormState => ({ error, values: submitted(formData) })

  const relative = readNewOrExisting(formData)
  if ('error' in relative) return fail(relative.error)

  // The id of the person this submit ended up putting in the tree — the whole
  // point of the chaining banner. Every builder already returns it; before
  // this it was thrown away, which is why the redirect below could only ever
  // land back on the ORIGINAL person and strand the new one with no way to
  // keep going (the reported friction). Kept as a local rather than
  // redirecting inside each branch: redirect() throws, so calling it from
  // inside this if/else chain is fine, but doing it once at the end keeps the
  // "outside any try" rule trivially visible.
  let addedId: string

  if (relation === 'parent') {
    const result = await addParentAction(slug, { childId: personId, parent: relative })
    if (!result.ok) return fail(result.error)
    addedId = result.data.parentId
  } else if (relation === 'sibling') {
    const result = await addSiblingAction(slug, { personId, sibling: relative })
    if (!result.ok) return fail(result.error)
    addedId = result.data.siblingId
  } else if (relation === 'spouse' || relation === 'partner') {
    // The relation IS the answer, so the form no longer asks. A "Relationship
    // type" select below the name fields was a question people reasonably
    // skipped, leaving a marriage recorded as UNKNOWN — which the profile then
    // reads as no marriage at all.
    const unionType = RELATION_UNION_TYPE[relation]
    const marriedOnText = String(formData.get('marriedOn') ?? '')
    const marriedAtText = String(formData.get('marriedAt') ?? '').trim()
    // Empty, or absent entirely when the person has no family with an open
    // parent slot, means "a new relationship" — the behaviour this form has
    // always had. A union id means adopt that family instead, making the spouse
    // a second parent of its children rather than starting a disconnected
    // record that never appears in the tree.
    const alsoParentOfId = String(formData.get('alsoParentOf') ?? '').trim()
    const alsoParentRelationship =
      (formData.get('alsoParentRelationship') as ChildLink['relationshipToParentA'] | null) ?? 'UNKNOWN'
    const result = await addSpouseAction(slug, {
      personId, spouse: relative, unionType,
      // Capture-first, and _addSpouse writes no MARRIAGE event at all when
      // both are absent — so blank stays blank rather than becoming an event
      // full of UNKNOWNs.
      marriedOn: marriedOnText.trim() ? { text: marriedOnText } : undefined,
      marriedAtText: marriedAtText || undefined,
      alsoParentOf: alsoParentOfId
        ? { unionId: alsoParentOfId, relationship: alsoParentRelationship }
        : undefined,
    })
    if (!result.ok) return fail(result.error)
    addedId = result.data.spouseId

    // Applied only after the new relationship is safely recorded. A record has
    // to hold a second marriage found before the first one's ending is known,
    // so ending the old one is a follow-up to the save rather than a condition
    // of it — and "both are current" is a real answer that lands here as no
    // entries at all.
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith('ended:') || typeof value !== 'string' || value === '') continue
      const ended = await endUnionAction(slug, {
        unionId: key.slice('ended:'.length),
        reason: value as EndUnionReason,
        survivorId: personId,
      })
      // The new relationship is already saved; refusing the whole submit now
      // would strand it. Surfacing the reason beats silence.
      if (!ended.ok) return fail(ended.error)
    }
  } else if (relation === 'child') {
    // Union-targeting decision (made by the page, reflected here through
    // which fields it rendered): a unionId present means the person has
    // exactly one union (hidden field) or the user picked one among
    // several (radio) — either way, target it directly via addChildAction.
    // No unionId means the person has zero unions; addChildToPersonAction
    // scaffolds (or reuses) a single-parent union rather than requiring
    // one to already exist.
    const unionId = String(formData.get('unionId') ?? '')
    const relationshipToParentA = (formData.get('relationshipToParentA') as ChildLink['relationshipToParentA'] | null)
      ?? undefined
    const relationshipToParentB = (formData.get('relationshipToParentB') as ChildLink['relationshipToParentB'] | null)
      ?? undefined

    const result = unionId
      ? await addChildAction(slug, {
          unionId, child: relative, relationshipToParentA, relationshipToParentB,
        })
      : await addChildToPersonAction(slug, { personId, child: relative })
    if (!result.ok) return fail(result.error)
    addedId = result.data.childId
  } else {
    return fail('Unknown relationship type.')
  }

  // Where to land is the reader's choice, made before saving so building out a
  // branch does not cost a page load and a hunt for the banner each time.
  //
  // Untrusted like any other field: an unrecognised value falls back to
  // finishing, which is the behaviour this form has always had.
  const rawNext = String(formData.get('thenNext') ?? '')
  const next: NextStep = (NEXT_STEPS as readonly string[]).includes(rawNext)
    ? (rawNext as NextStep)
    : ''

  // redirect() sits outside any try/catch: Next implements it by throwing, and
  // a catch would swallow the navigation.
  redirect(nextStepPath(slug, next, relation, personId, addedId))
}
