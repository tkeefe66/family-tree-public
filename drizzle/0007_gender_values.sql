-- Widen the gender enum in place. ALTER TYPE ... ADD VALUE cannot have its new
-- value USED in the same transaction, and drizzle wraps each migration in one —
-- so this file adds values and does nothing else. No backfill, no inserts.
-- IF NOT EXISTS so it applies cleanly however many times it runs.
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'NONBINARY';--> statement-breakpoint
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'OTHER';--> statement-breakpoint
ALTER TYPE "sex_at_birth" ADD VALUE IF NOT EXISTS 'UNDISCLOSED';

-- ORDERING HAZARD — read before touching this enum or running drizzle-kit.
--
-- Appending is the only thing ALTER TYPE ... ADD VALUE can do here, so the
-- LIVE database's value order is the order they were added:
--     M, F, U, NONBINARY, OTHER, UNDISCLOSED
-- while schema.ts and drizzle/meta/*_snapshot.json both declare:
--     M, F, NONBINARY, OTHER, UNDISCLOSED, U
--
-- Harmless at runtime: drizzle sends and receives enum values as strings, and
-- nothing in the app reads sexEnum.enumValues for ordering (no ORDER BY on the
-- column, no index into the list). `db:generate` is unaffected too — it diffs
-- the snapshot against schema.ts and never looks at the live database, so
-- schema and snapshot agreeing with each other is all it needs.
--
-- It becomes destructive under the two commands that DO diff against the live
-- database. `drizzle-kit push` / `drizzle-kit introspect` see the mismatch as
-- a changed type and emit DROP TYPE plus a full rewrite of `person` — every
-- row's sex_at_birth, and the table itself, go through a recreate. A previous
-- reviewer reordering schema.ts to "just match" reproduced exactly that.
--
-- Therefore: NEVER run drizzle-kit push or introspect against production (or
-- any database holding real data). Migrations only, via `db:migrate`.
--
-- Realigning schema.ts, the snapshots, and the live type is legitimate work,
-- but it is a lockstep change (a new migration recreating the type in a
-- controlled way, plus matching snapshot edits) — not a one-line reorder.
