import { notFound } from 'next/navigation'
import { requireUser, activeMembership } from '@/lib/auth/current'
import { withTenant, type TenantTx } from '@/lib/db/tenant'
import {
  getPersonBundle, getPersonCard, listPeople, displayNameFor, type PersonCard,
} from '@/lib/db/queries/profile'
import { isUuid } from '@/lib/domain/ids'
import { ancestorIdsForGuard, descendantIdsForGuard } from '@/lib/db/queries/graph-guard'
import { PageHeader } from '@/app/ui/PageHeader'
import { personPath } from '@/lib/paths'
import { RelativeForm, type UnionOption, type ParentableUnion, type CurrentRelationship } from './_components/RelativeForm'
import { RELATION_NOUN, type Relation } from './_components/relation'
import styles from './page.module.css'

const RELATIONS: readonly Relation[] = ['parent', 'spouse', 'partner', 'child', 'sibling']
function isRelation(x: string): x is Relation {
  return (RELATIONS as readonly string[]).includes(x)
}

// The pedigree-DAG picker guard, enumerated once for all four relations
// (not a single `if (relation === 'child')` special case) — a first pass
// at this only handled child-add explicitly and quietly missed that
// sibling-add shares the exact same underlying mechanism (both link the
// chosen person as a CHILD of some union via _addChild) and so carries the
// exact same cycle risk in the opposite direction. Every relation gets a
// conscious line here, including the two ('parent', 'sibling') that need
// the *reverse* traversal from child-add:
//   - child:   excludes ANCESTORS of the target — an existing ancestor
//              can never validly become the target's child.
//   - sibling: excludes ANCESTORS of the target — _addSibling adds the
//              chosen person as a child of the target's own parent union,
//              so the same "no ancestor as a new child" rule applies.
//   - parent:  excludes DESCENDANTS of the target — an existing descendant
//              can never validly become the target's parent.
//   - spouse:  no traversal guard — marrying an existing relative doesn't
//              by itself create a cycle in the child_link/family_union
//              graph (out of scope here regardless; see Task 10 report).
// This is UI-layer convenience only, and deliberately uses the uncapped,
// soft-delete-inclusive graph-guard predicates (not traversal.ts's display
// queries, which cap at depth 12 and so fail OPEN past that cap —
// audit-dag F2) — even as a filter, this list should never omit a real
// ancestor/descendant just because they're far enough away or soft-deleted.
// `_addChild`/`_addParent`/`_addSibling` in src/lib/actions/family.ts
// independently re-verify the REAL edge being written against the same
// graph-guard predicates before touching anything — the picker can't be
// trusted as the only guard, per the standing Task 4 rule that a
// client-supplied id is always re-checked server-side.
async function additionalExclusions(tx: TenantTx, relation: Relation, targetId: string): Promise<string[]> {
  switch (relation) {
    case 'child':
    case 'sibling':
      return ancestorIdsForGuard(tx, targetId)
    case 'parent':
      return descendantIdsForGuard(tx, targetId)
    case 'spouse':
    case 'partner':
      // Marrying or partnering an existing relative does not by itself close a
      // cycle in the child_link/family_union graph — the two relations differ
      // only in the union type they record.
      return []
  }
}

export default async function AddRelativePage({
  params,
  searchParams,
}: {
  // Next 16: both are Promises and must be awaited (see
  // node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/
  // page.md).
  params: Promise<{ slug: string; id: string; relation: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const user = await requireUser()
  const { slug, id, relation } = await params
  const { added } = await searchParams
  if (!isRelation(relation)) notFound()

  const membership = await activeMembership(user.id, slug)
  if (!membership) notFound()

  // Chaining from a save lands here rather than on the person's page, so the
  // confirmation has to travel with it — otherwise saving someone and being
  // handed an empty form again reads as though nothing happened. A repeated
  // ?added= yields an array; only a single well-formed id means anything.
  const addedId = typeof added === 'string' && isUuid(added) ? added : null

  const { bundle, candidates, unions, parentable, addedPerson, current } = await withTenant(membership.tenantId, async (tx) => {
    const b = await getPersonBundle(tx, id)
    if (!b) {
      return {
        bundle: null, candidates: [] as PersonCard[],
        unions: [] as UnionOption[], parentable: [] as ParentableUnion[],
        addedPerson: null as PersonCard | null, current: [] as CurrentRelationship[],
      }
    }

    // An id from a URL is never trusted: `tx` is RLS-scoped, so this read is
    // what proves the id belongs to someone this member may see at all.
    const added = addedId ? await getPersonCard(tx, addedId) : null

    const exclude = new Set<string>([id, ...(await additionalExclusions(tx, relation, id))])

    const all = await listPeople(tx)
    const filtered = all.filter((p) => !exclude.has(p.id))

    const personName = displayNameFor(b.names)
    const unionOptions: UnionOption[] = relation === 'child'
      ? b.ownUnions.map((u) => ({
          id: u.union.id,
          label: u.partner ? `With ${u.partner.displayName}` : 'No partner recorded',
          hasTwoPartners: u.union.partnerAId !== null && u.union.partnerBId !== null,
          partnerAName: u.union.partnerAId === id ? personName : (u.partner?.displayName ?? 'the first parent'),
          partnerBName: u.union.partnerBId === id ? personName : (u.partner?.displayName ?? 'the second parent'),
        }))
      : []

    // Families this person already has where the other parent slot is empty and
    // children are recorded. Adding a spouse can adopt one of these instead of
    // scaffolding a second, disconnected relationship — the defect that made a
    // newly added spouse vanish from the tree entirely.
    //
    // Read off the bundle already loaded above; no extra query. Only meaningful
    // for spouse-add, so not computed for the other three relations.
    // A partner can be a second parent exactly as a spouse can, so both offer
    // the question.
    const parentableUnions: ParentableUnion[] = relation === 'spouse' || relation === 'partner'
      ? b.ownUnions
          .filter((u) => u.children.length > 0
            && (u.union.partnerAId === null || u.union.partnerBId === null))
          .map((u) => ({
            id: u.union.id,
            childNames: u.children.map((c) => c.card.displayName),
          }))
      : []

    // Relationships still recorded as current, so adding another can ask
    // whether the first ended rather than refusing until it has. Only for the
    // two relations that create one, and only where there is someone to name.
    const currentRelationships: CurrentRelationship[] =
      relation === 'spouse' || relation === 'partner'
        ? b.ownUnions
            .filter((u) => u.union.isCurrent && u.partner !== null)
            .map((u) => ({
              unionId: u.union.id,
              partnerName: (u.partner as PersonCard).displayName,
              isMarriage: u.union.type === 'MARRIAGE',
            }))
        : []

    return {
      bundle: b, candidates: filtered, unions: unionOptions,
      parentable: parentableUnions, addedPerson: added, current: currentRelationships,
    }
  })

  if (!bundle) notFound()

  const personName = displayNameFor(bundle.names)
  const noun = RELATION_NOUN[relation]

  return (
    <div>
      <PageHeader title={`Add a ${noun} for ${personName}`} back={personPath(slug, id)} />

      {addedPerson && (
        <p className={styles.saved} role="status">
          {addedPerson.displayName} was added.
        </p>
      )}
      <RelativeForm
        slug={slug}
        relation={relation}
        personId={id}
        personName={personName}
        people={candidates}
        unions={unions}
        parentableUnions={parentable}
        currentRelationships={current}
      />
    </div>
  )
}
