-- migration-doctor: allow-destructive
-- Idempotent squash migration: safe after 0044-0047 on existing DBs (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
-- Fresh DBs: creates morning_briefings, proactive_decks (incl. project_task_cards), user.timezone, external_tasks project columns.
CREATE TABLE IF NOT EXISTS "morning_briefings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"profile" text DEFAULT 'pm' NOT NULL,
	"local_date" text NOT NULL,
	"timezone" text NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active_blocker_count" integer DEFAULT 0 NOT NULL,
	"pending_decision" jsonb,
	"generated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "morning_briefings_org_user_date_profile_uidx" UNIQUE("organization_id","user_id","local_date","profile")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "proactive_decks" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"profile" text NOT NULL,
	"local_date" text NOT NULL,
	"timezone" text NOT NULL,
	"slot" text NOT NULL,
	"source_hash" text NOT NULL,
	"featured_card" jsonb,
	"cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"project_task_cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proactive_decks_org_user_profile_date_slot_uidx" UNIQUE("organization_id","user_id","profile","local_date","slot")
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "timezone" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "project_id" text;--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "project_name" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'morning_briefings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "morning_briefings"
      ADD CONSTRAINT "morning_briefings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'morning_briefings_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "morning_briefings"
      ADD CONSTRAINT "morning_briefings_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'proactive_decks_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "proactive_decks"
      ADD CONSTRAINT "proactive_decks_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'proactive_decks_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "proactive_decks"
      ADD CONSTRAINT "proactive_decks_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_user_date_idx" ON "morning_briefings" USING btree ("user_id","local_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_profile_date_idx" ON "morning_briefings" USING btree ("profile","local_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_expires_at_idx" ON "morning_briefings" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_user_date_idx" ON "proactive_decks" USING btree ("user_id","local_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_profile_slot_date_idx" ON "proactive_decks" USING btree ("profile","slot","local_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_expires_at_idx" ON "proactive_decks" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_project_idx" ON "external_tasks" USING btree ("organization_id","project_id");