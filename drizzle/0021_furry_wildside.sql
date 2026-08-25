ALTER TABLE "tenant" ADD COLUMN "legacy_open_invites" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "tenant" SET "legacy_open_invites" = true;