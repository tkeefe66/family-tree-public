ALTER TABLE "rate_limit_hit" ADD COLUMN "tenant_id" uuid;
--> statement-breakpoint
-- Two properties of this table that P2 does not fix and must not worsen, in
-- the schema so the next reader does not have to rediscover them:
--   1. It stores RAW EMAIL ADDRESSES in plaintext. The keys `magic:email:<addr>`
--      and `pw:<addr>` are the victim's own identity. That is
--      admin-panel-design.md §13.5, and public signup makes it worse by volume.
--   2. It is pruned ONLY by the nightly backup job. That is §13.7, and public
--      signup makes it worse the same way.
COMMENT ON TABLE rate_limit_hit IS
  'Rate-limiter hits. Stores raw email addresses in plaintext (admin-panel-design.md §13.5) and is pruned only by the nightly backup job (§13.7). Both get worse with public signup; neither is fixed by P2. tenant_id is null for every limiter that fires before a tenant is known.';