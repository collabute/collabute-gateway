-- Repair calendar_events tables created before google_event_id was introduced.
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "google_event_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "google_calendar_id" text DEFAULT 'primary';--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "reminder_10min_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "reminder_1min_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "is_dismissed" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "attendee_profiles" jsonb;--> statement-breakpoint
UPDATE "calendar_events"
SET "google_event_id" = "id"
WHERE "google_event_id" IS NULL;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'calendar_events'
      AND column_name = 'event_id'
  ) THEN
    EXECUTE '
      UPDATE "calendar_events"
      SET "google_event_id" = "event_id"
      WHERE "google_event_id" IS NULL OR "google_event_id" = "id"
    ';
  END IF;
END $$;--> statement-breakpoint
UPDATE "calendar_events"
SET "google_calendar_id" = 'primary'
WHERE "google_calendar_id" IS NULL;--> statement-breakpoint
UPDATE "calendar_events"
SET "is_dismissed" = false
WHERE "is_dismissed" IS NULL;
