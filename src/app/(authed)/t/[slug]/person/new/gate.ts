import { CONNECT_TO_TREE_MESSAGE } from '@/lib/actions/person'

/** What /person/new should render, decided at page load rather than at submit.
 *
 *  WHY THIS EXISTS. The connected-to-the-tree rule (see CONNECT_TO_TREE_MESSAGE
 *  in src/lib/actions/person.ts) is enforced in the server action, which is
 *  correct — that is the boundary, and a direct POST must still be refused
 *  there. But the page used to render the whole form regardless, so someone
 *  typed a name, a birth date and a birthplace and only THEN learned this is
 *  not how people are added. This decides the same question before any of that
 *  is typed. It is UX, not a permission check: hiding a form protects nobody,
 *  which is why the action-layer guard stays exactly where it is.
 *
 *  This module is pure on purpose. The page does the tenant-scoped read
 *  (personRepo.hasAnyLive through withTenant) and hands the answer in, so the
 *  decision and its copy are testable without rendering a React server
 *  component — tests/*.test.ts is a .ts-only suite (vitest.config.ts), the
 *  same reason src/app/(authed)/union/visibility.ts exists.
 */
export type NewPersonGate =
  /** The tree is empty: standalone creation is the honest exception, because
   *  there is nothing to attach a first person to. Render the form. */
  | { kind: 'form'; headerTitle: string }
  /** Someone is trying to add another person into a populated tree. */
  | { kind: 'connect'; headerTitle: string; title: string; body: string }
  /** Someone arrived at ?self=1 in a populated tree, trying to link THEMSELVES. */
  | { kind: 'self'; headerTitle: string; title: string; body: string }

/** "Add yourself" and "Add a person" are the honest titles only while the form
 *  is actually reachable — i.e. only in an empty tree. */
const FORM_TITLE_SELF = 'Add yourself'
const FORM_TITLE_PERSON = 'Add a person'

/** The ?self=1 arrival needs different words, and this is the whole reason the
 *  gate has three states rather than two.
 *
 *  "Open a relative's profile and use Add parent/spouse/child/sibling" is the
 *  right instruction for adding SOMEONE ELSE. It is the wrong instruction for
 *  a member trying to link their own account: they may not be in the tree at
 *  all yet, so there is no profile of theirs to open, and the add-relative
 *  flow creates a NEW person rather than linking the account to one.
 *
 *  So this says what is actually true as of 2026-08-13: self-linking to a
 *  person who is not yet in the tree has no working route. The invite flow
 *  (src/lib/actions/invites.ts) links a member to an EXISTING person, and
 *  nothing in the app renders a link to /person/new at all — ?self=1 is
 *  reachable only by typing the URL or following an old bookmark. Naming the
 *  curator is the only instruction that leads anywhere today.
 *
 *  Do not "improve" this into add-relative instructions. That is the failure
 *  this state exists to prevent.
 *
 *  IT ALSO MAY NOT ASSERT WHETHER THE VIEWER IS LINKED. This copy said "Your
 *  account is not linked to anyone in this tree yet" until 2026-08-13, which is
 *  false for an already-linked member — and they are the likelier arrival,
 *  since ?self=1 is reachable only from an old bookmark, i.e. from someone who
 *  used this page before. The action says the opposite to their face
 *  ("You are already linked to a person in this tree.",
 *  src/lib/actions/person.ts:151). newPersonGate is pure and takes
 *  {treeHasPeople, isSelf} only — it cannot know, and giving it a third input
 *  would mean a membership read this page does not otherwise need. So the copy
 *  is written to be true either way: it describes what this ROUTE cannot do,
 *  and makes the linking instruction conditional. */
const SELF_TITLE = 'Account links are set by a curator'
const SELF_BODY =
  'There is no way to link an account to a person from this page. If your '
  + 'account is not linked yet, ask a curator — they can put you in the tree '
  + 'from a relative’s profile and link your account to that person, and it is '
  + 'the only route that works today.'

const CONNECT_TITLE = 'Add them from a relative’s profile'

/** `treeHasPeople` is personRepo.hasAnyLive: LIVE people only. A tree whose
 *  only person was removed has nobody to attach to, so it is empty for this
 *  purpose and the form comes back — the same rule the action-layer guard
 *  applies, deliberately expressed the same way. */
export function newPersonGate(
  input: { treeHasPeople: boolean; isSelf: boolean },
): NewPersonGate {
  if (!input.treeHasPeople) {
    return { kind: 'form', headerTitle: input.isSelf ? FORM_TITLE_SELF : FORM_TITLE_PERSON }
  }

  if (input.isSelf) {
    return { kind: 'self', headerTitle: SELF_TITLE, title: SELF_TITLE, body: SELF_BODY }
  }

  return {
    kind: 'connect',
    headerTitle: FORM_TITLE_PERSON,
    title: CONNECT_TITLE,
    // The action's own refusal, verbatim rather than a second copy: the page
    // and the boundary must not be able to say different things about the
    // same rule.
    body: CONNECT_TO_TREE_MESSAGE,
  }
}
