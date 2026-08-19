CREATE TABLE IF NOT EXISTS "github_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"encrypted_token" text,
	"account_login" text NOT NULL,
	"allowed_repo_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"installer_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "coding_agent_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"provider" text NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"display_name" text,
	"validated_at" timestamp with time zone,
	"last_error" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "repo_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"linear_team_id" text,
	"jira_project_id" text,
	"folder_id" text,
	"repo_full_name" text NOT NULL,
	"base_branch" text DEFAULT 'main' NOT NULL,
	"preferred_provider" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "implementation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"task_id" text NOT NULL,
	"proposal_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_run_id" text,
	"repo_full_name" text NOT NULL,
	"prompt_snapshot" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"branch" text,
	"pr_url" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'github_installations_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "github_installations"
      ADD CONSTRAINT "github_installations_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'github_installations_installer_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "github_installations"
      ADD CONSTRAINT "github_installations_installer_user_id_user_id_fk"
      FOREIGN KEY ("installer_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'coding_agent_connections_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "coding_agent_connections"
      ADD CONSTRAINT "coding_agent_connections_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'repo_bindings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "repo_bindings"
      ADD CONSTRAINT "repo_bindings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'repo_bindings_folder_id_folders_id_fk'
  ) THEN
    ALTER TABLE "repo_bindings"
      ADD CONSTRAINT "repo_bindings_folder_id_folders_id_fk"
      FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'implementation_runs_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "implementation_runs"
      ADD CONSTRAINT "implementation_runs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'implementation_runs_proposal_id_agent_write_proposals_id_fk'
  ) THEN
    ALTER TABLE "implementation_runs"
      ADD CONSTRAINT "implementation_runs_proposal_id_agent_write_proposals_id_fk"
      FOREIGN KEY ("proposal_id") REFERENCES "public"."agent_write_proposals"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "github_installations_installation_id_uidx" ON "github_installations" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_installations_org_idx" ON "github_installations" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_installations_account_login_idx" ON "github_installations" USING btree ("account_login");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "coding_agent_connections_org_provider_idx" ON "coding_agent_connections" USING btree ("organization_id","provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "coding_agent_connections_org_default_idx" ON "coding_agent_connections" USING btree ("organization_id","is_default");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repo_bindings_org_idx" ON "repo_bindings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repo_bindings_repo_idx" ON "repo_bindings" USING btree ("repo_full_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repo_bindings_linear_team_idx" ON "repo_bindings" USING btree ("linear_team_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repo_bindings_jira_project_idx" ON "repo_bindings" USING btree ("jira_project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repo_bindings_folder_idx" ON "repo_bindings" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_org_status_idx" ON "implementation_runs" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_task_idx" ON "implementation_runs" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_proposal_idx" ON "implementation_runs" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_external_run_idx" ON "implementation_runs" USING btree ("external_run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_provider_idx" ON "implementation_runs" USING btree ("provider");