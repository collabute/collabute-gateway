-- Catch-up migration: creates all tables, columns, and enum types that were
-- applied via drizzle-kit push but never tracked in a migration file.
-- Every statement is idempotent: IF NOT EXISTS / EXCEPTION WHEN duplicate_object.

-- ─── New Enum Types ────────────────────────────────────────────────────────────

DO $$ BEGIN
  CREATE TYPE "TaskProviderType" AS ENUM ('LINEAR', 'JIRA', 'ASANA', 'MONDAY');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "NormalizedTaskStatus" AS ENUM ('BACKLOG', 'TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "NormalizedTaskPriority" AS ENUM ('NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "SuggestionType" AS ENUM ('CREATE_TASK', 'UPDATE_TASK', 'CHANGE_STATUS', 'CHANGE_PRIORITY', 'UPDATE_DUE_DATE', 'ASSIGN_TASK', 'ADD_COMMENT', 'LINK_TASKS');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "SuggestionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "UserNotificationType" AS ENUM ('SUGGESTION_CREATED', 'TASK_APPROVED', 'TASK_UPDATED', 'TASK_CREATED', 'MEETING_COMPLETED', 'TRANSCRIPT_READY', 'SYNC_COMPLETED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "NotificationSourceType" AS ENUM ('MEETING', 'SUGGESTION', 'EXTERNAL_TASK', 'SYSTEM');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "MeetingQualityScore" AS ENUM ('productive', 'moderate', 'needs-attention');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "TriageTier" AS ENUM ('critical', 'should-do', 'nice-to-have');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "ReferralStatus" AS ENUM ('PENDING', 'ONBOARDED', 'CONVERTED', 'EXPIRED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "CreditTransactionType" AS ENUM ('REFERRAL_SIGNUP', 'REFERRAL_CONVERSION', 'INVITEE_BONUS', 'MANUAL_ADJUSTMENT', 'CREDIT_USED', 'CREDIT_EXPIRED');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "LinearAgentSessionStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'ERROR', 'AWAITING_INPUT');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- ─── New Columns on Existing Tables ───────────────────────────────────────────

ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "job_title" text;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "referral_code" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "user" ADD CONSTRAINT "user_referral_code_unique" UNIQUE ("referral_code");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "onboarding_completed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

-- ─── slack_channel_monitors ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "slack_channel_monitors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"is_active" boolean NOT NULL DEFAULT true,
	"filter_keywords" text[],
	"monitor_threads" boolean NOT NULL DEFAULT true,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "slack_channel_monitors" ADD CONSTRAINT "slack_channel_monitors_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "slack_channel_monitors" ADD CONSTRAINT "slack_channel_monitors_org_channel_unique" UNIQUE ("organization_id", "channel_id");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_channel_monitors_org_idx" ON "slack_channel_monitors" USING btree ("organization_id");
--> statement-breakpoint

-- ─── slack_message_buffer ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "slack_message_buffer" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text,
	"message_ts" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"text" text NOT NULL,
	"metadata" jsonb,
	"processed" boolean NOT NULL DEFAULT false,
	"batch_id" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_buffer_process_idx" ON "slack_message_buffer" USING btree ("workspace_id", "processed", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_buffer_batch_idx" ON "slack_message_buffer" USING btree ("batch_id");
--> statement-breakpoint

-- ─── slack_message_threads ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "slack_message_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"message_ts" text NOT NULL,
	"thread_ts" text,
	"last_reply_ts" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"workspace_id" text NOT NULL,
	"task_id" text,
	"meeting_id" text
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "slack_message_threads" ADD CONSTRAINT "slack_message_threads_channel_message_unique" UNIQUE ("channel_id", "message_ts", "workspace_id");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_threads_workspace_channel_idx" ON "slack_message_threads" USING btree ("workspace_id", "channel_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_message_threads_message_ts_idx" ON "slack_message_threads" USING btree ("message_ts");
--> statement-breakpoint

