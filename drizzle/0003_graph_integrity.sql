-- Application-level guards can be bypassed by any future code path that
-- writes family_union directly (undo's applyFieldUpdate already does).
-- This makes the invariant unbreakable at the storage layer.
--
-- NOT "partner_a_id IS DISTINCT FROM partner_b_id" (the brief's literal
-- snippet): under IS DISTINCT FROM, NULL is not distinct from NULL, so that
-- expression rejects a union with BOTH slots unfilled — a legal transient
-- state (nothing in the schema or app code requires at least one slot to be
-- set; tests/actions-family.test.ts's tenant-scoping fixtures construct
-- exactly this state). The invariant this migration is meant to enforce is
-- "no two slots hold the *same real person*", not "both slots are set" —
-- nulls represent nobody, so two nulls are not the same person.
--
-- Idempotent by construction (fix round 1): DROP CONSTRAINT IF EXISTS ahead
-- of the ADD — Postgres has no ADD CONSTRAINT IF NOT EXISTS for CHECK
-- constraints — plus ADD COLUMN IF NOT EXISTS and CREATE INDEX IF NOT
-- EXISTS for the other two statements. This file must apply cleanly
-- regardless of whether some or all of it was already hand-applied to a
-- given database (as happened here while the CHECK predicate above was
-- being corrected — see task-5-report.md).
ALTER TABLE "family_union" DROP CONSTRAINT IF EXISTS "family_union_distinct_partners";--> statement-breakpoint
ALTER TABLE "family_union"
  ADD CONSTRAINT "family_union_distinct_partners"
  CHECK (partner_a_id IS NULL OR partner_b_id IS NULL OR partner_a_id <> partner_b_id);--> statement-breakpoint
ALTER TABLE "revision" ADD COLUMN IF NOT EXISTS "group_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "revision_group_id_idx" ON "revision" USING btree ("group_id") WHERE "revision"."group_id" is not null;