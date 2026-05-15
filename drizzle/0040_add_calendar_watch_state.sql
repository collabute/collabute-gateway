ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "last_webhook_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_channel_id" text;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_resource_id" text;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_resource_uri" text;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_verification_token" text;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_status" text;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_last_renewed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_last_error" text;
