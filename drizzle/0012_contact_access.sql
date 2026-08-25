CREATE TABLE "contact_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"viewer_id" uuid,
	"revealed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_access" ADD CONSTRAINT "contact_access_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_access" ADD CONSTRAINT "contact_access_contact_id_contact_method_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact_method"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_access_tenant_contact_idx" ON "contact_access" USING btree ("tenant_id","contact_id");--> statement-breakpoint
-- RLS, matching the pattern every domain table got in 0001_rls.sql. NULLIF
-- guards a pooled connection whose transaction-local app.tenant_id was set and
-- released: current_setting(..., true) then returns '' and ''::uuid raises
-- instead of comparing false.
ALTER TABLE "contact_access" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "contact_access" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "contact_access"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- Append-only for everyone including the owner, exactly as revision is. An
-- access log editable by the people it audits is not an access log.
CREATE OR REPLACE FUNCTION forbid_contact_access_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'contact_access table is append-only';
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER contact_access_no_update BEFORE UPDATE OR DELETE ON contact_access
  FOR EACH ROW EXECUTE FUNCTION forbid_contact_access_mutation();--> statement-breakpoint

-- Belt and braces, as for revision: the trigger blocks everyone, and app_rw
-- additionally has no UPDATE privilege.
REVOKE UPDATE ON contact_access FROM app_rw;
