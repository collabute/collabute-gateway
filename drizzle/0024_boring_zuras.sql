CREATE TYPE "public"."AudioChunkStatus" AS ENUM('RECEIVED', 'PROCESSING', 'TRANSCRIBED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."CreditTransactionType" AS ENUM('REFERRAL_SIGNUP', 'REFERRAL_CONVERSION', 'INVITEE_BONUS', 'MANUAL_ADJUSTMENT', 'CREDIT_USED', 'CREDIT_EXPIRED');--> statement-breakpoint
CREATE TYPE "public"."LinearSyncStatus" AS ENUM('PENDING', 'SYNCED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."MeetingQualityScore" AS ENUM('productive', 'moderate', 'needs-attention');--> statement-breakpoint
CREATE TYPE "public"."MeetingSource" AS ENUM('MANUAL', 'GOOGLE_MEET', 'ZOOM');--> statement-breakpoint
CREATE TYPE "public"."MeetingStatus" AS ENUM('SCHEDULED', 'IN_PROGRESS', 'PROCESSING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."NormalizedTaskPriority" AS ENUM('NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT');--> statement-breakpoint
CREATE TYPE "public"."NormalizedTaskStatus" AS ENUM('BACKLOG', 'TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."NotificationChannel" AS ENUM('SLACK_DM', 'SLACK_CHANNEL', 'EMAIL');--> statement-breakpoint
CREATE TYPE "public"."NotificationSourceType" AS ENUM('MEETING', 'SUGGESTION', 'EXTERNAL_TASK', 'SYSTEM');--> statement-breakpoint
CREATE TYPE "public"."NotificationStatus" AS ENUM('PENDING', 'SENT', 'DELIVERED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."ReferralStatus" AS ENUM('PENDING', 'ONBOARDED', 'CONVERTED', 'EXPIRED');--> statement-breakpoint
CREATE TYPE "public"."SuggestionStatus" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."SuggestionType" AS ENUM('CREATE_TASK', 'UPDATE_TASK', 'CHANGE_STATUS', 'CHANGE_PRIORITY', 'UPDATE_DUE_DATE', 'ASSIGN_TASK', 'ADD_COMMENT', 'LINK_TASKS');--> statement-breakpoint
CREATE TYPE "public"."TaskPriority" AS ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT');--> statement-breakpoint
CREATE TYPE "public"."TaskProviderType" AS ENUM('LINEAR', 'JIRA', 'ASANA', 'MONDAY');--> statement-breakpoint
CREATE TYPE "public"."TaskStatus" AS ENUM('PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."TriageTier" AS ENUM('critical', 'should-do', 'nice-to-have');--> statement-breakpoint
CREATE TYPE "public"."UserNotificationType" AS ENUM('SUGGESTION_CREATED', 'TASK_APPROVED', 'TASK_UPDATED', 'TASK_CREATED', 'MEETING_COMPLETED', 'TRANSCRIPT_READY', 'SYNC_COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."LinearAgentSessionStatus" AS ENUM('ACTIVE', 'COMPLETED', 'ERROR', 'AWAITING_INPUT');--> statement-breakpoint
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
	"inviter_id" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp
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
	"onboarding_completed" boolean DEFAULT false NOT NULL,
	"primary_domain" text,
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
	"job_title" text,
	"referral_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email"),
	CONSTRAINT "user_referral_code_unique" UNIQUE("referral_code")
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
CREATE TABLE IF NOT EXISTS "organization_activity_log" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_integration_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"integration_type" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"allowed_roles" jsonb DEFAULT '["admin","owner"]'::jsonb NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"installed_by" text,
	"installed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"display_name" text,
	"timezone" text DEFAULT 'UTC',
	"allow_member_invites" boolean DEFAULT false NOT NULL,
	"require_admin_approval" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_settings_organization_id_unique" UNIQUE("organization_id")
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
	"attendee_profiles" jsonb,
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
CREATE TABLE IF NOT EXISTS "meeting_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "external_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_type" "TaskProviderType" NOT NULL,
	"connection_id" text NOT NULL,
	"external_id" text NOT NULL,
	"external_key" text NOT NULL,
	"external_url" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"status" "NormalizedTaskStatus" NOT NULL,
	"priority" "NormalizedTaskPriority" DEFAULT 'NONE' NOT NULL,
	"assignee_user_id" text,
	"assignee_external_id" text,
	"assignee_name" text,
	"assignee_avatar_url" text,
	"reporter_external_id" text,
	"due_date" timestamp with time zone,
	"provider_metadata" jsonb,
	"sync_direction" text DEFAULT 'inbound' NOT NULL,
	"last_synced_at" timestamp with time zone NOT NULL,
	"sync_version" integer DEFAULT 1 NOT NULL,
	"internal_task_id" text,
	"external_created_at" timestamp with time zone,
	"external_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "external_tasks_connection_external_id" UNIQUE("connection_id","external_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "external_task_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"external_id" text NOT NULL,
	"external_task_id" text NOT NULL,
	"external_user_id" text,
	"external_user_name" text,
	"body" text NOT NULL,
	"body_html" text,
	"external_created_at" timestamp with time zone,
	"external_updated_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "folder_calendar_events" (
	"id" text PRIMARY KEY NOT NULL,
	"folder_id" text NOT NULL,
	"calendar_event_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folder_calendar_events_unique" UNIQUE("folder_id","calendar_event_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "folder_meetings" (
	"id" text PRIMARY KEY NOT NULL,
	"folder_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folder_meetings_unique" UNIQUE("folder_id","meeting_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "folder_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"folder_id" text NOT NULL,
	"task_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folder_tasks_unique" UNIQUE("folder_id","task_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "folders" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"color" text DEFAULT '#3B82F6' NOT NULL,
	"icon" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folders_user_name_unique" UNIQUE("user_id","name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "google_oauth_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"scopes" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_oauth_tokens_user_id_unique" UNIQUE("user_id")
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
CREATE TABLE IF NOT EXISTS "linear_agent_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"linear_app_user_id" text NOT NULL,
	"linear_organization_id" text NOT NULL,
	"linear_organization_name" text,
	"access_token" text NOT NULL,
	"webhook_secret" text,
	"team_ids" jsonb DEFAULT '[]'::jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "linear_agent_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_session_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"linear_issue_id" text,
	"linear_issue_identifier" text,
	"linear_issue_title" text,
	"status" "LinearAgentSessionStatus" DEFAULT 'ACTIVE' NOT NULL,
	"conversation_id" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "linear_agent_sessions_linear_session_id_unique" UNIQUE("linear_session_id")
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
CREATE TABLE IF NOT EXISTS "slack_channel_monitors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"filter_keywords" text[],
	"monitor_threads" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_channel_monitors_org_channel_unique" UNIQUE("organization_id","channel_id")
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
CREATE TABLE IF NOT EXISTS "slack_message_buffer" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text,
	"message_ts" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"text" text NOT NULL,
	"metadata" jsonb,
	"processed" boolean DEFAULT false NOT NULL,
	"batch_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_message_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"message_ts" text NOT NULL,
	"thread_ts" text,
	"last_reply_ts" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" text NOT NULL,
	"task_id" text,
	"meeting_id" text,
	CONSTRAINT "slack_message_threads_channel_message_unique" UNIQUE("channel_id","message_ts","workspace_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slack_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"trigger" text NOT NULL,
	"context_type" text NOT NULL,
	"context_id" text NOT NULL,
	"suggestion_type" text NOT NULL,
	"recipient_id" text NOT NULL,
	"recipient_name" text NOT NULL,
	"recipient_type" text NOT NULL,
	"message" text NOT NULL,
	"message_blocks" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"relevance_score" real DEFAULT 0.5 NOT NULL,
	"ai_reasoning" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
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
CREATE TABLE IF NOT EXISTS "suggestion_failures" (
	"id" text PRIMARY KEY NOT NULL,
	"event_name" text NOT NULL,
	"event_data" jsonb NOT NULL,
	"error_message" text NOT NULL,
	"error_stack" text,
	"retry_count" real DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggestion_audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"suggestion_id" text NOT NULL,
	"action" text NOT NULL,
	"actor_user_id" text,
	"actor_type" text NOT NULL,
	"previous_status" "SuggestionStatus",
	"new_status" "SuggestionStatus",
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggestion_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"suggestion_id" text NOT NULL,
	"original_title" text,
	"original_description" text,
	"original_priority" "NormalizedTaskPriority",
	"original_due_date" timestamp with time zone,
	"original_confidence" real,
	"original_assignee_id" text,
	"original_assignee_name" text,
	"final_title" text,
	"final_description" text,
	"final_priority" "NormalizedTaskPriority",
	"final_due_date" timestamp with time zone,
	"final_assignee_id" text,
	"title_modified" boolean DEFAULT false NOT NULL,
	"description_modified" boolean DEFAULT false NOT NULL,
	"priority_modified" boolean DEFAULT false NOT NULL,
	"due_date_modified" boolean DEFAULT false NOT NULL,
	"assignee_modified" boolean DEFAULT false NOT NULL,
	"action" text NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"type" "SuggestionType" NOT NULL,
	"status" "SuggestionStatus" DEFAULT 'PENDING' NOT NULL,
	"source_type" text NOT NULL,
	"source_meeting_id" text,
	"source_context" text,
	"title" text NOT NULL,
	"description" text,
	"suggested_title" text,
	"suggested_description" text,
	"suggested_priority" "NormalizedTaskPriority",
	"suggested_due_date" timestamp with time zone,
	"suggested_assignee_id" text,
	"target_external_task_id" text,
	"target_internal_task_id" text,
	"proposed_changes" jsonb,
	"confidence" real DEFAULT 0.5 NOT NULL,
	"confidence_factors" jsonb,
	"suggested_assignee_linear_id" text,
	"suggested_assignee_name" text,
	"raw_due_date_expression" text,
	"duplicate_of" text,
	"duplicate_indicator" jsonb,
	"related_external_task_ids" jsonb,
	"related_external_task_keys" jsonb,
	"inferred_labels" jsonb,
	"triage_tier" "TriageTier",
	"triage_reason" text,
	"triage_score" real,
	"triaged_at" timestamp with time zone,
	"provider_type" "TaskProviderType",
	"connection_id" text,
	"target_project_id" text,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_user_id" text,
	"rejection_reason" text,
	"executed_at" timestamp with time zone,
	"execution_result" jsonb,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"created_for_user_id" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "provider_user_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_user_id" text NOT NULL,
	"provider_email" text,
	"provider_display_name" text,
	"match_confidence" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"connection_id" text NOT NULL,
	CONSTRAINT "provider_user_mappings_user_connection" UNIQUE("user_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_provider_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_type" "TaskProviderType" NOT NULL,
	"provider_workspace_id" text NOT NULL,
	"provider_workspace_name" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"webhook_secret" text,
	"webhook_id" text,
	"default_project_id" text,
	"default_project_name" text,
	"sync_enabled" boolean DEFAULT true NOT NULL,
	"last_full_sync_at" timestamp with time zone,
	"sync_in_progress" boolean DEFAULT false NOT NULL,
	"sync_started_at" timestamp with time zone,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "task_provider_connections_org_provider" UNIQUE("organization_id","provider_type")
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
CREATE TABLE IF NOT EXISTS "meeting_summaries" (
	"id" text PRIMARY KEY NOT NULL,
	"summary" text NOT NULL,
	"cleaned_text" text NOT NULL,
	"ai_model" text NOT NULL,
	"topics" jsonb,
	"processed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transcription_id" text NOT NULL,
	CONSTRAINT "meeting_summaries_transcription_id_unique" UNIQUE("transcription_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"type" "UserNotificationType" NOT NULL,
	"source_type" "NotificationSourceType",
	"source_id" text,
	"action_url" text,
	"metadata" jsonb,
	"read" boolean DEFAULT false NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_preference" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"autonomy_level" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_access_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_write_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"action_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"rejected_by" text,
	"rejected_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"method" text NOT NULL,
	"tool_name" text,
	"client_id" text,
	"scope_set" text[] DEFAULT '{}' NOT NULL,
	"auth_flow" text,
	"redacted_args_summary" jsonb,
	"status" text NOT NULL,
	"error_code" text,
	"latency_ms" integer NOT NULL,
	"result_size_bytes" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_access_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"grant_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_auth_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"client_id" text NOT NULL,
	"client_name" text,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_challenge_method" text DEFAULT 'S256' NOT NULL,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"grant_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_device_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"client_id" text DEFAULT 'mcp-device-client' NOT NULL,
	"client_name" text,
	"requested_scopes" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"grant_id" text,
	"organization_id" text,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_name" text,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_refresh_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"client_id" text DEFAULT 'mcp-client' NOT NULL,
	"client_name" text,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"grant_id" text,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feedback_items" (
	"id" text PRIMARY KEY NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"source_url" text,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"raw_content" text,
	"file_urls" jsonb,
	"file_types" jsonb,
	"submitted_at" timestamp with time zone,
	"submitted_by_user_id" text,
	"submitted_by_email" text,
	"submitted_by_name" text,
	"vote_count" integer,
	"external_metadata" jsonb,
	"processing_status" text DEFAULT 'pending' NOT NULL,
	"processed_at" timestamp with time zone,
	"processing_error" text,
	"extracted_insights" jsonb,
	"embedding" vector(1536),
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "feedback_integrations" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_type" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"config" jsonb,
	"last_synced_at" timestamp with time zone,
	"last_sync_item_count" text,
	"sync_status" text DEFAULT 'active' NOT NULL,
	"sync_error" text,
	"webhook_id" text,
	"webhook_secret" text,
	"subscription_id" text,
	"display_name" text,
	"description" text,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_insights" (
	"id" text PRIMARY KEY NOT NULL,
	"insight_type" text NOT NULL,
	"category" text,
	"title" text NOT NULL,
	"description" text,
	"summary" text,
	"frequency" integer DEFAULT 1 NOT NULL,
	"unique_users" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"trend" text,
	"trend_score" real,
	"impact_score" real,
	"effort_estimate" text,
	"related_feedback_ids" jsonb,
	"related_task_ids" jsonb,
	"related_meeting_ids" jsonb,
	"source_quotes" jsonb,
	"embedding" vector(1536),
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "build_recommendations" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"rationale" text,
	"demand_score" real NOT NULL,
	"impact_score" real NOT NULL,
	"effort_score" real NOT NULL,
	"strategic_score" real,
	"overall_score" real NOT NULL,
	"recommendation_type" text NOT NULL,
	"priority" text NOT NULL,
	"effort_estimate" text,
	"supporting_feedback_ids" jsonb,
	"supporting_insight_ids" jsonb,
	"user_quotes" jsonb,
	"vote_count" integer DEFAULT 0,
	"dependencies" jsonb,
	"prerequisites" jsonb,
	"status" text DEFAULT 'suggested' NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_user_id" text,
	"rejected_at" timestamp with time zone,
	"rejected_by_user_id" text,
	"rejection_reason" text,
	"related_task_id" text,
	"related_suggestion_id" text,
	"roadmap_quarter" text,
	"roadmap_sprint" text,
	"generated_at" timestamp with time zone,
	"generation_batch_id" text,
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "credit_account" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"balance_cents" integer DEFAULT 0 NOT NULL,
	"lifetime_earned_cents" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credit_account_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "credit_transaction" (
	"id" text PRIMARY KEY NOT NULL,
	"credit_account_id" text NOT NULL,
	"type" "CreditTransactionType" NOT NULL,
	"amount_cents" integer NOT NULL,
	"balance_after_cents" integer NOT NULL,
	"referral_id" text,
	"description" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "referral" (
	"id" text PRIMARY KEY NOT NULL,
	"referrer_user_id" text NOT NULL,
	"referred_user_id" text NOT NULL,
	"referred_organization_id" text,
	"status" "ReferralStatus" DEFAULT 'PENDING' NOT NULL,
	"onboarded_at" timestamp,
	"converted_at" timestamp,
	"seat_count" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_billing" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"status" text,
	"current_period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_billing_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_usage_counters" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"meetings_used" integer DEFAULT 0 NOT NULL,
	"ai_actions_used" integer DEFAULT 0 NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_usage_counters_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vercel_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"configuration_id" text NOT NULL,
	"team_id" text,
	"source" text,
	"installed_by" text,
	"installed_at" timestamp DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vercel_pending_links" (
	"id" text PRIMARY KEY NOT NULL,
	"configuration_id" text,
	"team_id" text,
	"source" text,
	"next_url" text,
	"encrypted_payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"claimed_by" text,
	"claimed_organization_id" text,
	"claimed_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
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
END $$;--> statement-breakpoint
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
END $$;--> statement-breakpoint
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
END $$;--> statement-breakpoint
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
END $$;--> statement-breakpoint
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
END $$;--> statement-breakpoint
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
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_activity_log_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "organization_activity_log"
      ADD CONSTRAINT "organization_activity_log_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_activity_log_actor_id_user_id_fk'
  ) THEN
    ALTER TABLE "organization_activity_log"
      ADD CONSTRAINT "organization_activity_log_actor_id_user_id_fk"
      FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_integration_settings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "organization_integration_settings"
      ADD CONSTRAINT "organization_integration_settings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_integration_settings_installed_by_user_id_fk'
  ) THEN
    ALTER TABLE "organization_integration_settings"
      ADD CONSTRAINT "organization_integration_settings_installed_by_user_id_fk"
      FOREIGN KEY ("installed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_settings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "organization_settings"
      ADD CONSTRAINT "organization_settings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_calendar_events_folder_id_folders_id_fk'
  ) THEN
    ALTER TABLE "folder_calendar_events"
      ADD CONSTRAINT "folder_calendar_events_folder_id_folders_id_fk"
      FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_calendar_events_calendar_event_id_calendar_events_id_fk'
  ) THEN
    ALTER TABLE "folder_calendar_events"
      ADD CONSTRAINT "folder_calendar_events_calendar_event_id_calendar_events_id_fk"
      FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_meetings_folder_id_folders_id_fk'
  ) THEN
    ALTER TABLE "folder_meetings"
      ADD CONSTRAINT "folder_meetings_folder_id_folders_id_fk"
      FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_meetings_meeting_id_meetings_id_fk'
  ) THEN
    ALTER TABLE "folder_meetings"
      ADD CONSTRAINT "folder_meetings_meeting_id_meetings_id_fk"
      FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_tasks_folder_id_folders_id_fk'
  ) THEN
    ALTER TABLE "folder_tasks"
      ADD CONSTRAINT "folder_tasks_folder_id_folders_id_fk"
      FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'folder_tasks_task_id_tasks_id_fk'
  ) THEN
    ALTER TABLE "folder_tasks"
      ADD CONSTRAINT "folder_tasks_task_id_tasks_id_fk"
      FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meetings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meetings"
      ADD CONSTRAINT "meetings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meetings_created_by_user_id_fk'
  ) THEN
    ALTER TABLE "meetings"
      ADD CONSTRAINT "meetings_created_by_user_id_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_notifications_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_notifications"
      ADD CONSTRAINT "user_notifications_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_notifications_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "user_notifications"
      ADD CONSTRAINT "user_notifications_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_preference_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_preference"
      ADD CONSTRAINT "agent_preference_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_access_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_access_tokens"
      ADD CONSTRAINT "agent_access_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_access_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_access_tokens"
      ADD CONSTRAINT "agent_access_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_approved_by_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_approved_by_user_id_fk"
      FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_rejected_by_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_rejected_by_user_id_fk"
      FOREIGN KEY ("rejected_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_audit_logs_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_audit_logs"
      ADD CONSTRAINT "mcp_audit_logs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_audit_logs_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_audit_logs"
      ADD CONSTRAINT "mcp_audit_logs_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_grants_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_grants"
      ADD CONSTRAINT "mcp_oauth_grants_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_grants_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_grants"
      ADD CONSTRAINT "mcp_oauth_grants_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'credit_account_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "credit_account"
      ADD CONSTRAINT "credit_account_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'credit_transaction_credit_account_id_credit_account_id_fk'
  ) THEN
    ALTER TABLE "credit_transaction"
      ADD CONSTRAINT "credit_transaction_credit_account_id_credit_account_id_fk"
      FOREIGN KEY ("credit_account_id") REFERENCES "public"."credit_account"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'credit_transaction_referral_id_referral_id_fk'
  ) THEN
    ALTER TABLE "credit_transaction"
      ADD CONSTRAINT "credit_transaction_referral_id_referral_id_fk"
      FOREIGN KEY ("referral_id") REFERENCES "public"."referral"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'referral_referrer_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "referral"
      ADD CONSTRAINT "referral_referrer_user_id_user_id_fk"
      FOREIGN KEY ("referrer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'referral_referred_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "referral"
      ADD CONSTRAINT "referral_referred_user_id_user_id_fk"
      FOREIGN KEY ("referred_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'referral_referred_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "referral"
      ADD CONSTRAINT "referral_referred_organization_id_organization_id_fk"
      FOREIGN KEY ("referred_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_billing_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "organization_billing"
      ADD CONSTRAINT "organization_billing_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'organization_usage_counters_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "organization_usage_counters"
      ADD CONSTRAINT "organization_usage_counters_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_installations_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "vercel_installations"
      ADD CONSTRAINT "vercel_installations_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_installations_installed_by_user_id_fk'
  ) THEN
    ALTER TABLE "vercel_installations"
      ADD CONSTRAINT "vercel_installations_installed_by_user_id_fk"
      FOREIGN KEY ("installed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_pending_links_claimed_by_user_id_fk'
  ) THEN
    ALTER TABLE "vercel_pending_links"
      ADD CONSTRAINT "vercel_pending_links_claimed_by_user_id_fk"
      FOREIGN KEY ("claimed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_pending_links_claimed_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "vercel_pending_links"
      ADD CONSTRAINT "vercel_pending_links_claimed_organization_id_organization_id_fk"
      FOREIGN KEY ("claimed_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_slug_uidx" ON "organization" USING btree ("slug");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_primary_domain_idx" ON "organization" USING btree ("primary_domain");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activity_log_org_id_idx" ON "organization_activity_log" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activity_log_actor_id_idx" ON "organization_activity_log" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activity_log_created_at_idx" ON "organization_activity_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_integration_org_id_idx" ON "organization_integration_settings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_integration_type_idx" ON "organization_integration_settings" USING btree ("organization_id","integration_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_settings_org_id_idx" ON "organization_settings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audio_chunks_meeting_id_idx" ON "audio_chunks" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audio_chunks_status_idx" ON "audio_chunks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_user_start_time_idx" ON "calendar_events" USING btree ("user_id","start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_start_time_idx" ON "calendar_events" USING btree ("start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_organization_id_idx" ON "calendar_events" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_sync_state_next_sync_idx" ON "calendar_sync_state" USING btree ("next_sync_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_conversations_meeting_id_idx" ON "meeting_conversations" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_conversations_user_id_idx" ON "meeting_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_conversations_meeting_user_idx" ON "meeting_conversations" USING btree ("meeting_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_id_idx" ON "external_tasks" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_connection_id_idx" ON "external_tasks" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_status_idx" ON "external_tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_assignee_idx" ON "external_tasks" USING btree ("assignee_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_internal_task_idx" ON "external_tasks" USING btree ("internal_task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_external_key_idx" ON "external_tasks" USING btree ("external_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_status_updated_idx" ON "external_tasks" USING btree ("organization_id","status","external_updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_task_idx" ON "external_task_comments" USING btree ("external_task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_external_id_idx" ON "external_task_comments" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_user_idx" ON "external_task_comments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_calendar_events_folder_id_idx" ON "folder_calendar_events" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_calendar_events_event_id_idx" ON "folder_calendar_events" USING btree ("calendar_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_meetings_folder_id_idx" ON "folder_meetings" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_meetings_meeting_id_idx" ON "folder_meetings" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_tasks_folder_id_idx" ON "folder_tasks" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folder_tasks_task_id_idx" ON "folder_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folders_user_id_idx" ON "folders" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folders_organization_id_idx" ON "folders" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folders_user_sort_order_idx" ON "folders" USING btree ("user_id","sort_order");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_oauth_tokens_user_id_idx" ON "google_oauth_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_identities_user_id_idx" ON "linear_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_identities_linear_user_id_idx" ON "linear_identities" USING btree ("linear_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_teams_workspace_id_idx" ON "linear_teams" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_workspaces_org_id_idx" ON "linear_workspaces" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_workspaces_linear_org_id_idx" ON "linear_workspaces" USING btree ("linear_organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_task_id_idx" ON "task_linear_issues" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_sync_status_idx" ON "task_linear_issues" USING btree ("sync_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_linear_issues_workspace_id_idx" ON "task_linear_issues" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_org_id_idx" ON "linear_agent_installations" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_linear_org_id_idx" ON "linear_agent_installations" USING btree ("linear_organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_app_user_id_idx" ON "linear_agent_installations" USING btree ("linear_app_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_installation_id_idx" ON "linear_agent_sessions" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_linear_session_id_idx" ON "linear_agent_sessions" USING btree ("linear_session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_status_idx" ON "linear_agent_sessions" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_issue_id_idx" ON "linear_agent_sessions" USING btree ("linear_issue_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_participants_meeting_id_idx" ON "meeting_participants" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_organization_id_idx" ON "meetings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_external_id_idx" ON "meetings" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_status_idx" ON "meetings" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_notifications_task_id_idx" ON "task_notifications" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_notifications_status_idx" ON "task_notifications" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_channel_monitors_org_idx" ON "slack_channel_monitors" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_identities_slack_user_id_idx" ON "slack_identities" USING btree ("slack_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_buffer_process_idx" ON "slack_message_buffer" USING btree ("workspace_id","processed","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_buffer_batch_idx" ON "slack_message_buffer" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_threads_workspace_channel_idx" ON "slack_message_threads" USING btree ("workspace_id","channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_threads_message_ts_idx" ON "slack_message_threads" USING btree ("message_ts");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_user_status_idx" ON "slack_suggestions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_context_idx" ON "slack_suggestions" USING btree ("context_type","context_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_org_idx" ON "slack_suggestions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_expires_idx" ON "slack_suggestions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_workspaces_team_id_idx" ON "slack_workspaces" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_failures_event_name_idx" ON "suggestion_failures" USING btree ("event_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_failures_resolved_idx" ON "suggestion_failures" USING btree ("resolved_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_suggestion_id_idx" ON "suggestion_audit_log" USING btree ("suggestion_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_actor_idx" ON "suggestion_audit_log" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_action_idx" ON "suggestion_audit_log" USING btree ("action");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_suggestion_id_idx" ON "suggestion_feedback" USING btree ("suggestion_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_user_id_idx" ON "suggestion_feedback" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_org_id_idx" ON "suggestion_feedback" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_action_idx" ON "suggestion_feedback" USING btree ("action");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_status_idx" ON "task_suggestions" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_org_status_idx" ON "task_suggestions" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_user_pending_idx" ON "task_suggestions" USING btree ("created_for_user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_meeting_idx" ON "task_suggestions" USING btree ("source_meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_expires_idx" ON "task_suggestions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_type_idx" ON "task_suggestions" USING btree ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_user_mappings_user_id_idx" ON "provider_user_mappings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_user_mappings_provider_user_id_idx" ON "provider_user_mappings" USING btree ("provider_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_provider_connections_org_id_idx" ON "task_provider_connections" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_provider_connections_provider_type_idx" ON "task_provider_connections" USING btree ("provider_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_meeting_id_idx" ON "tasks" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_assignee_id_idx" ON "tasks" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_status_idx" ON "tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcription_segments_transcription_id_idx" ON "transcription_segments" USING btree ("transcription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcriptions_meeting_id_idx" ON "transcriptions" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_summaries_transcription_id_idx" ON "meeting_summaries" USING btree ("transcription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_user_id_idx" ON "user_notifications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_user_unread_idx" ON "user_notifications" USING btree ("user_id","read");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_org_id_idx" ON "user_notifications" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_type_idx" ON "user_notifications" USING btree ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_source_idx" ON "user_notifications" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_created_at_idx" ON "user_notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_preference_userId_idx" ON "agent_preference" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_preference_user_category_uidx" ON "agent_preference" USING btree ("user_id","category");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_access_tokens_token_prefix_uidx" ON "agent_access_tokens" USING btree ("token_prefix");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_org_idx" ON "agent_access_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_user_idx" ON "agent_access_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_expires_idx" ON "agent_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_revoked_idx" ON "agent_access_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_org_status_idx" ON "agent_write_proposals" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_user_idx" ON "agent_write_proposals" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_provider_idx" ON "agent_write_proposals" USING btree ("provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_created_idx" ON "agent_write_proposals" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_org_created_idx" ON "mcp_audit_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_user_created_idx" ON "mcp_audit_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_method_idx" ON "mcp_audit_logs" USING btree ("method");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_client_idx" ON "mcp_audit_logs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_request_id_idx" ON "mcp_audit_logs" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_hash_uidx" ON "mcp_oauth_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_org_idx" ON "mcp_oauth_access_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_user_idx" ON "mcp_oauth_access_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_expires_idx" ON "mcp_oauth_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_revoked_idx" ON "mcp_oauth_access_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_grant_idx" ON "mcp_oauth_access_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_hash_uidx" ON "mcp_oauth_auth_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_expires_idx" ON "mcp_oauth_auth_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_consumed_idx" ON "mcp_oauth_auth_codes" USING btree ("consumed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_grant_idx" ON "mcp_oauth_auth_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_hash_uidx" ON "mcp_oauth_device_codes" USING btree ("device_code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_user_code_uidx" ON "mcp_oauth_device_codes" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_client_idx" ON "mcp_oauth_device_codes" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_status_idx" ON "mcp_oauth_device_codes" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_expires_idx" ON "mcp_oauth_device_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_grant_idx" ON "mcp_oauth_device_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_client_idx" ON "mcp_oauth_grants" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_org_user_client_idx" ON "mcp_oauth_grants" USING btree ("organization_id","user_id","client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_revoked_idx" ON "mcp_oauth_grants" USING btree ("revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_hash_uidx" ON "mcp_oauth_refresh_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_client_idx" ON "mcp_oauth_refresh_tokens" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_org_idx" ON "mcp_oauth_refresh_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_user_idx" ON "mcp_oauth_refresh_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_expires_idx" ON "mcp_oauth_refresh_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_revoked_idx" ON "mcp_oauth_refresh_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_grant_idx" ON "mcp_oauth_refresh_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_items_org_status_idx" ON "feedback_items" USING btree ("organization_id","processing_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_items_source_type_idx" ON "feedback_items" USING btree ("source_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_items_submitted_at_idx" ON "feedback_items" USING btree ("submitted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_items_org_created_at_idx" ON "feedback_items" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_items_source_id_idx" ON "feedback_items" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_org_provider_idx" ON "feedback_integrations" USING btree ("organization_id","provider_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_sync_status_idx" ON "feedback_integrations" USING btree ("sync_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_user_idx" ON "feedback_integrations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_org_type_idx" ON "product_insights" USING btree ("organization_id","insight_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_impact_score_idx" ON "product_insights" USING btree ("impact_score");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_trend_idx" ON "product_insights" USING btree ("trend");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_org_created_at_idx" ON "product_insights" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_frequency_idx" ON "product_insights" USING btree ("frequency");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_org_status_idx" ON "build_recommendations" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_overall_score_idx" ON "build_recommendations" USING btree ("overall_score");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_priority_idx" ON "build_recommendations" USING btree ("priority");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_org_created_at_idx" ON "build_recommendations" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_status_idx" ON "build_recommendations" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_generation_batch_idx" ON "build_recommendations" USING btree ("generation_batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credit_account_org_uidx" ON "credit_account" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_account_idx" ON "credit_transaction" USING btree ("credit_account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_type_idx" ON "credit_transaction" USING btree ("type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_created_idx" ON "credit_transaction" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_referrer_idx" ON "referral" USING btree ("referrer_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_referred_idx" ON "referral" USING btree ("referred_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_billing_org_idx" ON "organization_billing" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_billing_stripe_customer_idx" ON "organization_billing" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_usage_counters_org_idx" ON "organization_usage_counters" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vercel_installations_configuration_id_uidx" ON "vercel_installations" USING btree ("configuration_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_installations_org_configuration_idx" ON "vercel_installations" USING btree ("organization_id","configuration_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_installations_org_idx" ON "vercel_installations" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_pending_links_status_expires_idx" ON "vercel_pending_links" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_pending_links_configuration_idx" ON "vercel_pending_links" USING btree ("configuration_id");