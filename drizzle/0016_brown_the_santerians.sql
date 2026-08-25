CREATE TABLE "consent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"document" text NOT NULL,
	"version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text
);
--> statement-breakpoint
ALTER TABLE "consent" ADD CONSTRAINT "consent_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consent_user_idx" ON "consent" USING btree ("user_id","document");--> statement-breakpoint
-- Two documents, and the CHECK is the storage-layer half of the TS union in
-- src/lib/consent.ts. An application-level guard alone is bypassable by any
-- future writer — same reasoning as the family_union CHECK in
-- 0003_graph_integrity.sql.
ALTER TABLE "consent" ADD CONSTRAINT "consent_document_check"
  CHECK (document IN ('tos', 'privacy'));--> statement-breakpoint

-- Append-only for everyone including the owner, exactly as revision and
-- contact_access are. A consent log the subject or the operator can edit is
-- not evidence of consent.
CREATE OR REPLACE FUNCTION forbid_consent_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent table is append-only';
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER consent_no_update BEFORE UPDATE OR DELETE ON consent
  FOR EACH ROW EXECUTE FUNCTION forbid_consent_mutation();--> statement-breakpoint

-- Belt and braces, as for the other two. NOTE: this REVOKE is one-shot and is
-- re-opened by scripts/bootstrap-db.ts's blanket GRANT and by any pg_restore.
-- The matching re-closes in bootstrap-db.ts and docs/runbooks/restore-drill.md
-- are part of this change.
REVOKE UPDATE ON consent FROM app_rw;