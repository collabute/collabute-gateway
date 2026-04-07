CREATE TABLE IF NOT EXISTS "task_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_list_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "jira_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"jira_project_id" text NOT NULL,
	"jira_project_name" text NOT NULL,
	"jira_project_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"site_id" text NOT NULL,
	CONSTRAINT "jira_projects_project_site_unique" UNIQUE("jira_project_id","site_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "jira_sites" (
	"id" text PRIMARY KEY NOT NULL,
	"jira_cloud_id" text NOT NULL,
	"jira_site_url" text,
	"jira_site_name" text,
	"default_project_id" text,
	"default_project_name" text,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "jira_sites_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "granted_bot_scopes" text[];--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "can_read_public_channels" boolean;--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "can_read_private_channels" boolean;--> statement-breakpoint
ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "capabilities_synced_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_conversations_task_id_idx" ON "task_conversations" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_conversations_user_id_idx" ON "task_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_conversations_task_user_idx" ON "task_conversations" USING btree ("task_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_list_conversations_user_id_idx" ON "task_list_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_list_conversations_created_at_idx" ON "task_list_conversations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jira_projects_site_id_idx" ON "jira_projects" USING btree ("site_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jira_sites_org_id_idx" ON "jira_sites" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jira_sites_cloud_id_idx" ON "jira_sites" USING btree ("jira_cloud_id");