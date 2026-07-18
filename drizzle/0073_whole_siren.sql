-- migration-doctor: allow-destructive
-- 0073 is an unapplied forward migration. Existing tenant identities are backfilled only when deterministic; unresolved rows fail closed.
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureArtifactStatus" AS ENUM('PENDING', 'PROCESSING', 'AVAILABLE', 'FAILED', 'DELETED', 'UNKNOWN'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureArtifactType" AS ENUM('TRANSCRIPT', 'AUDIO_MIXED', 'VIDEO_MIXED', 'PARTICIPANT_EVENTS', 'UNKNOWN'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureAttemptStatus" AS ENUM('CREATED', 'JOINING', 'WAITING_ROOM', 'IN_CALL_NOT_RECORDING', 'RECORDING_PERMISSION_ALLOWED', 'RECORDING', 'CALL_ENDED', 'DONE', 'FAILED', 'UNKNOWN'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureConsentAction" AS ENUM('GRANTED', 'REVOKED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCapturePlatform" AS ENUM('GOOGLE_MEET', 'ZOOM'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCapturePolicyMode" AS ENUM('DISABLED', 'ASK_EACH', 'HOSTED_ONLY', 'SELECTED', 'ALL_ELIGIBLE'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureSessionStatus" AS ENUM('REQUESTED', 'SCHEDULED', 'DISPATCHING', 'ACTIVE', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'CANCEL_REQUESTED', 'CANCELLED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureWebhookStatus" AS ENUM('RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED', 'IGNORED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingNoteStatus" AS ENUM('DRAFT', 'READY', 'FAILED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."TranscriptionSource" AS ENUM('LEGACY', 'LIVE_STT', 'RECALL_CANONICAL', 'UPLOAD'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"webhook_event_id" text,
	"provider" text NOT NULL,
	"provider_artifact_id" text NOT NULL,
	"provider_recording_id" text,
	"type" "MeetingCaptureArtifactType" NOT NULL,
	"status" "MeetingCaptureArtifactStatus" DEFAULT 'PENDING' NOT NULL,
	"raw_status_code" text NOT NULL,
	"raw_status_sub_code" text,
	"provider_download_url" text,
	"provider_expires_at" timestamp with time zone,
	"storage_key" text,
	"mime_type" text,
	"byte_size" integer,
	"sha256" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"available_at" timestamp with time zone,
	"ingested_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_artifacts_provider_check" CHECK (length(trim("meeting_capture_artifacts"."provider")) > 0),
	CONSTRAINT "capture_artifacts_raw_status_check" CHECK (length(trim("meeting_capture_artifacts"."raw_status_code")) > 0),
	CONSTRAINT "capture_artifacts_byte_size_check" CHECK ("meeting_capture_artifacts"."byte_size" is null or "meeting_capture_artifacts"."byte_size" >= 0),
	CONSTRAINT "capture_artifacts_sha256_check" CHECK ("meeting_capture_artifacts"."sha256" is null or "meeting_capture_artifacts"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"provider" text DEFAULT 'recall' NOT NULL,
	"provider_attempt_id" text,
	"idempotency_key" text NOT NULL,
	"attempt_number" integer NOT NULL,
	"status" "MeetingCaptureAttemptStatus" DEFAULT 'CREATED' NOT NULL,
	"raw_status_code" text DEFAULT 'created' NOT NULL,
	"raw_status_sub_code" text,
	"provider_metadata" jsonb,
	"join_at" timestamp with time zone,
	"joined_at" timestamp with time zone,
	"recording_started_at" timestamp with time zone,
	"call_ended_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_attempts_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_attempts_provider_check" CHECK (length(trim("meeting_capture_attempts"."provider")) > 0),
	CONSTRAINT "capture_attempts_number_check" CHECK ("meeting_capture_attempts"."attempt_number" > 0),
	CONSTRAINT "capture_attempts_raw_status_check" CHECK (length(trim("meeting_capture_attempts"."raw_status_code")) > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_consent_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text,
	"policy_id" text,
	"action" "MeetingCaptureConsentAction" NOT NULL,
	"disclosure_version" text NOT NULL,
	"disclosure_sha256" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"source" text DEFAULT 'web' NOT NULL,
	"ip_address_hash" text,
	"user_agent" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_consents_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_consents_disclosure_hash_check" CHECK ("meeting_capture_consent_receipts"."disclosure_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"mode" "MeetingCapturePolicyMode" DEFAULT 'DISABLED' NOT NULL,
	"provider" text DEFAULT 'recall' NOT NULL,
	"bot_display_name" text DEFAULT 'Collabute Notetaker' NOT NULL,
	"capture_video" boolean DEFAULT false NOT NULL,
	"retention_hours" integer DEFAULT 168 NOT NULL,
	"join_lead_seconds" integer DEFAULT 0 NOT NULL,
	"consent_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_policies_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_policies_provider_check" CHECK (length(trim("meeting_capture_policies"."provider")) > 0),
	CONSTRAINT "capture_policies_retention_check" CHECK ("meeting_capture_policies"."retention_hours" between 1 and 744),
	CONSTRAINT "capture_policies_join_lead_check" CHECK ("meeting_capture_policies"."join_lead_seconds" between 0 and 3600)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"created_by" text,
	"policy_id" text,
	"consent_receipt_id" text,
	"calendar_event_id" text,
	"meeting_id" text,
	"policy_mode_snapshot" "MeetingCapturePolicyMode" NOT NULL,
	"policy_snapshot" jsonb NOT NULL,
	"consent_snapshot" jsonb,
	"consent_action_snapshot" "MeetingCaptureConsentAction",
	"consent_disclosure_version" text,
	"consent_disclosure_sha256" text,
	"platform" "MeetingCapturePlatform" NOT NULL,
	"provider" text DEFAULT 'recall' NOT NULL,
	"source" text NOT NULL,
	"status" "MeetingCaptureSessionStatus" DEFAULT 'REQUESTED' NOT NULL,
	"meeting_url" text NOT NULL,
	"meeting_url_sha256" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"required_artifact_types" "MeetingCaptureArtifactType"[] DEFAULT ARRAY['TRANSCRIPT']::"MeetingCaptureArtifactType"[] NOT NULL,
	"scheduled_join_at" timestamp with time zone,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"last_provider_code" text,
	"last_provider_sub_code" text,
	"last_error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_sessions_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_sessions_provider_check" CHECK (length(trim("meeting_capture_sessions"."provider")) > 0),
	CONSTRAINT "capture_sessions_source_check" CHECK ("meeting_capture_sessions"."source" in ('CALENDAR', 'MANUAL', 'POLICY', 'RETRY')),
	CONSTRAINT "capture_sessions_meeting_url_hash_check" CHECK ("meeting_capture_sessions"."meeting_url_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_sessions_consent_hash_check" CHECK ("meeting_capture_sessions"."consent_disclosure_sha256" is null or "meeting_capture_sessions"."consent_disclosure_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_sessions_ask_each_consent_check" CHECK ("meeting_capture_sessions"."policy_mode_snapshot" <> 'ASK_EACH' or ("meeting_capture_sessions"."consent_receipt_id" is not null and "meeting_capture_sessions"."consent_snapshot" is not null and "meeting_capture_sessions"."consent_action_snapshot" = 'GRANTED' and "meeting_capture_sessions"."consent_disclosure_version" is not null and "meeting_capture_sessions"."consent_disclosure_sha256" is not null)),
	CONSTRAINT "capture_sessions_consent_snapshot_pair_check" CHECK (("meeting_capture_sessions"."consent_action_snapshot" is null and "meeting_capture_sessions"."consent_disclosure_version" is null and "meeting_capture_sessions"."consent_disclosure_sha256" is null and "meeting_capture_sessions"."consent_snapshot" is null) or ("meeting_capture_sessions"."consent_action_snapshot" is not null and "meeting_capture_sessions"."consent_disclosure_version" is not null and "meeting_capture_sessions"."consent_disclosure_sha256" is not null and "meeting_capture_sessions"."consent_snapshot" is not null)),
	CONSTRAINT "capture_sessions_consent_snapshot_integrity_check" CHECK ("meeting_capture_sessions"."consent_snapshot" is null or ("meeting_capture_sessions"."consent_snapshot"->>'action' = "meeting_capture_sessions"."consent_action_snapshot"::text and "meeting_capture_sessions"."consent_snapshot"->>'disclosureVersion' = "meeting_capture_sessions"."consent_disclosure_version" and "meeting_capture_sessions"."consent_snapshot"->>'disclosureSha256' = "meeting_capture_sessions"."consent_disclosure_sha256")),
	CONSTRAINT "capture_sessions_version_check" CHECK ("meeting_capture_sessions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"event_key" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_usage_event_key_check" CHECK (length(trim("meeting_capture_usage_events"."event_key")) > 0),
	CONSTRAINT "capture_usage_duration_check" CHECK ("meeting_capture_usage_events"."duration_minutes" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text,
	"attempt_id" text,
	"provider" text NOT NULL,
	"provider_event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"raw_status_code" text,
	"raw_status_sub_code" text,
	"processing_status" "MeetingCaptureWebhookStatus" DEFAULT 'RECEIVED' NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_sha256" text NOT NULL,
	"signature_timestamp" timestamp with time zone NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "capture_webhooks_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_webhooks_provider_check" CHECK (length(trim("meeting_capture_webhook_events"."provider")) > 0),
	CONSTRAINT "capture_webhooks_event_type_check" CHECK (length(trim("meeting_capture_webhook_events"."event_type")) > 0),
	CONSTRAINT "capture_webhooks_payload_hash_check" CHECK ("meeting_capture_webhook_events"."payload_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	"capture_session_id" text,
	"created_by" text,
	"status" "MeetingNoteStatus" DEFAULT 'DRAFT' NOT NULL,
	"title" text,
	"content" text DEFAULT '' NOT NULL,
	"document" jsonb,
	"provenance" jsonb,
	"idempotency_key" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"generated_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_notes_version_check" CHECK ("meeting_notes"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "transcriptions" DROP CONSTRAINT IF EXISTS "transcriptions_meeting_id_unique";--> statement-breakpoint
UPDATE "calendar_events" AS ce
SET "organization_id" = only_membership."organization_id"
FROM (
	SELECT "user_id", min("organization_id") AS "organization_id"
	FROM "member"
	GROUP BY "user_id"
	HAVING count(DISTINCT "organization_id") = 1
) AS only_membership
WHERE ce."organization_id" IS NULL AND ce."user_id" = only_membership."user_id";--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM "calendar_events" WHERE "organization_id" IS NULL) THEN
		RAISE EXCEPTION '0073 cannot safely infer organization_id for every calendar event; resolve ambiguous memberships before retrying';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "calendar_events" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "meeting_platform" "MeetingCapturePlatform";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "organizer_email" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "organizer_display_name" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "organizer_is_self" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "self_attendee_email" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "self_response_status" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "event_status" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "recurring_event_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "recurrence_rule" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "original_start_time" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "material_fingerprint" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "material_change_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "material_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN IF NOT EXISTS "provider_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "speaker_display_name" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_participant_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_segment_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_revision" integer;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "sequence_number" integer;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "words" jsonb;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "is_final" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "source" "TranscriptionSource" DEFAULT 'LEGACY' NOT NULL;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "provider" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "provider_transcript_id" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "capture_session_id" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "provenance" jsonb;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "is_canonical" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "ingested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "organization_id" text;--> statement-breakpoint
UPDATE "transcriptions" AS t
SET "organization_id" = m."organization_id"
FROM "meetings" AS m
WHERE t."organization_id" IS NULL AND t."meeting_id" = m."id";--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM "transcriptions" WHERE "organization_id" IS NULL) THEN
		RAISE EXCEPTION '0073 cannot resolve transcription organization_id from its meeting';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "transcriptions" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_usage_counters" ADD COLUMN IF NOT EXISTS "capture_sessions_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_usage_counters" ADD COLUMN IF NOT EXISTS "capture_minutes_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Composite parent identities must exist before any tenant foreign key below.
CREATE UNIQUE INDEX IF NOT EXISTS "calendar_events_id_org_uidx" ON "calendar_events" USING btree ("id","organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meetings_id_org_uidx" ON "meetings" USING btree ("id","organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcriptions_id_org_uidx" ON "transcriptions" USING btree ("id","organization_id");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_artifacts_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_artifacts"
      ADD CONSTRAINT "meeting_capture_artifacts_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_artifacts_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_artifacts"
      ADD CONSTRAINT "capture_artifacts_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_artifacts_attempt_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_artifacts"
      ADD CONSTRAINT "capture_artifacts_attempt_tenant_fk"
      FOREIGN KEY ("attempt_id","organization_id") REFERENCES "public"."meeting_capture_attempts"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_artifacts_webhook_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_artifacts"
      ADD CONSTRAINT "capture_artifacts_webhook_tenant_fk"
      FOREIGN KEY ("webhook_event_id","organization_id") REFERENCES "public"."meeting_capture_webhook_events"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_attempts_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_attempts"
      ADD CONSTRAINT "meeting_capture_attempts_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_attempts_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_attempts"
      ADD CONSTRAINT "capture_attempts_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_consent_receipts_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_consent_receipts"
      ADD CONSTRAINT "meeting_capture_consent_receipts_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_consent_receipts_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_consent_receipts"
      ADD CONSTRAINT "meeting_capture_consent_receipts_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_consents_policy_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_consent_receipts"
      ADD CONSTRAINT "capture_consents_policy_tenant_fk"
      FOREIGN KEY ("policy_id","organization_id") REFERENCES "public"."meeting_capture_policies"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_policies_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_policies"
      ADD CONSTRAINT "meeting_capture_policies_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_policies_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_policies"
      ADD CONSTRAINT "meeting_capture_policies_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_sessions_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "meeting_capture_sessions_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_sessions_created_by_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "meeting_capture_sessions_created_by_user_id_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_policy_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_policy_tenant_fk"
      FOREIGN KEY ("policy_id","organization_id") REFERENCES "public"."meeting_capture_policies"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_consent_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_consent_tenant_fk"
      FOREIGN KEY ("consent_receipt_id","organization_id") REFERENCES "public"."meeting_capture_consent_receipts"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_calendar_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_calendar_tenant_fk"
      FOREIGN KEY ("calendar_event_id","organization_id") REFERENCES "public"."calendar_events"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_usage_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_usage_events"
      ADD CONSTRAINT "meeting_capture_usage_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_usage_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_usage_events"
      ADD CONSTRAINT "capture_usage_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_webhook_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_webhook_events"
      ADD CONSTRAINT "meeting_capture_webhook_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_webhooks_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_webhook_events"
      ADD CONSTRAINT "capture_webhooks_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_webhooks_attempt_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_webhook_events"
      ADD CONSTRAINT "capture_webhooks_attempt_tenant_fk"
      FOREIGN KEY ("attempt_id","organization_id") REFERENCES "public"."meeting_capture_attempts"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_notes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_notes"
      ADD CONSTRAINT "meeting_notes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_notes_created_by_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_notes"
      ADD CONSTRAINT "meeting_notes_created_by_user_id_fk"
      FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_notes_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_notes"
      ADD CONSTRAINT "meeting_notes_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_notes_capture_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_notes"
      ADD CONSTRAINT "meeting_notes_capture_session_tenant_fk"
      FOREIGN KEY ("capture_session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_artifacts_provider_artifact_uidx" ON "meeting_capture_artifacts" USING btree ("provider","provider_artifact_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_artifacts_session_type_idx" ON "meeting_capture_artifacts" USING btree ("session_id","type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_artifacts_attempt_status_idx" ON "meeting_capture_artifacts" USING btree ("attempt_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_artifacts_status_expiry_idx" ON "meeting_capture_artifacts" USING btree ("status","provider_expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_artifacts_reconciliation_idx" ON "meeting_capture_artifacts" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_attempts_session_number_uidx" ON "meeting_capture_attempts" USING btree ("session_id","attempt_number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_attempts_provider_attempt_uidx" ON "meeting_capture_attempts" USING btree ("provider","provider_attempt_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_attempts_org_idempotency_uidx" ON "meeting_capture_attempts" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_attempts_session_status_idx" ON "meeting_capture_attempts" USING btree ("session_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_consents_org_idempotency_uidx" ON "meeting_capture_consent_receipts" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_consents_user_occurred_idx" ON "meeting_capture_consent_receipts" USING btree ("organization_id","user_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_policies_org_user_uidx" ON "meeting_capture_policies" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_policies_org_mode_idx" ON "meeting_capture_policies" USING btree ("organization_id","mode");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_sessions_org_idempotency_uidx" ON "meeting_capture_sessions" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_sessions_org_calendar_event_uidx" ON "meeting_capture_sessions" USING btree ("organization_id","calendar_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_sessions_org_meeting_uidx" ON "meeting_capture_sessions" USING btree ("organization_id","meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_sessions_org_status_idx" ON "meeting_capture_sessions" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_sessions_scheduled_join_idx" ON "meeting_capture_sessions" USING btree ("scheduled_join_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_sessions_scheduler_status_time_idx" ON "meeting_capture_sessions" USING btree ("status","scheduled_join_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_sessions_stuck_status_updated_idx" ON "meeting_capture_sessions" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_usage_session_event_uidx" ON "meeting_capture_usage_events" USING btree ("organization_id","session_id","event_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_usage_org_occurred_idx" ON "meeting_capture_usage_events" USING btree ("organization_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_webhooks_provider_event_uidx" ON "meeting_capture_webhook_events" USING btree ("provider","provider_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_webhooks_org_status_idx" ON "meeting_capture_webhook_events" USING btree ("organization_id","processing_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_webhooks_attempt_idx" ON "meeting_capture_webhook_events" USING btree ("attempt_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_webhooks_processing_received_idx" ON "meeting_capture_webhook_events" USING btree ("processing_status","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_notes_org_idempotency_uidx" ON "meeting_notes" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_notes_meeting_version_uidx" ON "meeting_notes" USING btree ("meeting_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_notes_meeting_status_idx" ON "meeting_notes" USING btree ("meeting_id","status");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_events_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'transcriptions_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "transcriptions"
      ADD CONSTRAINT "transcriptions_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'transcriptions_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "transcriptions"
      ADD CONSTRAINT "transcriptions_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'transcriptions_capture_session_tenant_fk'
  ) THEN
    ALTER TABLE "transcriptions"
      ADD CONSTRAINT "transcriptions_capture_session_tenant_fk"
      FOREIGN KEY ("capture_session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_org_material_change_idx" ON "calendar_events" USING btree ("organization_id","material_changed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_recurring_event_idx" ON "calendar_events" USING btree ("organization_id","provider","recurring_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calendar_events_recurring_occurrence_uidx" ON "calendar_events" USING btree ("organization_id","user_id","provider","external_calendar_id","recurring_event_id","original_start_time") WHERE "calendar_events"."recurring_event_id" is not null and "calendar_events"."original_start_time" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_org_status_start_idx" ON "calendar_events" USING btree ("organization_id","event_status","start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcription_segments_transcription_sequence_idx" ON "transcription_segments" USING btree ("transcription_id","sequence_number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcription_segments_provider_revision_uidx" ON "transcription_segments" USING btree ("transcription_id","provider_segment_id","provider_revision");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcriptions_org_meeting_uidx" ON "transcriptions" USING btree ("organization_id","meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcriptions_capture_session_idx" ON "transcriptions" USING btree ("capture_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcriptions_org_provider_transcript_uidx" ON "transcriptions" USING btree ("organization_id","provider","provider_transcript_id");--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_provider_revision_pair_check" CHECK (("transcription_segments"."provider_segment_id" is null) = ("transcription_segments"."provider_revision" is null)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_provider_revision_check" CHECK ("transcription_segments"."provider_revision" is null or "transcription_segments"."provider_revision" >= 0); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_finality_check" CHECK ("transcription_segments"."is_final" = true or "transcription_segments"."provider_segment_id" is not null); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_sequence_check" CHECK ("transcription_segments"."sequence_number" is null or "transcription_segments"."sequence_number" >= 0); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_timing_check" CHECK ("transcription_segments"."start_time" >= 0 and "transcription_segments"."end_time" >= "transcription_segments"."start_time"); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcriptions" ADD CONSTRAINT "transcriptions_provider_pair_check" CHECK (("transcriptions"."provider" is null) = ("transcriptions"."provider_transcript_id" is null)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcriptions" ADD CONSTRAINT "transcriptions_recall_canonical_check" CHECK ("transcriptions"."source" <> 'RECALL_CANONICAL' or ("transcriptions"."provider" = 'recall' and "transcriptions"."provider_transcript_id" is not null and "transcriptions"."capture_session_id" is not null and "transcriptions"."provenance" is not null and "transcriptions"."ingested_at" is not null and "transcriptions"."is_canonical" = true)); EXCEPTION WHEN duplicate_object THEN null; END $$;
