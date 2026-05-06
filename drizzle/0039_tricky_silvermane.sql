DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'MeetingStatus'
      AND e.enumlabel = 'TRANSCRIPT_READY'
  ) THEN
    ALTER TYPE "public"."MeetingStatus" ADD VALUE 'TRANSCRIPT_READY' BEFORE 'COMPLETED';
  END IF;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "posthog_mcp_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text,
	"code_verifier_encrypted" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp NOT NULL,
	"consumed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "posthog_mcp_oauth_states_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_search_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"transcription_id" text,
	"source" text NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(1536),
	"embedding_model" text,
	"start_time" real,
	"end_time" real,
	"speaker_label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
ALTER TABLE IF EXISTS "verification" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE IF EXISTS "verification" CASCADE;--> statement-breakpoint
DROP INDEX IF EXISTS "activity_log_org_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "org_integration_org_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "org_settings_org_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "meeting_conversations_meeting_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "external_tasks_org_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "task_conversations_task_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "folders_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "user_notifications_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "agent_preference_userId_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "vercel_installations_org_idx";--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'posthog_mcp_oauth_states_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "posthog_mcp_oauth_states"
      ADD CONSTRAINT "posthog_mcp_oauth_states_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'posthog_mcp_oauth_states_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "posthog_mcp_oauth_states"
      ADD CONSTRAINT "posthog_mcp_oauth_states_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posthog_mcp_oauth_states_state_hash_idx" ON "posthog_mcp_oauth_states" USING btree ("state_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posthog_mcp_oauth_states_org_created_idx" ON "posthog_mcp_oauth_states" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_search_chunks_organization_id_idx" ON "meeting_search_chunks" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_search_chunks_meeting_id_idx" ON "meeting_search_chunks" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_search_chunks_source_idx" ON "meeting_search_chunks" USING btree ("source");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "website_signup_records_email_uidx" ON "website_signup_records" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_source_idx" ON "website_signup_records" USING btree ("source");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_detected_platform_idx" ON "website_signup_records" USING btree ("detected_platform");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_requested_platform_idx" ON "website_signup_records" USING btree ("requested_platform");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "website_signup_records_created_at_idx" ON "website_signup_records" USING btree ("created_at");
