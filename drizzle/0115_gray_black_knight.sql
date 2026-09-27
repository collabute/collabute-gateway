CREATE TABLE IF NOT EXISTS "meeting_prep_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"calendar_event_id" text NOT NULL,
	"meeting_id" text,
	"mode" text NOT NULL,
	"imessage" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"subjects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "agent_url" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_prep_reports_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_prep_reports"
      ADD CONSTRAINT "meeting_prep_reports_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_prep_reports_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_prep_reports"
      ADD CONSTRAINT "meeting_prep_reports_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_prep_reports_calendar_event_id_calendar_events_id_fk'
  ) THEN
    ALTER TABLE "meeting_prep_reports"
      ADD CONSTRAINT "meeting_prep_reports_calendar_event_id_calendar_events_id_fk"
      FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_prep_reports_calendar_event_uidx" ON "meeting_prep_reports" USING btree ("calendar_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_prep_reports_org_user_idx" ON "meeting_prep_reports" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_prep_reports_meeting_idx" ON "meeting_prep_reports" USING btree ("meeting_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_write_proposals_pending_implementation_task_uidx" ON "agent_write_proposals" USING btree ("organization_id",("payload"->>'taskId')) WHERE "agent_write_proposals"."status" = 'pending' and "agent_write_proposals"."provider" = 'coding_agent' and "agent_write_proposals"."action_type" = 'launch_implementation';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_default_uidx" ON "repo_bindings" USING btree ("organization_id") WHERE "repo_bindings"."linear_team_id" is null and "repo_bindings"."jira_project_id" is null and "repo_bindings"."folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_linear_team_uidx" ON "repo_bindings" USING btree ("organization_id","linear_team_id") WHERE "repo_bindings"."linear_team_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_jira_project_uidx" ON "repo_bindings" USING btree ("organization_id","jira_project_id") WHERE "repo_bindings"."jira_project_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_folder_uidx" ON "repo_bindings" USING btree ("organization_id","folder_id") WHERE "repo_bindings"."folder_id" is not null;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'repo_bindings_single_scope_check'
  ) THEN
    ALTER TABLE "repo_bindings"
      ADD CONSTRAINT "repo_bindings_single_scope_check"
      CHECK (num_nonnulls("linear_team_id", "jira_project_id", "folder_id") <= 1);
  END IF;
END $$;