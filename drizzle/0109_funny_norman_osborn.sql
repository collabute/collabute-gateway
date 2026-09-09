DO $$ BEGIN CREATE TYPE "public"."MeetingProcessingOutboxStatus" AS ENUM('PENDING', 'LEASED', 'COMPLETED', 'DEAD_LETTER'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingProcessingReason" AS ENUM('MEETING_ENDED', 'TRANSCRIPT_REINDEX', 'RECOVERY'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_processing_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	"processing_generation" integer NOT NULL,
	"reason" "MeetingProcessingReason" NOT NULL,
	"capture_session_id" text,
	"transcript_revision_id" text,
	"status" "MeetingProcessingOutboxStatus" DEFAULT 'PENDING' NOT NULL,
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
	CONSTRAINT "meeting_processing_outbox_generation_check" CHECK ("meeting_processing_outbox"."processing_generation" > 0),
	CONSTRAINT "meeting_processing_outbox_reason_lineage_check" CHECK (("meeting_processing_outbox"."reason" = 'TRANSCRIPT_REINDEX' and "meeting_processing_outbox"."capture_session_id" is not null and "meeting_processing_outbox"."transcript_revision_id" is not null) or ("meeting_processing_outbox"."reason" in ('MEETING_ENDED', 'RECOVERY') and "meeting_processing_outbox"."capture_session_id" is null and "meeting_processing_outbox"."transcript_revision_id" is null)),
	CONSTRAINT "meeting_processing_outbox_state_check" CHECK (("meeting_processing_outbox"."status" = 'PENDING' and "meeting_processing_outbox"."attempt_count" < "meeting_processing_outbox"."max_attempts" and "meeting_processing_outbox"."lease_token_sha256" is null and "meeting_processing_outbox"."lease_expires_at" is null and "meeting_processing_outbox"."next_run_at" is not null and "meeting_processing_outbox"."completed_at" is null and "meeting_processing_outbox"."dead_lettered_at" is null and ("meeting_processing_outbox"."last_error_code" is null or "meeting_processing_outbox"."last_error_code" = 'PROCESSING_FAILED')) or ("meeting_processing_outbox"."status" = 'LEASED' and "meeting_processing_outbox"."lease_generation" > 0 and "meeting_processing_outbox"."attempt_count" between 1 and "meeting_processing_outbox"."max_attempts" and "meeting_processing_outbox"."lease_token_sha256" is not null and "meeting_processing_outbox"."lease_token_sha256" ~ '^[0-9a-f]{64}$' and "meeting_processing_outbox"."lease_expires_at" is not null and "meeting_processing_outbox"."lease_expires_at" > "meeting_processing_outbox"."updated_at" and "meeting_processing_outbox"."next_run_at" is null and "meeting_processing_outbox"."completed_at" is null and "meeting_processing_outbox"."dead_lettered_at" is null and "meeting_processing_outbox"."last_error_code" is null) or ("meeting_processing_outbox"."status" = 'COMPLETED' and "meeting_processing_outbox"."lease_token_sha256" is null and "meeting_processing_outbox"."lease_expires_at" is null and "meeting_processing_outbox"."next_run_at" is null and "meeting_processing_outbox"."completed_at" is not null and "meeting_processing_outbox"."dead_lettered_at" is null and "meeting_processing_outbox"."last_error_code" is null) or ("meeting_processing_outbox"."status" = 'DEAD_LETTER' and "meeting_processing_outbox"."lease_token_sha256" is null and "meeting_processing_outbox"."lease_expires_at" is null and "meeting_processing_outbox"."next_run_at" is null and "meeting_processing_outbox"."completed_at" is null and "meeting_processing_outbox"."dead_lettered_at" is not null and "meeting_processing_outbox"."last_error_code" is not null and "meeting_processing_outbox"."last_error_code" in ('PROCESSING_FAILED', 'LEASE_EXHAUSTED')))
);
--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "active_processing_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_processing_outbox_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_processing_outbox"
      ADD CONSTRAINT "meeting_processing_outbox_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_processing_outbox_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_processing_outbox"
      ADD CONSTRAINT "meeting_processing_outbox_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_processing_outbox_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_processing_outbox"
      ADD CONSTRAINT "meeting_processing_outbox_session_tenant_fk"
      FOREIGN KEY ("capture_session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_processing_outbox_revision_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_processing_outbox"
      ADD CONSTRAINT "meeting_processing_outbox_revision_tenant_fk"
      FOREIGN KEY ("transcript_revision_id","organization_id","capture_session_id") REFERENCES "public"."meeting_capture_transcript_revisions"("id","organization_id","session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_processing_outbox_generation_uidx" ON "meeting_processing_outbox" USING btree ("organization_id","meeting_id","processing_generation");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_processing_outbox_revision_uidx" ON "meeting_processing_outbox" USING btree ("organization_id","transcript_revision_id") WHERE "meeting_processing_outbox"."transcript_revision_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_processing_outbox_ready_idx" ON "meeting_processing_outbox" USING btree ("status","next_run_at") WHERE "meeting_processing_outbox"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_processing_outbox_lease_idx" ON "meeting_processing_outbox" USING btree ("lease_expires_at") WHERE "meeting_processing_outbox"."status" = 'LEASED';--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_active_processing_generation_check" CHECK ("meetings"."active_processing_generation" >= 0);