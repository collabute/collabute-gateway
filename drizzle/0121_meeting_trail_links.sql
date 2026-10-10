CREATE TABLE IF NOT EXISTS "meeting_share_events" (
	"id" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"shared_by_user_id" text,
	"channel" text NOT NULL,
	"target_label" text,
	"external_ref" text,
	"url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "source_meeting_id" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "source_suggestion_id" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "source_action_id" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "source_segment_id" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "source_start_time" real;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_number" integer;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_state" text;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_head_sha" text;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_additions" integer;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_deletions" integer;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_changed_files" integer;--> statement-breakpoint
ALTER TABLE "implementation_runs" ADD COLUMN IF NOT EXISTS "pr_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_detected_actions" ADD COLUMN IF NOT EXISTS "result" jsonb;--> statement-breakpoint
ALTER TABLE "meeting_detected_actions" ADD COLUMN IF NOT EXISTS "executed_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_share_events_meeting_id_meetings_id_fk'
  ) THEN
    ALTER TABLE "meeting_share_events"
      ADD CONSTRAINT "meeting_share_events_meeting_id_meetings_id_fk"
      FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_share_events_shared_by_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_share_events"
      ADD CONSTRAINT "meeting_share_events_shared_by_user_id_user_id_fk"
      FOREIGN KEY ("shared_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_share_events_org_meeting_idx" ON "meeting_share_events" USING btree ("organization_id","meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_source_meeting_idx" ON "external_tasks" USING btree ("organization_id","source_meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "implementation_runs_pr_url_idx" ON "implementation_runs" USING btree ("pr_url");