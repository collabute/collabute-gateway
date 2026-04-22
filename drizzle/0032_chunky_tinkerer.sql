DO $$ BEGIN
  CREATE TYPE "public"."MeetingMode" AS ENUM('STANDARD', 'MEETING_ROOM');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "mode" "MeetingMode" DEFAULT 'STANDARD' NOT NULL;