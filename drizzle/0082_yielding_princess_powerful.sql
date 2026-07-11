DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureTranscriptReindexEventStatus" AS ENUM('PENDING', 'LEASED', 'COMPLETED', 'DEAD_LETTER'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_transcript_reindex_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"status" "MeetingCaptureTranscriptReindexEventStatus" DEFAULT 'PENDING' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 10 NOT NULL,
	"lease_generation" integer DEFAULT 0 NOT NULL,
	"lease_token_sha256" text,
	"lease_expires_at" timestamp with time zone,
	"next_run_at" timestamp with time zone DEFAULT now(),
	"completed_at" timestamp with time zone,
	"dead_lettered_at" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_reindex_events_lease_check" CHECK ("meeting_capture_transcript_reindex_events"."attempt_count" >= 0 and "meeting_capture_transcript_reindex_events"."max_attempts" between 1 and 100 and "meeting_capture_transcript_reindex_events"."attempt_count" <= "meeting_capture_transcript_reindex_events"."max_attempts" and "meeting_capture_transcript_reindex_events"."lease_generation" >= 0 and ("meeting_capture_transcript_reindex_events"."status" <> 'LEASED' or ("meeting_capture_transcript_reindex_events"."lease_token_sha256" ~ '^[0-9a-f]{64}$' and "meeting_capture_transcript_reindex_events"."lease_expires_at" is not null)))
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_transcript_reindex_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_reindex_events"
      ADD CONSTRAINT "meeting_capture_transcript_reindex_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_reindex_events_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_reindex_events"
      ADD CONSTRAINT "capture_reindex_events_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_reindex_events_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_reindex_events"
      ADD CONSTRAINT "capture_reindex_events_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_reindex_events_revision_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_reindex_events"
      ADD CONSTRAINT "capture_reindex_events_revision_tenant_fk"
      FOREIGN KEY ("revision_id","organization_id","session_id") REFERENCES "public"."meeting_capture_transcript_revisions"("id","organization_id","session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_reindex_events_revision_uidx" ON "meeting_capture_transcript_reindex_events" USING btree ("organization_id","revision_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_reindex_events_ready_idx" ON "meeting_capture_transcript_reindex_events" USING btree ("status","next_run_at") WHERE "meeting_capture_transcript_reindex_events"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_reindex_events_lease_idx" ON "meeting_capture_transcript_reindex_events" USING btree ("lease_expires_at") WHERE "meeting_capture_transcript_reindex_events"."status" = 'LEASED';
