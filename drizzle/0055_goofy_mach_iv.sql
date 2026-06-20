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
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'calendar_sync_state')
		AND NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'calendar_provider_sync_state') THEN
		EXECUTE 'ALTER TABLE "calendar_sync_state" RENAME TO "calendar_provider_sync_state"';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT IF EXISTS "calendar_events_user_google_event_unique";--> statement-breakpoint
ALTER TABLE "calendar_provider_sync_state" DROP CONSTRAINT IF EXISTS "calendar_sync_state_user_id_unique";--> statement-breakpoint
DROP INDEX IF EXISTS "calendar_sync_state_next_sync_idx";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "external_event_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "external_calendar_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "source_url" text;--> statement-breakpoint
UPDATE "calendar_events" SET "external_event_id" = "google_event_id" WHERE "external_event_id" IS NULL AND "google_event_id" IS NOT NULL;--> statement-breakpoint
UPDATE "calendar_events" SET "external_calendar_id" = "google_calendar_id" WHERE "external_calendar_id" IS NULL AND "google_calendar_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "external_calendar_id" SET DEFAULT 'primary';--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "external_event_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "external_calendar_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "google_event_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "google_calendar_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_provider_sync_state" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "microsoft_oauth_tokens_user_id_idx" ON "microsoft_oauth_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_provider_sync_state_next_sync_idx" ON "calendar_provider_sync_state" USING btree ("next_sync_at");--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_user_provider_event_unique') THEN
		ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_user_provider_event_unique" UNIQUE("user_id","provider","external_event_id");
	END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_provider_sync_state_user_provider_unique') THEN
		ALTER TABLE "calendar_provider_sync_state" ADD CONSTRAINT "calendar_provider_sync_state_user_provider_unique" UNIQUE("user_id","provider");
	END IF;
END $$;