-- ─── slack_suggestions ────────────────────────────────────────────────────────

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
	"status" text NOT NULL DEFAULT 'pending',
	"relevance_score" real NOT NULL DEFAULT 0.5,
	"ai_reasoning" text,
	"metadata" jsonb NOT NULL DEFAULT '{}',
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"acted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_user_status_idx" ON "slack_suggestions" USING btree ("user_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_context_idx" ON "slack_suggestions" USING btree ("context_type", "context_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_org_idx" ON "slack_suggestions" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slack_suggestions_expires_idx" ON "slack_suggestions" USING btree ("expires_at");
--> statement-breakpoint

-- ─── suggestion_failures ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "suggestion_failures" (
	"id" text PRIMARY KEY NOT NULL,
	"event_name" text NOT NULL,
	"event_data" jsonb NOT NULL,
	"error_message" text NOT NULL,
	"error_stack" text,
	"retry_count" real NOT NULL DEFAULT 0,
	"last_attempt_at" timestamp with time zone NOT NULL DEFAULT now(),
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_failures_event_name_idx" ON "suggestion_failures" USING btree ("event_name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_failures_resolved_idx" ON "suggestion_failures" USING btree ("resolved_at");
--> statement-breakpoint

-- ─── task_provider_connections ────────────────────────────────────────────────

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
	"sync_enabled" boolean NOT NULL DEFAULT true,
	"last_full_sync_at" timestamp with time zone,
	"sync_in_progress" boolean NOT NULL DEFAULT false,
	"sync_started_at" timestamp with time zone,
	"installer_user_id" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"organization_id" text NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "task_provider_connections" ADD CONSTRAINT "task_provider_connections_org_provider" UNIQUE ("organization_id", "provider_type");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_provider_connections_org_id_idx" ON "task_provider_connections" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_provider_connections_provider_type_idx" ON "task_provider_connections" USING btree ("provider_type");
--> statement-breakpoint

-- ─── provider_user_mappings ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "provider_user_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_user_id" text NOT NULL,
	"provider_email" text,
	"provider_display_name" text,
	"match_confidence" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"user_id" text NOT NULL,
	"connection_id" text NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "provider_user_mappings" ADD CONSTRAINT "provider_user_mappings_user_connection" UNIQUE ("user_id", "connection_id");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_user_mappings_user_id_idx" ON "provider_user_mappings" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_user_mappings_provider_user_id_idx" ON "provider_user_mappings" USING btree ("provider_user_id");
--> statement-breakpoint

-- ─── external_tasks ───────────────────────────────────────────────────────────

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
	"priority" "NormalizedTaskPriority" NOT NULL DEFAULT 'NONE',
	"assignee_user_id" text,
	"assignee_external_id" text,
	"assignee_name" text,
	"assignee_avatar_url" text,
	"reporter_external_id" text,
	"due_date" timestamp with time zone,
	"provider_metadata" jsonb,
	"sync_direction" text NOT NULL DEFAULT 'inbound',
	"last_synced_at" timestamp with time zone NOT NULL,
	"sync_version" integer NOT NULL DEFAULT 1,
	"internal_task_id" text,
	"external_created_at" timestamp with time zone,
	"external_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"organization_id" text NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "external_tasks" ADD CONSTRAINT "external_tasks_connection_external_id" UNIQUE ("connection_id", "external_id");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_id_idx" ON "external_tasks" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_connection_id_idx" ON "external_tasks" USING btree ("connection_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_status_idx" ON "external_tasks" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_assignee_idx" ON "external_tasks" USING btree ("assignee_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_internal_task_idx" ON "external_tasks" USING btree ("internal_task_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_external_key_idx" ON "external_tasks" USING btree ("external_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_status_updated_idx" ON "external_tasks" USING btree ("organization_id", "status", "external_updated_at");
--> statement-breakpoint

-- ─── external_task_comments ───────────────────────────────────────────────────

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
	"last_synced_at" timestamp with time zone NOT NULL DEFAULT now(),
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"user_id" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_task_idx" ON "external_task_comments" USING btree ("external_task_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_external_id_idx" ON "external_task_comments" USING btree ("external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_task_comments_user_idx" ON "external_task_comments" USING btree ("user_id");
--> statement-breakpoint

-- ─── task_suggestions ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "task_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"type" "SuggestionType" NOT NULL,
	"status" "SuggestionStatus" NOT NULL DEFAULT 'PENDING',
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
	"confidence" real NOT NULL DEFAULT 0.5,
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
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"organization_id" text NOT NULL,
	"created_for_user_id" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_status_idx" ON "task_suggestions" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_org_status_idx" ON "task_suggestions" USING btree ("organization_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_user_pending_idx" ON "task_suggestions" USING btree ("created_for_user_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_meeting_idx" ON "task_suggestions" USING btree ("source_meeting_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_expires_idx" ON "task_suggestions" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_suggestions_type_idx" ON "task_suggestions" USING btree ("type");
--> statement-breakpoint

-- ─── suggestion_audit_log ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "suggestion_audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"suggestion_id" text NOT NULL,
	"action" text NOT NULL,
	"actor_user_id" text,
	"actor_type" text NOT NULL,
	"previous_status" "SuggestionStatus",
	"new_status" "SuggestionStatus",
	"metadata" jsonb,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_suggestion_id_idx" ON "suggestion_audit_log" USING btree ("suggestion_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_actor_idx" ON "suggestion_audit_log" USING btree ("actor_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_audit_log_action_idx" ON "suggestion_audit_log" USING btree ("action");
--> statement-breakpoint

-- ─── suggestion_feedback ──────────────────────────────────────────────────────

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
	"title_modified" boolean NOT NULL DEFAULT false,
	"description_modified" boolean NOT NULL DEFAULT false,
	"priority_modified" boolean NOT NULL DEFAULT false,
	"due_date_modified" boolean NOT NULL DEFAULT false,
	"assignee_modified" boolean NOT NULL DEFAULT false,
	"action" text NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_suggestion_id_idx" ON "suggestion_feedback" USING btree ("suggestion_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_user_id_idx" ON "suggestion_feedback" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_org_id_idx" ON "suggestion_feedback" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggestion_feedback_action_idx" ON "suggestion_feedback" USING btree ("action");
--> statement-breakpoint

-- ─── user_notifications ───────────────────────────────────────────────────────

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
	"read" boolean NOT NULL DEFAULT false,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_user_id_idx" ON "user_notifications" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_user_unread_idx" ON "user_notifications" USING btree ("user_id", "read");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_org_id_idx" ON "user_notifications" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_type_idx" ON "user_notifications" USING btree ("type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_source_idx" ON "user_notifications" USING btree ("source_type", "source_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_created_at_idx" ON "user_notifications" USING btree ("created_at");
--> statement-breakpoint

-- ─── linear_agent_installations ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "linear_agent_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"linear_app_user_id" text NOT NULL,
	"linear_organization_id" text NOT NULL,
	"linear_organization_name" text,
	"access_token" text NOT NULL,
	"webhook_secret" text,
	"team_ids" jsonb DEFAULT '[]',
	"is_active" boolean NOT NULL DEFAULT true,
	"installer_user_id" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_org_id_idx" ON "linear_agent_installations" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_linear_org_id_idx" ON "linear_agent_installations" USING btree ("linear_organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_installations_app_user_id_idx" ON "linear_agent_installations" USING btree ("linear_app_user_id");
--> statement-breakpoint

-- ─── linear_agent_sessions ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "linear_agent_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"linear_session_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"linear_issue_id" text,
	"linear_issue_identifier" text,
	"linear_issue_title" text,
	"status" "LinearAgentSessionStatus" NOT NULL DEFAULT 'ACTIVE',
	"conversation_id" text,
	"error_message" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now(),
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "linear_agent_sessions" ADD CONSTRAINT "linear_agent_sessions_linear_session_id_unique" UNIQUE ("linear_session_id");
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_installation_id_idx" ON "linear_agent_sessions" USING btree ("installation_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_linear_session_id_idx" ON "linear_agent_sessions" USING btree ("linear_session_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_status_idx" ON "linear_agent_sessions" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "linear_agent_sessions_issue_id_idx" ON "linear_agent_sessions" USING btree ("linear_issue_id");
--> statement-breakpoint

-- ─── feedback_integrations ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "feedback_integrations" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_type" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"config" jsonb,
	"last_synced_at" timestamp with time zone,
	"last_sync_item_count" text,
	"sync_status" text NOT NULL DEFAULT 'active',
	"sync_error" text,
	"webhook_id" text,
	"webhook_secret" text,
	"subscription_id" text,
	"display_name" text,
	"description" text,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_org_provider_idx" ON "feedback_integrations" USING btree ("organization_id", "provider_type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_sync_status_idx" ON "feedback_integrations" USING btree ("sync_status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_integrations_user_idx" ON "feedback_integrations" USING btree ("user_id");
--> statement-breakpoint

-- ─── product_insights ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "product_insights" (
	"id" text PRIMARY KEY NOT NULL,
	"insight_type" text NOT NULL,
	"category" text,
	"title" text NOT NULL,
	"description" text,
	"summary" text,
	"frequency" integer NOT NULL DEFAULT 1,
	"unique_users" integer NOT NULL DEFAULT 1,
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
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_org_type_idx" ON "product_insights" USING btree ("organization_id", "insight_type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_impact_score_idx" ON "product_insights" USING btree ("impact_score");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_trend_idx" ON "product_insights" USING btree ("trend");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_org_created_at_idx" ON "product_insights" USING btree ("organization_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_insights_frequency_idx" ON "product_insights" USING btree ("frequency");
--> statement-breakpoint

-- ─── build_recommendations ────────────────────────────────────────────────────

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
	"status" text NOT NULL DEFAULT 'suggested',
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
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_org_status_idx" ON "build_recommendations" USING btree ("organization_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_overall_score_idx" ON "build_recommendations" USING btree ("overall_score");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_priority_idx" ON "build_recommendations" USING btree ("priority");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_org_created_at_idx" ON "build_recommendations" USING btree ("organization_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_status_idx" ON "build_recommendations" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "build_recommendations_generation_batch_idx" ON "build_recommendations" USING btree ("generation_batch_id");
--> statement-breakpoint

-- ─── referral ─────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "referral" (
	"id" text PRIMARY KEY NOT NULL,
	"referrer_user_id" text NOT NULL,
	"referred_user_id" text NOT NULL,
	"referred_organization_id" text,
	"status" "ReferralStatus" NOT NULL DEFAULT 'PENDING',
	"onboarded_at" timestamp,
	"converted_at" timestamp,
	"seat_count" integer,
	"created_at" timestamp NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "referral" ADD CONSTRAINT "referral_referrer_user_id_user_id_fk" FOREIGN KEY ("referrer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "referral" ADD CONSTRAINT "referral_referred_user_id_user_id_fk" FOREIGN KEY ("referred_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "referral" ADD CONSTRAINT "referral_referred_organization_id_organization_id_fk" FOREIGN KEY ("referred_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_referrer_idx" ON "referral" USING btree ("referrer_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_referred_idx" ON "referral" USING btree ("referred_user_id");
--> statement-breakpoint

-- ─── credit_account ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "credit_account" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"balance_cents" integer NOT NULL DEFAULT 0,
	"lifetime_earned_cents" integer NOT NULL DEFAULT 0,
	"updated_at" timestamp NOT NULL DEFAULT now(),
	"created_at" timestamp NOT NULL DEFAULT now(),
	CONSTRAINT "credit_account_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credit_account" ADD CONSTRAINT "credit_account_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credit_account_org_uidx" ON "credit_account" USING btree ("organization_id");
--> statement-breakpoint

-- ─── credit_transaction ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "credit_transaction" (
	"id" text PRIMARY KEY NOT NULL,
	"credit_account_id" text NOT NULL,
	"type" "CreditTransactionType" NOT NULL,
	"amount_cents" integer NOT NULL,
	"balance_after_cents" integer NOT NULL,
	"referral_id" text,
	"description" text NOT NULL,
	"created_at" timestamp NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credit_transaction" ADD CONSTRAINT "credit_transaction_credit_account_id_credit_account_id_fk" FOREIGN KEY ("credit_account_id") REFERENCES "public"."credit_account"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "credit_transaction" ADD CONSTRAINT "credit_transaction_referral_id_referral_id_fk" FOREIGN KEY ("referral_id") REFERENCES "public"."referral"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_account_idx" ON "credit_transaction" USING btree ("credit_account_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_type_idx" ON "credit_transaction" USING btree ("type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_tx_created_idx" ON "credit_transaction" USING btree ("created_at");
--> statement-breakpoint

-- ─── agent_preference ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "agent_preference" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"autonomy_level" integer NOT NULL DEFAULT 0,
	"enabled" boolean NOT NULL DEFAULT true,
	"created_at" timestamp NOT NULL DEFAULT now(),
	"updated_at" timestamp NOT NULL DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "agent_preference" ADD CONSTRAINT "agent_preference_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_preference_userId_idx" ON "agent_preference" USING btree ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_preference_user_category_uidx" ON "agent_preference" USING btree ("user_id", "category");
