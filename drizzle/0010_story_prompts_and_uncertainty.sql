CREATE TYPE "public"."story_prompt" AS ENUM('LIKE', 'FUN', 'SAYING', 'STORY');--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "is_uncertain" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "prompt" "story_prompt" DEFAULT 'STORY' NOT NULL;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "is_uncertain" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "story" ADD COLUMN "deleted_by" uuid;