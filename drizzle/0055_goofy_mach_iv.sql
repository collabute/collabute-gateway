CREATE TABLE IF NOT EXISTS "microsoft_oauth_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"scopes" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "microsoft_oauth_tokens_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "calendar_sync_state" RENAME TO "calendar_provider_sync_state";--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_user_google_event_unique";--> statement-breakpoint
ALTER TABLE "calendar_provider_sync_state" DROP CONSTRAINT "calendar_sync_state_user_id_unique";--> statement-breakpoint
DROP INDEX "calendar_sync_state_next_sync_idx";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "external_event_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "external_calendar_id" text DEFAULT 'primary' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "source_url" text;--> statement-breakpoint
ALTER TABLE "calendar_provider_sync_state" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "microsoft_oauth_tokens_user_id_idx" ON "microsoft_oauth_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_provider_sync_state_next_sync_idx" ON "calendar_provider_sync_state" USING btree ("next_sync_at");--> statement-breakpoint
ALTER TABLE "calendar_events" DROP COLUMN "google_event_id";--> statement-breakpoint
ALTER TABLE "calendar_events" DROP COLUMN "google_calendar_id";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_user_provider_event_unique" UNIQUE("user_id","provider","external_event_id");--> statement-breakpoint
ALTER TABLE "calendar_provider_sync_state" ADD CONSTRAINT "calendar_provider_sync_state_user_provider_unique" UNIQUE("user_id","provider");