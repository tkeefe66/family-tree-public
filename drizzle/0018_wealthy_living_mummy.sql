CREATE TYPE "public"."verification_method" AS ENUM('KNOWN_TO_CURATOR', 'EMAIL_ON_FILE', 'PHONE_ON_FILE', 'IN_PERSON', 'OTHER');--> statement-breakpoint
CREATE TABLE "takedown" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"honoured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" uuid NOT NULL,
	"verification_method" "verification_method" NOT NULL,
	"verification_ref" text,
	"group_id" uuid NOT NULL,
	"retracted_at" timestamp with time zone,
	"retracted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "takedown_contact" (
	"takedown_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	CONSTRAINT "takedown_contact_takedown_id_contact_id_pk" PRIMARY KEY("takedown_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "takedown" ADD CONSTRAINT "takedown_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown" ADD CONSTRAINT "takedown_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_contact" ADD CONSTRAINT "takedown_contact_takedown_id_takedown_id_fk" FOREIGN KEY ("takedown_id") REFERENCES "public"."takedown"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_contact" ADD CONSTRAINT "takedown_contact_contact_id_contact_method_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact_method"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_contact" ADD CONSTRAINT "takedown_contact_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "takedown_tenant_person_idx" ON "takedown" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE INDEX "takedown_contact_tenant_idx" ON "takedown_contact" USING btree ("tenant_id");--> statement-breakpoint
-- RLS, matching the pattern every domain table got in 0001_rls.sql. NULLIF
-- guards a pooled connection whose transaction-local app.tenant_id was set and
-- released: current_setting(..., true) then returns '' and ''::uuid raises
-- instead of comparing false.
ALTER TABLE "takedown" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "takedown" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "takedown"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "takedown_contact" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "takedown_contact" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "takedown_contact"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- One LIVE takedown per person. Partial, so a retracted takedown does not
-- block a later one: someone may ask to be removed, change their mind, and
-- ask again. drizzle-kit does not emit partial indexes, so this is hand-written.
CREATE UNIQUE INDEX takedown_one_live_per_person
  ON "takedown" (tenant_id, person_id) WHERE retracted_at IS NULL;--> statement-breakpoint

-- verification_ref points at a record held elsewhere — a ticket id, a message
-- id, a date. The length bound is what stops it becoming the free-text
-- identity_note the spec withdrew in §8.3: a curator CAN still type prose into
-- a 100-character box, but not the licence-photo narrative the field exists to
-- prevent, and the constraint makes the intent enforceable rather than a
-- comment nobody reads.
ALTER TABLE "takedown" ADD CONSTRAINT takedown_ref_is_a_reference
  CHECK (verification_ref IS NULL OR length(verification_ref) <= 100);--> statement-breakpoint

-- Column-level UPDATE, replacing the table-level grant, exactly as 0015 did for
-- app_user. Order matters and is not amendable: a table-level grant authorises
-- every column including future ones, and a column-level REVOKE cannot subtract
-- from it — the privilege check succeeds on the table ACL before column ACLs are
-- consulted. So the table grant goes first and is replaced, not narrowed.
--
-- The effect: retraction is the ONLY mutation the app can make to a takedown
-- row. It cannot rewrite requested_at, cannot change the verification method
-- after the fact, and cannot re-point group_id at a different cascade.
REVOKE UPDATE ON "takedown" FROM app_rw;--> statement-breakpoint
GRANT UPDATE (retracted_at, retracted_by) ON "takedown" TO app_rw;--> statement-breakpoint

-- takedown_contact needs no column-level grant narrowing: the app never
-- updates it, only inserts and reads, and retraction leaves the rows in place
-- as the record of what was reversed. No REVOKE/GRANT here is deliberate, not
-- an omission.