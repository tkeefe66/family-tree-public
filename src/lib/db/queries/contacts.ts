import { contactRepo } from '../repos'
import type { TenantTx } from '../tenant'
import { mayWriteContactsOn, type ContactViewer } from './contact-permissions'
import { maskContactValue } from '@/lib/domain/social-handles'

export type ContactRow = {
  id: string
  type: string
  label: string
  masked: string
  visibility: 'MEMBERS' | 'CURATORS' | 'SELF'
  canWrite: boolean
}

// Exported test-only: a test asserts this agrees with CONTACT_TYPE_LABEL in
// src/app/(authed)/person/[id]/details/labels.ts (that map drives the
// ContactForm type picker; this one drives what a saved row actually
// renders as) — same shape as WHITELIST/FIELD_LABELS in
// src/lib/actions/undo.ts:748-751. Both stay module-private in intent:
// nothing in src imports LABELS from here.
export const LABELS: Record<string, string> = {
  EMAIL: 'Email', LINKEDIN: 'LinkedIn', FACEBOOK: 'Facebook', INSTAGRAM: 'Instagram',
  PHONE_MOBILE: 'Mobile', PHONE_HOME: 'Home phone', ADDRESS: 'Address',
}

/** Rows for the Contacts tab. Masks here rather than in the component, so no
 *  plaintext value crosses into the client payload — the mask is derived from
 *  the decrypted value and the value itself is dropped before returning. */
export async function getContactsForPerson(
  tx: TenantTx, personId: string, viewer: ContactViewer,
): Promise<ContactRow[]> {
  const rows = await contactRepo.listForPerson(tx, personId, viewer)
  const canWrite = mayWriteContactsOn(personId, viewer)
  return Promise.all(rows.map(async (row) => ({
    id: row.id,
    type: row.type,
    label: LABELS[row.type] ?? row.type,
    // Masking needs the plaintext, and this viewer has already been authorized
    // for this row by listForPerson. reveal() would log an access the reader
    // did not ask for, so this decrypts directly.
    masked: maskContactValue(row.type, await contactRepo.maskSourceFor(tx, row)),
    visibility: row.visibility,
    canWrite,
  })))
}
