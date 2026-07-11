DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureTranscriptIngestionJobStatus" AS ENUM('PENDING', 'LEASED', 'COMPLETED', 'DEAD_LETTER'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_transcript_ingestion_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"status" "MeetingCaptureTranscriptIngestionJobStatus" DEFAULT 'PENDING' NOT NULL,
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
	CONSTRAINT "capture_transcript_ingestion_jobs_attempts_check" CHECK ("meeting_capture_transcript_ingestion_jobs"."attempt_count" >= 0 and "meeting_capture_transcript_ingestion_jobs"."max_attempts" between 1 and 100 and "meeting_capture_transcript_ingestion_jobs"."attempt_count" <= "meeting_capture_transcript_ingestion_jobs"."max_attempts"),
	CONSTRAINT "capture_transcript_ingestion_jobs_lease_generation_check" CHECK ("meeting_capture_transcript_ingestion_jobs"."lease_generation" >= 0),
	CONSTRAINT "capture_transcript_ingestion_jobs_state_check" CHECK (("meeting_capture_transcript_ingestion_jobs"."status" = 'PENDING' and "meeting_capture_transcript_ingestion_jobs"."attempt_count" < "meeting_capture_transcript_ingestion_jobs"."max_attempts" and "meeting_capture_transcript_ingestion_jobs"."lease_token_sha256" is null and "meeting_capture_transcript_ingestion_jobs"."lease_expires_at" is null and "meeting_capture_transcript_ingestion_jobs"."next_run_at" is not null and "meeting_capture_transcript_ingestion_jobs"."completed_at" is null and "meeting_capture_transcript_ingestion_jobs"."dead_lettered_at" is null) or ("meeting_capture_transcript_ingestion_jobs"."status" = 'LEASED' and "meeting_capture_transcript_ingestion_jobs"."lease_generation" > 0 and "meeting_capture_transcript_ingestion_jobs"."lease_token_sha256" ~ '^[0-9a-f]{64}$' and "meeting_capture_transcript_ingestion_jobs"."lease_expires_at" is not null and "meeting_capture_transcript_ingestion_jobs"."lease_expires_at" > "meeting_capture_transcript_ingestion_jobs"."updated_at" and "meeting_capture_transcript_ingestion_jobs"."next_run_at" is null and "meeting_capture_transcript_ingestion_jobs"."completed_at" is null and "meeting_capture_transcript_ingestion_jobs"."dead_lettered_at" is null and "meeting_capture_transcript_ingestion_jobs"."last_error_code" is null) or ("meeting_capture_transcript_ingestion_jobs"."status" = 'COMPLETED' and "meeting_capture_transcript_ingestion_jobs"."lease_token_sha256" is null and "meeting_capture_transcript_ingestion_jobs"."lease_expires_at" is null and "meeting_capture_transcript_ingestion_jobs"."next_run_at" is null and "meeting_capture_transcript_ingestion_jobs"."completed_at" is not null and "meeting_capture_transcript_ingestion_jobs"."dead_lettered_at" is null and "meeting_capture_transcript_ingestion_jobs"."last_error_code" is null) or ("meeting_capture_transcript_ingestion_jobs"."status" = 'DEAD_LETTER' and "meeting_capture_transcript_ingestion_jobs"."lease_token_sha256" is null and "meeting_capture_transcript_ingestion_jobs"."lease_expires_at" is null and "meeting_capture_transcript_ingestion_jobs"."next_run_at" is null and "meeting_capture_transcript_ingestion_jobs"."completed_at" is null and "meeting_capture_transcript_ingestion_jobs"."dead_lettered_at" is not null and "meeting_capture_transcript_ingestion_jobs"."last_error_code" is not null)),
	CONSTRAINT "capture_transcript_ingestion_jobs_error_code_check" CHECK ("meeting_capture_transcript_ingestion_jobs"."last_error_code" is null or "meeting_capture_transcript_ingestion_jobs"."last_error_code" in ('PROVIDER_RATE_LIMIT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_AUTH', 'ARTIFACT_NOT_READY', 'PAYLOAD_INVALID', 'LEASE_EXHAUSTED', 'INTERNAL_RETRYABLE', 'INTERNAL_FATAL'))
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE c.conname = 'meeting_capture_transcript_ingestion_jobs_organization_id_organization_id_fk' AND t.relname='meeting_capture_transcript_ingestion_jobs' AND n.nspname='public'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_ingestion_jobs"
      ADD CONSTRAINT "meeting_capture_transcript_ingestion_jobs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE c.conname = 'capture_transcript_ingestion_jobs_session_tenant_fk' AND t.relname='meeting_capture_transcript_ingestion_jobs' AND n.nspname='public'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_ingestion_jobs"
      ADD CONSTRAINT "capture_transcript_ingestion_jobs_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE c.conname = 'capture_transcript_ingestion_jobs_attempt_session_tenant_fk' AND t.relname='meeting_capture_transcript_ingestion_jobs' AND n.nspname='public'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_ingestion_jobs"
      ADD CONSTRAINT "capture_transcript_ingestion_jobs_attempt_session_tenant_fk"
      FOREIGN KEY ("attempt_id","organization_id","session_id") REFERENCES "public"."meeting_capture_attempts"("id","organization_id","session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE c.conname = 'capture_transcript_ingestion_jobs_artifact_tenant_fk' AND t.relname='meeting_capture_transcript_ingestion_jobs' AND n.nspname='public'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_ingestion_jobs"
      ADD CONSTRAINT "capture_transcript_ingestion_jobs_artifact_tenant_fk"
      FOREIGN KEY ("artifact_id","organization_id","session_id","attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_artifacts"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_transcript_ingestion_jobs_artifact_uidx" ON "meeting_capture_transcript_ingestion_jobs" USING btree ("organization_id","artifact_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_transcript_ingestion_jobs_worker_ready_idx" ON "meeting_capture_transcript_ingestion_jobs" USING btree ("status","next_run_at") WHERE "meeting_capture_transcript_ingestion_jobs"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_transcript_ingestion_jobs_lease_recovery_idx" ON "meeting_capture_transcript_ingestion_jobs" USING btree ("lease_expires_at") WHERE "meeting_capture_transcript_ingestion_jobs"."status" = 'LEASED';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_transcript_ingestion_jobs_session_status_idx" ON "meeting_capture_transcript_ingestion_jobs" USING btree ("organization_id","session_id","status");
