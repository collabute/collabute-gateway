DO $$ BEGIN
 CREATE TYPE "public"."AudioChunkStatus" AS ENUM('RECEIVED', 'PROCESSING', 'TRANSCRIBED', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."LinearSyncStatus" AS ENUM('PENDING', 'SYNCED', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingQualityScore" AS ENUM('productive', 'moderate', 'needs-attention');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingSource" AS ENUM('MANUAL', 'GOOGLE_MEET', 'ZOOM');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingStatus" AS ENUM('SCHEDULED', 'IN_PROGRESS', 'PROCESSING', 'COMPLETED', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."NotificationChannel" AS ENUM('SLACK_DM', 'SLACK_CHANNEL', 'EMAIL');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."NotificationStatus" AS ENUM('PENDING', 'SENT', 'DELIVERED', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."TaskPriority" AS ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."TaskStatus" AS ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audio_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"sequence_number" integer NOT NULL,
	"start_time" real NOT NULL,
	"end_time" real NOT NULL,
	"duration" real NOT NULL,
	"storage_url" text NOT NULL,
	"mime_type" text DEFAULT 'audio/webm' NOT NULL,
	"size_bytes" integer NOT NULL,
	"status" "AudioChunkStatus" DEFAULT 'RECEIVED' NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" text NOT NULL,
	CONSTRAINT "audio_chunks_meeting_sequence_unique" UNIQUE("meeting_id","sequence_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "google_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"google_email" text NOT NULL,
	"google_user_id" text,
	"refresh_token" text,
	"granted_scopes" text[],
	"access_token_expires_at" timestamp with time zone,
	"is_connected" boolean DEFAULT true NOT NULL,
	"last_refreshed_at" timestamp with time zone,
	"token_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "google_identities_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "linear_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_user_id" text NOT NULL,
	"linear_email" text,
	"linear_display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "linear_identities_user_workspace_unique" UNIQUE("user_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "linear_teams" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_team_id" text NOT NULL,
	"linear_team_name" text NOT NULL,
	"linear_team_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "linear_teams_team_workspace_unique" UNIQUE("linear_team_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "linear_workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_organization_id" text NOT NULL,
	"linear_organization_name" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"default_team_id" text,
	"default_team_name" text,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "linear_workspaces_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_linear_issues" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_issue_id" text,
	"linear_issue_key" text,
	"linear_issue_url" text,
	"sync_status" "LinearSyncStatus" DEFAULT 'PENDING' NOT NULL,
	"sync_attempts" integer DEFAULT 0 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"task_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "task_linear_issues_task_id_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_participants" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"matched_user_id" text,
	"match_confidence" real,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"meeting_id" text NOT NULL,
	CONSTRAINT "meeting_participants_meeting_email_unique" UNIQUE("meeting_id","email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meetings" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text,
	"source" "MeetingSource" DEFAULT 'MANUAL' NOT NULL,
	"external_id" text,
	"meeting_url" text,
	"status" "MeetingStatus" DEFAULT 'SCHEDULED' NOT NULL,
	"scheduled_start" timestamp with time zone,
	"scheduled_end" timestamp with time zone,
	"actual_start" timestamp with time zone,
	"actual_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"created_by" text,
	"quality_score" "MeetingQualityScore",
	"quality_signals" jsonb
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"channel" "NotificationChannel" NOT NULL,
	"status" "NotificationStatus" DEFAULT 'PENDING' NOT NULL,
	"slack_channel_id" text,
	"slack_message_ts" text,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"task_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "slack_channels_channel_workspace_unique" UNIQUE("channel_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"slack_user_id" text NOT NULL,
	"slack_username" text,
	"slack_email" text,
	"slack_display_name" text,
	"slack_avatar" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "slack_identities_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "slack_identities_user_workspace_unique" UNIQUE("slack_user_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text NOT NULL,
	"access_token" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "slack_workspaces_team_id_unique" UNIQUE("team_id"),
	CONSTRAINT "slack_workspaces_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"extracted_text" text,
	"confidence" real,
	"status" "TaskStatus" DEFAULT 'PENDING' NOT NULL,
	"priority" "TaskPriority" DEFAULT 'MEDIUM' NOT NULL,
	"due_date" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" text NOT NULL,
	"assignee_id" text,
	"created_by_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transcription_segments" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"start_time" real NOT NULL,
	"end_time" real NOT NULL,
	"speaker_label" text,
	"speaker_id" text,
	"confidence" real,
	"transcription_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transcriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"full_text" text NOT NULL,
	"language" text DEFAULT 'en',
	"confidence" real,
	"word_count" integer,
	"duration_seconds" real,
	"model_used" text,
	"processed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" text NOT NULL,
	CONSTRAINT "transcriptions_meeting_id_unique" UNIQUE("meeting_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_events" (
	"id" text PRIMARY KEY NOT NULL,
	"google_event_id" text NOT NULL,
	"google_calendar_id" text DEFAULT 'primary' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"meeting_url" text,
	"attendees" text[],
	"location" text,
	"reminder_10min_sent_at" timestamp with time zone,
	"reminder_1min_sent_at" timestamp with time zone,
	"is_dismissed" boolean DEFAULT false NOT NULL,
	"sync_token" text,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_events_user_google_event_unique" UNIQUE("user_id","google_event_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_sync_state" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"sync_token" text,
	"last_sync_at" timestamp with time zone,
	"next_sync_at" timestamp with time zone,
	"last_error" text,
	"consecutive_errors" text DEFAULT '0',
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_sync_state_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'account_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "account"
      ADD CONSTRAINT "account_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invitation_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "invitation"
      ADD CONSTRAINT "invitation_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'invitation_inviter_id_user_id_fk'
  ) THEN
    ALTER TABLE "invitation"
      ADD CONSTRAINT "invitation_inviter_id_user_id_fk"
      FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'member_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "member"
      ADD CONSTRAINT "member_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'member_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "member"
      ADD CONSTRAINT "member_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "session"
      ADD CONSTRAINT "session_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_slug_uidx" ON "organization" USING btree ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audio_chunks_meeting_id_idx" ON "audio_chunks" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audio_chunks_status_idx" ON "audio_chunks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_identities_email_idx" ON "google_identities" USING btree ("google_email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_identities_google_user_id_idx" ON "google_identities" USING btree ("google_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_identities_user_id_idx" ON "linear_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_identities_linear_user_id_idx" ON "linear_identities" USING btree ("linear_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_teams_workspace_id_idx" ON "linear_teams" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_workspaces_org_id_idx" ON "linear_workspaces" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_workspaces_linear_org_id_idx" ON "linear_workspaces" USING btree ("linear_organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_task_id_idx" ON "task_linear_issues" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_sync_status_idx" ON "task_linear_issues" USING btree ("sync_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_workspace_id_idx" ON "task_linear_issues" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_participants_meeting_id_idx" ON "meeting_participants" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_organization_id_idx" ON "meetings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_external_id_idx" ON "meetings" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_status_idx" ON "meetings" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_created_by_idx" ON "meetings" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_notifications_task_id_idx" ON "task_notifications" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_notifications_status_idx" ON "task_notifications" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_identities_slack_user_id_idx" ON "slack_identities" USING btree ("slack_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_workspaces_team_id_idx" ON "slack_workspaces" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_meeting_id_idx" ON "tasks" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_assignee_id_idx" ON "tasks" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_status_idx" ON "tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcription_segments_transcription_id_idx" ON "transcription_segments" USING btree ("transcription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcriptions_meeting_id_idx" ON "transcriptions" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_user_start_time_idx" ON "calendar_events" USING btree ("user_id","start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_start_time_idx" ON "calendar_events" USING btree ("start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_organization_id_idx" ON "calendar_events" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_sync_state_next_sync_idx" ON "calendar_sync_state" USING btree ("next_sync_at");