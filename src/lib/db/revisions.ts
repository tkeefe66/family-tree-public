import { revision } from './schema'
import type { TenantTx } from './tenant'

type Rec = Record<string, unknown>

// camelCase (drizzle) → snake_case (revision.field stores DB column names)
const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

const SKIP_FIELDS = new Set(['updatedAt', 'createdAt'])

export async function recordRevisions(tx: TenantTx, opts: {
  tenantId: string; tableName: string; recordId: string;
  before: Rec; after: Rec;
  // REQUIRED, and the whole point of it is that omitting it is a compile
  // error rather than a silently anonymous audit row. Twenty production
  // revisions carry changed_by NULL because two ops scripts never passed an
  // actor — legal TypeScript, legal SQL, permanently "Unknown" in Activity
  // (docs/OPS-unattributed-revisions-2026-08-18.md). The column stays
  // nullable in Postgres because those twenty rows exist and `revision` is
  // append-only by trigger AND by grant, so SET NOT NULL can never validate.
  // This type IS the enforcement. Do not make it optional again.
  changedBy: string;
  reason?: string; redact?: boolean;
  // Grouped undo (Task 5 / audit-dataloss #4): every revision written by one
  // call shares this token, if given. Callers that mix grouped and
  // ungrouped fields in the same logical write (e.g. a date re-parse
  // alongside an unrelated description edit) must make separate
  // recordRevisions calls — one per group — rather than pass groupId here
  // and expect it scoped to a subset of `after`'s keys.
  groupId?: string;
}): Promise<void> {
  const rows = []
  for (const key of Object.keys(opts.after)) {
    if (SKIP_FIELDS.has(key)) continue
    if (opts.after[key] === undefined) continue // key present but unset (e.g. partial patch) is not a change
    const oldV = opts.before[key]
    const newV = opts.after[key]
    if (JSON.stringify(oldV ?? null) === JSON.stringify(newV ?? null)) continue
    rows.push({
      tenantId: opts.tenantId,
      tableName: opts.tableName,
      recordId: opts.recordId,
      field: toSnake(key),
      oldValue: opts.redact ? null : (oldV ?? null),
      newValue: opts.redact ? null : (newV ?? null),
      redacted: opts.redact ?? false,
      changedBy: opts.changedBy,
      reason: opts.reason,
      groupId: opts.groupId ?? null,
    })
  }
  if (rows.length > 0) await tx.insert(revision).values(rows)
}
