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
CREATE INDEX IF NOT EXISTS "meeting_prep_reports_meeting_idx" ON "meeting_prep_reports" USING btree ("meeting_id");