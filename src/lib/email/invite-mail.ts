// src/lib/email/invite-mail.ts

// inviterName/tenantName/personName are all user-supplied (display names,
// tree names) reaching this email unsanitized. Not XSS — mail clients don't
// execute script — but unescaped, an attacker-chosen display name can inject
// arbitrary markup (e.g. a second <a> pointing anywhere) into a DKIM-signed
// email sent from this project's own domain. Escape before interpolating
// into the html branch only; the plain-text branch has no markup to inject
// into and `link` is already safe (BASE_URL + a base64url token, never
// user-supplied).
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Tenant names in this app are usually "<Surname> Family", so appending
// "family tree" stuttered: "the Keefe Family family tree". Drop our word when
// theirs already ends in it, rather than renaming anyone's tree.
function treeLabel(tenantName: string): string {
  return /\bfamily\s*$/i.test(tenantName) ? `${tenantName} tree` : `${tenantName} family tree`
}

/** Plain, personal, and explicit about who sent it — a family invite that reads
 * like marketing gets deleted. Names the tree, the inviter, and the person the
 * recipient is being identified as, so a mis-targeted invite is obvious on
 * arrival rather than after acceptance. */
export function inviteEmail(args: {
  link: string; tenantName: string; inviterName: string; personName: string
}): { subject: string; text: string; html: string } {
  const subject = `${args.inviterName} invited you to the ${args.tenantName} tree`
  const text =
    `${args.inviterName} added you to the ${treeLabel(args.tenantName)} as ${args.personName}.\n\n` +
    `Open the link below to join. It expires in 7 days.\n\n${args.link}\n\n` +
    `If you don't recognize this, you can ignore this email — nothing happens until you accept.`
  const inviterName = escapeHtml(args.inviterName)
  const tenantLabel = escapeHtml(treeLabel(args.tenantName))
  const personName = escapeHtml(args.personName)
  const html =
    `<p>${inviterName} added you to the ${tenantLabel} as ` +
    `<strong>${personName}</strong>.</p>` +
    `<p>Open the link below to join. It expires in 7 days.</p>` +
    `<p><a href="${args.link}">${args.link}</a></p>` +
    `<p>If you don't recognize this, you can ignore this email — nothing happens until you accept.</p>`
  return { subject, text, html }
}
