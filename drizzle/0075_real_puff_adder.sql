-- migration-doctor: allow-destructive
DO $$ BEGIN
 CREATE TYPE "public"."MeetingCaptureCommandActorKind" AS ENUM('SYSTEM', 'USER');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingCaptureCommandStatus" AS ENUM('PENDING', 'RETRY_PENDING', 'PROCESSING', 'SUCCEEDED', 'DEAD_LETTERED', 'CANCELLED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingCaptureCommandTargetKind" AS ENUM('MANUAL', 'CALENDAR', 'SESSION', 'GLOBAL');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingCaptureCommandType" AS ENUM('PLAN', 'CANCEL', 'RETRY', 'REJOIN', 'RECONCILE', 'DELETE_VENDOR_MEDIA');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."MeetingCapturePolicyScope" AS ENUM('ORGANIZATION', 'USER');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_commands" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text,
	"calendar_event_id" text,
	"actor_kind" "MeetingCaptureCommandActorKind" NOT NULL,
	"actor_membership_id_snapshot" text,
	"actor_user_id_snapshot" text,
	"type" "MeetingCaptureCommandType" NOT NULL,
	"target_kind" "MeetingCaptureCommandTargetKind" NOT NULL,
	"status" "MeetingCaptureCommandStatus" DEFAULT 'PENDING' NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"payload_version" integer DEFAULT 1 NOT NULL,
	"request_payload" jsonb NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 10 NOT NULL,
	"lease_generation" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"last_error_code" text,
	"next_run_at" timestamp with time zone DEFAULT now(),
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_commands_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_commands_target_check" CHECK (("meeting_capture_commands"."type" = 'PLAN' and (("meeting_capture_commands"."target_kind" = 'MANUAL' and "meeting_capture_commands"."session_id" is null and "meeting_capture_commands"."calendar_event_id" is null) or ("meeting_capture_commands"."target_kind" = 'CALENDAR' and "meeting_capture_commands"."session_id" is null and "meeting_capture_commands"."calendar_event_id" is not null))) or ("meeting_capture_commands"."type" in ('CANCEL', 'RETRY', 'REJOIN', 'DELETE_VENDOR_MEDIA') and "meeting_capture_commands"."target_kind" = 'SESSION' and "meeting_capture_commands"."session_id" is not null and "meeting_capture_commands"."calendar_event_id" is null) or ("meeting_capture_commands"."type" = 'RECONCILE' and (("meeting_capture_commands"."target_kind" = 'GLOBAL' and "meeting_capture_commands"."session_id" is null and "meeting_capture_commands"."calendar_event_id" is null) or ("meeting_capture_commands"."target_kind" = 'SESSION' and "meeting_capture_commands"."session_id" is not null and "meeting_capture_commands"."calendar_event_id" is null) or ("meeting_capture_commands"."target_kind" = 'CALENDAR' and "meeting_capture_commands"."session_id" is null and "meeting_capture_commands"."calendar_event_id" is not null)))),
	CONSTRAINT "capture_commands_fingerprint_check" CHECK ("meeting_capture_commands"."request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_commands_idempotency_key_check" CHECK ("meeting_capture_commands"."idempotency_key" = btrim("meeting_capture_commands"."idempotency_key") and length("meeting_capture_commands"."idempotency_key") between 8 and 128),
	CONSTRAINT "capture_commands_actor_check" CHECK (("meeting_capture_commands"."actor_kind" = 'SYSTEM' and "meeting_capture_commands"."actor_membership_id_snapshot" is null and "meeting_capture_commands"."actor_user_id_snapshot" is null) or ("meeting_capture_commands"."actor_kind" = 'USER' and "meeting_capture_commands"."actor_membership_id_snapshot" is not null and "meeting_capture_commands"."actor_user_id_snapshot" is not null)),
	CONSTRAINT "capture_commands_payload_version_check" CHECK ("meeting_capture_commands"."payload_version" > 0),
	CONSTRAINT "capture_commands_payload_object_check" CHECK (jsonb_typeof("meeting_capture_commands"."request_payload") = 'object'),
	CONSTRAINT "capture_commands_attempt_check" CHECK ("meeting_capture_commands"."attempt_count" >= 0 and "meeting_capture_commands"."max_attempts" > 0 and "meeting_capture_commands"."attempt_count" <= "meeting_capture_commands"."max_attempts"),
	CONSTRAINT "capture_commands_lease_generation_check" CHECK ("meeting_capture_commands"."lease_generation" >= 0),
	CONSTRAINT "capture_commands_processing_lease_check" CHECK ("meeting_capture_commands"."status" <> 'PROCESSING' or ("meeting_capture_commands"."lease_generation" > 0 and "meeting_capture_commands"."lease_expires_at" is not null and "meeting_capture_commands"."next_run_at" is null and "meeting_capture_commands"."processed_at" is null)),
	CONSTRAINT "capture_commands_processed_status_check" CHECK (("meeting_capture_commands"."status" in ('PENDING', 'RETRY_PENDING') and "meeting_capture_commands"."next_run_at" is not null and "meeting_capture_commands"."lease_expires_at" is null and "meeting_capture_commands"."processed_at" is null) or ("meeting_capture_commands"."status" = 'PROCESSING' and "meeting_capture_commands"."next_run_at" is null and "meeting_capture_commands"."lease_expires_at" is not null and "meeting_capture_commands"."processed_at" is null) or ("meeting_capture_commands"."status" in ('SUCCEEDED', 'DEAD_LETTERED', 'CANCELLED') and "meeting_capture_commands"."next_run_at" is null and "meeting_capture_commands"."lease_expires_at" is null and "meeting_capture_commands"."processed_at" is not null)),
	CONSTRAINT "capture_commands_error_code_check" CHECK ("meeting_capture_commands"."last_error_code" is null or "meeting_capture_commands"."last_error_code" in ('RECALL_RATE_LIMIT', 'RECALL_UNAVAILABLE', 'RECALL_AUTH', 'INVALID_TARGET', 'LEASE_EXHAUSTED', 'INTERNAL_RETRYABLE', 'INTERNAL_FATAL'))
);
--> statement-breakpoint
DROP INDEX IF EXISTS "capture_policies_org_user_uidx";--> statement-breakpoint
ALTER TABLE "meeting_capture_policies" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_capture_policies" ADD COLUMN IF NOT EXISTS "scope" "MeetingCapturePolicyScope" DEFAULT 'USER' NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_capture_policies" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_commands_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "meeting_capture_commands_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_calendar_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_calendar_tenant_fk"
      FOREIGN KEY ("calendar_event_id","organization_id") REFERENCES "public"."calendar_events"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_commands_org_idempotency_uidx" ON "meeting_capture_commands" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_commands_worker_ready_idx" ON "meeting_capture_commands" USING btree ("status","next_run_at") WHERE "meeting_capture_commands"."status" in ('PENDING', 'RETRY_PENDING');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_commands_lease_recovery_idx" ON "meeting_capture_commands" USING btree ("lease_expires_at") WHERE "meeting_capture_commands"."status" = 'PROCESSING';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_commands_org_session_status_idx" ON "meeting_capture_commands" USING btree ("organization_id","session_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_policies_org_default_uidx" ON "meeting_capture_policies" USING btree ("organization_id") WHERE "meeting_capture_policies"."scope" = 'ORGANIZATION';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_policies_org_user_override_uidx" ON "meeting_capture_policies" USING btree ("organization_id","user_id") WHERE "meeting_capture_policies"."scope" = 'USER';--> statement-breakpoint
UPDATE "calendar_events"
SET "is_dismissed" = true,
	"material_changed_at" = coalesce("material_changed_at", "updated_at", now()),
	"material_change_version" = greatest("material_change_version", 1)
WHERE lower(trim(coalesce("event_status", ''))) in ('cancelled', 'canceled', 'deleted');--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_material_change_version_check" CHECK ("calendar_events"."material_change_version" >= 0);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_soft_cancellation_check" CHECK (lower(trim(coalesce("calendar_events"."event_status", ''))) not in ('cancelled', 'canceled', 'deleted') or ("calendar_events"."is_dismissed" = true and "calendar_events"."material_changed_at" is not null and "calendar_events"."material_change_version" > 0));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "meeting_capture_policies" ADD CONSTRAINT "capture_policies_scope_user_check" CHECK (("meeting_capture_policies"."scope" = 'ORGANIZATION' and "meeting_capture_policies"."user_id" is null) or ("meeting_capture_policies"."scope" = 'USER' and "meeting_capture_policies"."user_id" is not null));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "meeting_capture_policies" ADD CONSTRAINT "capture_policies_version_check" CHECK ("meeting_capture_policies"."version" > 0);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
