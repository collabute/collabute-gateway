CREATE TABLE IF NOT EXISTS "website_signup_records" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"source" text NOT NULL,
	"detected_platform" text NOT NULL,
	"requested_platform" text NOT NULL,
	"page_url" text,
	"referrer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "verification" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "verification" CASCADE;--> statement-breakpoint
DROP INDEX "activity_log_org_id_idx";--> statement-breakpoint
DROP INDEX "org_integration_org_id_idx";--> statement-breakpoint
DROP INDEX "org_settings_org_id_idx";--> statement-breakpoint
DROP INDEX "meeting_conversations_meeting_id_idx";--> statement-breakpoint
DROP INDEX "external_tasks_org_id_idx";--> statement-breakpoint
DROP INDEX "task_conversations_task_id_idx";--> statement-breakpoint
DROP INDEX "folders_user_id_idx";--> statement-breakpoint
DROP INDEX "user_notifications_user_id_idx";--> statement-breakpoint
DROP INDEX "agent_preference_userId_idx";--> statement-breakpoint
DROP INDEX "vercel_installations_org_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "website_signup_records_email_uidx" ON "website_signup_records" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_source_idx" ON "website_signup_records" USING btree ("source");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_detected_platform_idx" ON "website_signup_records" USING btree ("detected_platform");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_requested_platform_idx" ON "website_signup_records" USING btree ("requested_platform");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_created_at_idx" ON "website_signup_records" USING btree ("created_at");