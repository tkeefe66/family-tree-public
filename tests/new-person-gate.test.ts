import { describe, it, expect } from 'vitest'
import { newPersonGate } from '@/app/(authed)/t/[slug]/person/new/gate'
import { CONNECT_TO_TREE_MESSAGE } from '@/lib/actions/person'

// /person/new used to render the whole form in a populated tree and refuse
// only on submit, so someone typed a name, a birth date and a birthplace
// before learning that this is not how people are added. The gate decides at
// page load instead. It is UX, not a boundary — the action-layer guard in
// _createPersonStandalone still refuses a direct POST, and
// tests/actions-person.test.ts pins that separately and unchanged.

const ADD_RELATIVE_FLOW = /Add parent|Add spouse|Add child|Add sibling/
const PERMISSION_SHAPED = /permission|not allowed|denied|forbidden/i

describe('an empty tree still gets the form', () => {
  // The honest exception: there is nothing to attach a first person to. Catches
  // a gate written as an unconditional refusal, which would leave a fresh
  // tenant with no way to create anybody at all.
  it('renders the form when nobody is in the tree', () => {
    expect(newPersonGate({ treeHasPeople: false, isSelf: false }).kind).toBe('form')
  })

  // Catches a gate that branches on isSelf BEFORE treeHasPeople. That ordering
  // would refuse the one case where self-linking-by-creation still works — the
  // genuinely empty tenant — i.e. it would delete the isSelf path by accident
  // rather than by decision. Whether that path should survive is an open
  // question for the repo owner; it is not this change's to answer.
  it('renders the form for ?self=1 when nobody is in the tree', () => {
    const gate = newPersonGate({ treeHasPeople: false, isSelf: true })
    expect(gate.kind).toBe('form')
    expect(gate.headerTitle).toBe('Add yourself')
  })
})

describe('a populated tree refuses at page load, not at submit', () => {
  // THE regression test for the bug. Catches the previous implementation
  // exactly: a page that returns the form regardless and lets the server
  // action refuse afterwards.
  it('does not render the form once anyone is in the tree', () => {
    expect(newPersonGate({ treeHasPeople: true, isSelf: false }).kind).toBe('connect')
  })

  // Catches a refusal that says only "you cannot do this" without naming the
  // route that works, which is what sends someone looking for an admin instead
  // of at the Add-relative buttons.
  it('names the flow that actually works', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: false })
    expect(gate.kind === 'connect' && gate.body).toMatch(ADD_RELATIVE_FLOW)
  })

  // Catches drift between the page and the boundary. Two hand-maintained
  // copies of one refusal is how the page ends up promising something the
  // server action then refuses in different words.
  it('says exactly what the server action says', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: false })
    expect(gate.kind === 'connect' && gate.body).toBe(CONNECT_TO_TREE_MESSAGE)
  })
})

describe('?self=1 in a populated tree gets different words', () => {
  // The whole point of the narrow Fix 2. Catches the lazy version — reusing
  // the connect copy for the self arrival — which tells someone who may not be
  // in the tree at all to go and open their own profile.
  it('is its own state, not the add-a-stranger refusal', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: true })
    expect(gate.kind).toBe('self')
    expect(gate.kind === 'self' && gate.body).not.toBe(CONNECT_TO_TREE_MESSAGE)
  })

  // The same failure from the other side, and the stronger assertion: it is
  // not enough for the string to differ, it must not carry add-relative
  // instructions at all. The add-relative flow creates a NEW person; it does
  // not link an account to one, so pointing someone there sends them to build
  // a duplicate of themselves.
  it('does not send them to the add-relative flow', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: true })
    expect(gate.kind === 'self' && gate.body).not.toMatch(ADD_RELATIVE_FLOW)
  })

  // Catches a message that states the dead end without naming who can resolve
  // it. Self-linking to a person not yet in the tree has no working route
  // today, so a curator is the only true answer.
  it('names the curator, who is the only working route today', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: true })
    expect(gate.kind === 'self' && gate.body).toMatch(/curator/i)
  })

  // The report's specific complaint: the page offered "Add yourself" as the
  // title for a flow that can no longer complete. Catches a fix that changed
  // the body and left the promise in the heading.
  it('is not still titled "Add yourself"', () => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf: true })
    expect(gate.headerTitle).not.toBe('Add yourself')
  })
})

describe('neither refusal is permission-shaped', () => {
  // Same rule the action-layer message follows: nobody here lacks a
  // permission. Catches a refusal reworded as an authorization failure, which
  // sends a curator hunting for an admin who cannot help.
  it.each([true, false])('isSelf=%s', (isSelf) => {
    const gate = newPersonGate({ treeHasPeople: true, isSelf })
    expect(gate.kind !== 'form' && gate.title).not.toMatch(PERMISSION_SHAPED)
    expect(gate.kind !== 'form' && gate.body).not.toMatch(PERMISSION_SHAPED)
  })
})
