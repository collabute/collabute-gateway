ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "granted_bot_scopes" text[];--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "can_read_public_channels" boolean;--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "can_read_private_channels" boolean;--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "capabilities_synced_at" timestamp with time zone;
