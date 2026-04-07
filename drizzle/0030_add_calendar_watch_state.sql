ALTER TABLE "calendar_sync_state" ADD COLUMN "last_webhook_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_channel_id" text;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_resource_id" text;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_resource_uri" text;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_verification_token" text;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_status" text DEFAULT 'inactive';--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_last_renewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_last_error" text;
