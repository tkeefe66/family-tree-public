CREATE TYPE "public"."tenant_status" AS ENUM('ACTIVE', 'SUSPENDED');--> statement-breakpoint
ALTER TABLE "tenant" ADD COLUMN "status" "tenant_status" DEFAULT 'ACTIVE' NOT NULL;