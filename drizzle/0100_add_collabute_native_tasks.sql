ALTER TYPE "public"."TaskProviderType" ADD VALUE IF NOT EXISTS 'COLLABUTE';--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN IF NOT EXISTS "default_task_destination" text DEFAULT 'COLLABUTE' NOT NULL;
