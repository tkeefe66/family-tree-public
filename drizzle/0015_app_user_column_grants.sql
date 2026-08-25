-- Column-level grants on app_user, replacing the table-level ones.
--
-- REVOKE-then-GRANT on BOTH verbs, and the order matters: a table-level grant
-- authorises every column including future ones, and a column-level
-- `REVOKE UPDATE (col)` cannot subtract from it — the privilege check succeeds
-- on the table ACL before column ACLs are consulted. So the table grant has to
-- go first and be replaced, not amended.
--
-- Covering UPDATE alone would be worse than nothing: acceptInvite and the
-- magic-link path both INSERT app_user rows on live paths, and a row created
-- with email_verified_at already set never needs an UPDATE. A test asserting
-- only that `UPDATE … SET email_verified_at` is refused would pass with that
-- hole wide open, and its passing is what would stop anyone looking again.
--
-- This is the combined statement from 2026-08-17-p2-open-signup-design.md §2
-- and 2026-08-17-admin-panel-design.md §4. P2 lands first (the admin panel
-- names P2 as its own prerequisite), so P2 carries it; the admin panel adds
-- only platform_admin, which is deliberately in NEITHER list.
--
-- NOT SELF-SUFFICIENT. scripts/bootstrap-db.ts runs
-- `GRANT SELECT, INSERT, UPDATE ON ALL TABLES` on every run, and
-- tests/vitest.globalSetup.ts runs bootstrap before every `npm test`; a
-- pg_restore replays the dump's own default privileges. Both re-open what this
-- file closes. The matching re-close in bootstrap-db.ts and the post-restore
-- step in docs/runbooks/restore-drill.md are part of this change, not
-- follow-ups.
REVOKE UPDATE ON app_user FROM app_rw;--> statement-breakpoint
GRANT UPDATE (password_hash, google_sub, email_verified_at) ON app_user TO app_rw;--> statement-breakpoint
REVOKE INSERT ON app_user FROM app_rw;--> statement-breakpoint
GRANT INSERT (email, google_sub, password_hash, display_name) ON app_user TO app_rw;
