CREATE TYPE "public"."confidence" AS ENUM('HIGH', 'MEDIUM', 'LOW', 'UNVERIFIED');--> statement-breakpoint
CREATE TYPE "public"."contact_type" AS ENUM('PHONE_MOBILE', 'PHONE_HOME', 'EMAIL', 'ADDRESS');--> statement-breakpoint
CREATE TYPE "public"."contact_visibility" AS ENUM('MEMBERS', 'CURATORS', 'SELF');--> statement-breakpoint
CREATE TYPE "public"."date_precision" AS ENUM('DAY', 'MONTH', 'YEAR');--> statement-breakpoint
CREATE TYPE "public"."date_qualifier" AS ENUM('EXACT', 'ABOUT', 'BEFORE', 'AFTER', 'BETWEEN', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "public"."event_subject_type" AS ENUM('PERSON', 'UNION');--> statement-breakpoint
CREATE TYPE "public"."event_type" AS ENUM('BIRTH', 'DEATH', 'BURIAL', 'MARRIAGE', 'DIVORCE', 'IMMIGRATION', 'NATURALIZATION', 'RESIDENCE', 'MILITARY', 'OCCUPATION', 'EDUCATION', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."membership_role" AS ENUM('CURATOR', 'MEMBER');--> statement-breakpoint
CREATE TYPE "public"."name_type" AS ENUM('BIRTH', 'MARRIED', 'RELIGIOUS', 'NICKNAME', 'ANGLICIZED', 'ALTERNATE');--> statement-breakpoint
CREATE TYPE "public"."parent_relationship" AS ENUM('BIOLOGICAL', 'ADOPTED', 'STEP', 'FOSTER', 'GUARDIAN', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "public"."privacy_override" AS ENUM('DEFAULT', 'ALWAYS_HIDE', 'ALWAYS_SHOW');--> statement-breakpoint
CREATE TYPE "public"."sex_at_birth" AS ENUM('M', 'F', 'U');--> statement-breakpoint
CREATE TYPE "public"."source_type" AS ENUM('DOCUMENT', 'PHOTO', 'ORAL', 'WEBSITE', 'RECORD');--> statement-breakpoint
CREATE TYPE "public"."story_subject_type" AS ENUM('PERSON', 'UNION', 'NONE');--> statement-breakpoint
CREATE TYPE "public"."union_type" AS ENUM('MARRIAGE', 'PARTNERSHIP', 'UNKNOWN');--> statement-breakpoint
CREATE TABLE "app_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"google_sub" text,
	"password_hash" text,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_user_email_unique" UNIQUE("email"),
	CONSTRAINT "app_user_google_sub_unique" UNIQUE("google_sub")
);
--> statement-breakpoint
CREATE TABLE "child_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"union_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"relationship_to_parent_a" "parent_relationship" DEFAULT 'UNKNOWN' NOT NULL,
	"relationship_to_parent_b" "parent_relationship" DEFAULT 'UNKNOWN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_method" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"type" "contact_type" NOT NULL,
	"value_encrypted" "bytea" NOT NULL,
	"value_hash" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"visibility" "contact_visibility" DEFAULT 'MEMBERS' NOT NULL,
	"export_opt_out" boolean DEFAULT false NOT NULL,
	"suppressed_at" timestamp with time zone,
	"suppressed_by" uuid,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subject_type" "event_subject_type" NOT NULL,
	"subject_id" uuid NOT NULL,
	"type" "event_type" NOT NULL,
	"date_qualifier" date_qualifier DEFAULT 'UNKNOWN' NOT NULL,
	"date_precision" date_precision DEFAULT 'DAY' NOT NULL,
	"date_start" date,
	"date_end" date,
	"date_text" text,
	"place_id" uuid,
	"description" text,
	"is_preferred" boolean DEFAULT false NOT NULL,
	"source_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "family_union" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"partner_a_id" uuid,
	"partner_b_id" uuid,
	"type" "union_type" DEFAULT 'UNKNOWN' NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"r2_key" text NOT NULL,
	"mime" text NOT NULL,
	"original_filename" text,
	"caption" text,
	"taken_date_qualifier" date_qualifier DEFAULT 'UNKNOWN' NOT NULL,
	"taken_date_precision" date_precision DEFAULT 'DAY' NOT NULL,
	"taken_date_start" date,
	"taken_date_end" date,
	"taken_date_text" text,
	"uploaded_by" uuid,
	"exif" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "media_tag" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"bounding_box" jsonb,
	"tagged_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membership" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "membership_role" DEFAULT 'MEMBER' NOT NULL,
	"linked_person_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invited_by" uuid
);
--> statement-breakpoint
CREATE TABLE "person" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sex_at_birth" "sex_at_birth" DEFAULT 'U' NOT NULL,
	"privacy_override" "privacy_override" DEFAULT 'DEFAULT' NOT NULL,
	"notes" text,
	"merged_into_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "person_name" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"type" "name_type" DEFAULT 'BIRTH' NOT NULL,
	"given" text,
	"middle" text,
	"surname" text,
	"suffix" text,
	"is_preferred" boolean DEFAULT false NOT NULL,
	"source_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "place" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"raw_text" text NOT NULL,
	"normalized_name" text,
	"lat" double precision,
	"lng" double precision,
	"country" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"record_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"redacted" boolean DEFAULT false NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"type" "source_type" NOT NULL,
	"title" text NOT NULL,
	"citation" text,
	"url" text,
	"media_id" uuid,
	"confidence" "confidence" DEFAULT 'MEDIUM' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subject_type" "story_subject_type" DEFAULT 'NONE' NOT NULL,
	"subject_id" uuid,
	"title" text,
	"body_text" text,
	"audio_r2_key" text,
	"transcript" text,
	"author_user_id" uuid,
	"about_year" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_by" uuid,
	"plan" text DEFAULT 'free' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "child_link" ADD CONSTRAINT "child_link_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "child_link" ADD CONSTRAINT "child_link_union_id_family_union_id_fk" FOREIGN KEY ("union_id") REFERENCES "public"."family_union"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "child_link" ADD CONSTRAINT "child_link_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_method" ADD CONSTRAINT "contact_method_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_method" ADD CONSTRAINT "contact_method_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_place_id_place_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."place"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_union" ADD CONSTRAINT "family_union_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_union" ADD CONSTRAINT "family_union_partner_a_id_person_id_fk" FOREIGN KEY ("partner_a_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_union" ADD CONSTRAINT "family_union_partner_b_id_person_id_fk" FOREIGN KEY ("partner_b_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tag" ADD CONSTRAINT "media_tag_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tag" ADD CONSTRAINT "media_tag_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tag" ADD CONSTRAINT "media_tag_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_name" ADD CONSTRAINT "person_name_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_name" ADD CONSTRAINT "person_name_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place" ADD CONSTRAINT "place_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision" ADD CONSTRAINT "revision_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source" ADD CONSTRAINT "source_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story" ADD CONSTRAINT "story_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "child_link_tenant_union_idx" ON "child_link" USING btree ("tenant_id","union_id");--> statement-breakpoint
CREATE INDEX "child_link_tenant_person_idx" ON "child_link" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE INDEX "contact_tenant_person_idx" ON "contact_method" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE INDEX "contact_tenant_hash_idx" ON "contact_method" USING btree ("tenant_id","value_hash");--> statement-breakpoint
CREATE INDEX "event_tenant_subject_idx" ON "event" USING btree ("tenant_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "family_union_tenant_idx" ON "family_union" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "media_tenant_idx" ON "media" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "media_tag_tenant_idx" ON "media_tag" USING btree ("tenant_id","media_id");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_pk" ON "membership" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "person_tenant_idx" ON "person" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "person_name_tenant_idx" ON "person_name" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE INDEX "place_tenant_idx" ON "place" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "revision_tenant_record_idx" ON "revision" USING btree ("tenant_id","table_name","record_id");--> statement-breakpoint
CREATE INDEX "source_tenant_idx" ON "source" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "story_tenant_idx" ON "story" USING btree ("tenant_id","id");