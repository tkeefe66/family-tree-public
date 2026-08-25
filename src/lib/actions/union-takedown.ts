import type { FamilyUnion } from '@/lib/db/repos'
import { takedownRepo } from '@/lib/db/repos'
import type { TenantTx } from '@/lib/db/tenant'
import { ActionError } from './context'

/** The refusal a union write gets while either partner is under a live
 *  takedown.
 *
 *  Worded to the rule, never to the state, for the reason Task 8c set out for
 *  family.ts's other refusals (§3.7): the member reading this is looking at a
 *  union page with one partner slot blank — cardFor (queries/union.ts) nulls a
 *  taken-down partner's card — so the message must not name that person, and
 *  must not confirm that the blank slot holds anyone in particular or that a
 *  takedown is what emptied it. "Both partners" is the constraint the write
 *  failed, stated without saying which one is missing or why.
 *
 *  Deliberately NOT "ask the curator": a curator hits this refusal too (the
 *  union page has no role gate and none of this is curator-only), so pointing
 *  at them would be a dead end for the one person who can actually act. */
export const UNION_PARTNER_TAKEN_DOWN_MESSAGE =
  "A relationship's details can only be changed while both partners are on the tree."

/** Refuse any write to a union while either partner is under a live takedown.
 *
 *  Why this has to exist at all, and server-side: getUnionEditBundle
 *  (queries/union.ts) returns `marriage: null, divorce: null` when either
 *  partner is taken down — Task 8b's read-path fix — but the page does NOT
 *  404, so UnionForm renders the marriage and divorce fieldsets with BLANK
 *  inputs for a union stored as MARRIAGE. submitUnionEdit keys on a field
 *  being present, not on it being non-empty, so pressing Save on that form
 *  posts a full "clear this" patch, and _setUnionEvent's blank-both branch
 *  soft-deletes the live MARRIAGE and DIVORCE events. Those events are facts
 *  about the COUPLE: the loss lands on the surviving partner's record, and
 *  retraction cannot reverse it (it restores person.deleted_at/deleted_by and
 *  the takedown_contact rows, nothing else). Nothing on screen told the member
 *  the events existed.
 *
 *  An ORDINARY soft delete is deliberately unaffected — clearing a wedding on
 *  a union whose partner was removed as a duplicate is a feature, and
 *  getUnionEditBundle still seeds the real values into the form there, so
 *  Save is not a blind write.
 *
 *  In a module of its own for the same reason marriage-rule.ts is: family.ts
 *  imports _createPerson/requireLivePerson from person.ts, so person.ts cannot
 *  import back from family.ts, and both files write union events.
 *
 *  takedownRepo.liveForMany is the sanctioned reader of the takedown table —
 *  the same call getUnionEditBundle makes on the same two ids. */
export async function assertNoPartnerTakenDown(
  tx: TenantTx, union: FamilyUnion,
): Promise<void> {
  const partnerIds = [union.partnerAId, union.partnerBId]
    .filter((id): id is string => id !== null)
  const takenDown = await takedownRepo.liveForMany(tx, partnerIds)
  if (takenDown.size > 0) throw new ActionError(UNION_PARTNER_TAKEN_DOWN_MESSAGE)
}
