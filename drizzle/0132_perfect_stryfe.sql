CREATE TABLE IF NOT EXISTS "agent_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"source_conversation_id" text,
	"conversation_id" text NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"executor" text DEFAULT 'connector' NOT NULL,
	"detail" text,
	"progress" real,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approval" jsonb,
	"result" jsonb,
	"spoken_summary" text,
	"error" text,
	"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sandbox_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_jobs_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_jobs"
      ADD CONSTRAINT "agent_jobs_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_jobs_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_jobs"
      ADD CONSTRAINT "agent_jobs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_jobs_user_recent_idx" ON "agent_jobs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_jobs_user_status_idx" ON "agent_jobs" USING btree ("user_id","status");