-- At most one LIVE invite per (tenant_id, email). The application guard in
-- _sendInvite is check-then-write, so two concurrent sends both passed it —
-- and a second live invite for one address is what allowed an accept to
-- silently no-op while still consuming the invite and minting a session.
-- Same reasoning as 0003 and 0005: an invariant the app can bypass belongs at
-- the storage layer.
--
-- Expiry is deliberately absent from the predicate. Postgres requires an
-- IMMUTABLE expression in an index predicate and `expires_at > now()` is not
-- one, so an expired-but-unrevoked row keeps occupying the slot;
-- inviteRepo.retireStaleForEmail clears it before a replacement is issued.
--
-- IF NOT EXISTS so this applies cleanly whether or not it was already
-- hand-applied to a given database.
CREATE UNIQUE INDEX IF NOT EXISTS "invite_live_email_unique"
  ON "invite" USING btree ("tenant_id","email")
  WHERE "invite"."consumed_at" is null and "invite"."revoked_at" is null;
