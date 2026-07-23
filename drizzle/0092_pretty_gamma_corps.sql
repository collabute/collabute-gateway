CREATE TABLE IF NOT EXISTS "teams_channel_monitors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"filter_keywords" text[],
	"monitor_threads" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_channel_monitors_org_channel_unique" UNIQUE("organization_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text,
	"channel_id" text NOT NULL,
	"channel_name" text NOT NULL,
	"channel_type" text DEFAULT 'standard' NOT NULL,
	"app_installed" boolean DEFAULT false NOT NULL,
	"tenant_record_id" text NOT NULL,
	CONSTRAINT "teams_channels_channel_tenant_unique" UNIQUE("channel_id","tenant_record_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"aad_user_id" text NOT NULL,
	"teams_display_name" text,
	"teams_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"tenant_record_id" text NOT NULL,
	CONSTRAINT "teams_identities_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "teams_identities_user_tenant_unique" UNIQUE("aad_user_id","tenant_record_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_message_buffer" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_record_id" text NOT NULL,
	"team_id" text,
	"channel_id" text NOT NULL,
	"reply_to_id" text,
	"message_id" text NOT NULL,
	"aad_user_id" text NOT NULL,
	"text" text NOT NULL,
	"metadata" jsonb,
	"processed" boolean DEFAULT false NOT NULL,
	"batch_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_message_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text,
	"channel_id" text NOT NULL,
	"message_id" text NOT NULL,
	"reply_to_id" text,
	"last_reply_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tenant_record_id" text NOT NULL,
	"task_id" text,
	"meeting_id" text,
	CONSTRAINT "teams_message_threads_channel_message_unique" UNIQUE("channel_id","message_id","tenant_record_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_proactive_followups" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"origin_suggestion_id" text NOT NULL,
	"origin_message_id" text NOT NULL,
	"origin_channel_id" text NOT NULL,
	"recipient_id" text NOT NULL,
	"recipient_type" text NOT NULL,
	"has_reply" boolean DEFAULT false NOT NULL,
	"last_checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"follow_up_generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_proactive_followups_origin_unique" UNIQUE("organization_id","origin_message_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_proactive_markers" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"proactive_type" text NOT NULL,
	"context_id" text NOT NULL,
	"recipient_id" text NOT NULL,
	"last_triggered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_proactive_markers_unique" UNIQUE("organization_id","proactive_type","context_id","recipient_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_suggestions" (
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
	"message_card" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"relevance_score" real DEFAULT 0.5 NOT NULL,
	"ai_reasoning" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acted_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "teams_tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"tenant_name" text,
	"service_url" text,
	"bot_id" text,
	"granted_rsc_scopes" text[],
	"admin_consent_granted_at" timestamp with time zone,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "teams_tenants_tenant_id_unique" UNIQUE("tenant_id"),
	CONSTRAINT "teams_tenants_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_channel_monitors_org_idx" ON "teams_channel_monitors" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_channels_team_idx" ON "teams_channels" USING btree ("tenant_record_id","team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_identities_aad_user_id_idx" ON "teams_identities" USING btree ("aad_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_message_buffer_process_idx" ON "teams_message_buffer" USING btree ("tenant_record_id","processed","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_message_buffer_batch_idx" ON "teams_message_buffer" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_message_threads_tenant_channel_idx" ON "teams_message_threads" USING btree ("tenant_record_id","channel_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_message_threads_message_id_idx" ON "teams_message_threads" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_proactive_followups_reply_idx" ON "teams_proactive_followups" USING btree ("organization_id","has_reply","last_checked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_proactive_markers_expires_idx" ON "teams_proactive_markers" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_suggestions_user_status_idx" ON "teams_suggestions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_suggestions_context_idx" ON "teams_suggestions" USING btree ("context_type","context_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_suggestions_org_idx" ON "teams_suggestions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_suggestions_expires_idx" ON "teams_suggestions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "teams_tenants_tenant_id_idx" ON "teams_tenants" USING btree ("tenant_id");