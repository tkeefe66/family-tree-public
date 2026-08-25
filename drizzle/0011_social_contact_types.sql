-- Plan B (contacts): three social profile types.
--
-- Pure DDL on purpose. Postgres will not let a value added by ALTER TYPE ...
-- ADD VALUE be USED in the same transaction, and drizzle runs each migration
-- file in one transaction -- so nothing here may insert a row of a new type.
--
-- Appended in this order to match src/lib/db/schema.ts. As with
-- 0007_gender_values.sql: never run drizzle-kit push or introspect against a
-- database. Given any live-vs-snapshot enum order drift, it emits DROP TYPE
-- plus a full table rewrite.
ALTER TYPE "public"."contact_type" ADD VALUE 'LINKEDIN';--> statement-breakpoint
ALTER TYPE "public"."contact_type" ADD VALUE 'FACEBOOK';--> statement-breakpoint
ALTER TYPE "public"."contact_type" ADD VALUE 'INSTAGRAM';
