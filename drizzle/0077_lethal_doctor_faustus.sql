DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureDecisionSource" AS ENUM('SURFACE_DEFAULT', 'USER_PREFERENCE', 'OCCURRENCE_OVERRIDE', 'ORGANIZATION_POLICY', 'LEGACY'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureOwnerMode" AS ENUM('BOT', 'LOCAL_SYSTEM_AUDIO'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureOwnershipState" AS ENUM('RESERVED', 'CLAIMED', 'ACTIVE', 'RELEASING', 'COMPLETED', 'CANCELLED', 'EXPIRED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCapturePreferredMode" AS ENUM('BOT', 'LOCAL_SYSTEM_AUDIO', 'DISABLED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureSurface" AS ENUM('WEB', 'DESKTOP', 'AUTOMATION', 'LEGACY'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_client_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"session_sid_sha256" text NOT NULL,
	"surface" "MeetingCaptureSurface" NOT NULL,
	"installation_id_sha256" text,
	"membership_id" text,
	"user_id" text,
	"organization_id" text,
	"membership_id_snapshot" text NOT NULL,
	"user_id_snapshot" text NOT NULL,
	"organization_id_snapshot" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_client_sessions_sid_hash_check" CHECK ("meeting_capture_client_sessions"."session_sid_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_client_sessions_installation_hash_check" CHECK ("meeting_capture_client_sessions"."installation_id_sha256" is null or "meeting_capture_client_sessions"."installation_id_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_client_sessions_surface_check" CHECK ("meeting_capture_client_sessions"."surface" in ('WEB', 'DESKTOP', 'LEGACY')),
	CONSTRAINT "capture_client_sessions_desktop_installation_check" CHECK (("meeting_capture_client_sessions"."surface" = 'DESKTOP' and "meeting_capture_client_sessions"."installation_id_sha256" is not null) or ("meeting_capture_client_sessions"."surface" in ('WEB', 'LEGACY') and "meeting_capture_client_sessions"."installation_id_sha256" is null)),
	CONSTRAINT "capture_client_sessions_lifetime_check" CHECK ("meeting_capture_client_sessions"."expires_at" > "meeting_capture_client_sessions"."issued_at" and ("meeting_capture_client_sessions"."revoked_at" is null or "meeting_capture_client_sessions"."revoked_at" >= "meeting_capture_client_sessions"."issued_at")),
	CONSTRAINT "capture_client_sessions_live_snapshot_check" CHECK (("meeting_capture_client_sessions"."membership_id" is null and "meeting_capture_client_sessions"."organization_id" is null and "meeting_capture_client_sessions"."user_id" is null) or ("meeting_capture_client_sessions"."membership_id" = "meeting_capture_client_sessions"."membership_id_snapshot" and "meeting_capture_client_sessions"."organization_id" = "meeting_capture_client_sessions"."organization_id_snapshot" and "meeting_capture_client_sessions"."user_id" = "meeting_capture_client_sessions"."user_id_snapshot")),
	CONSTRAINT "capture_client_sessions_version_check" CHECK ("meeting_capture_client_sessions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_mode_controls" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"allow_web_bot" boolean DEFAULT true NOT NULL,
	"allow_desktop_bot" boolean DEFAULT false NOT NULL,
	"allow_desktop_local" boolean DEFAULT true NOT NULL,
	"allow_calendar_automation" boolean DEFAULT false NOT NULL,
	"forced_web_mode" "MeetingCapturePreferredMode",
	"forced_desktop_mode" "MeetingCapturePreferredMode",
	"web_bot_rollout_percent" integer DEFAULT 100 NOT NULL,
	"desktop_bot_rollout_percent" integer DEFAULT 0 NOT NULL,
	"ownership_enforcement_percent" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_mode_controls_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_mode_controls_forced_web_mode_check" CHECK ("meeting_capture_mode_controls"."forced_web_mode" is null or "meeting_capture_mode_controls"."forced_web_mode" in ('BOT', 'DISABLED')),
	CONSTRAINT "capture_mode_controls_rollout_check" CHECK ("meeting_capture_mode_controls"."web_bot_rollout_percent" between 0 and 100 and "meeting_capture_mode_controls"."desktop_bot_rollout_percent" between 0 and 100 and "meeting_capture_mode_controls"."ownership_enforcement_percent" between 0 and 100),
	CONSTRAINT "capture_mode_controls_forced_allowed_check" CHECK (("meeting_capture_mode_controls"."forced_web_mode" <> 'BOT' or "meeting_capture_mode_controls"."allow_web_bot") and ("meeting_capture_mode_controls"."forced_desktop_mode" <> 'BOT' or "meeting_capture_mode_controls"."allow_desktop_bot") and ("meeting_capture_mode_controls"."forced_desktop_mode" <> 'LOCAL_SYSTEM_AUDIO' or "meeting_capture_mode_controls"."allow_desktop_local")),
	CONSTRAINT "capture_mode_controls_version_check" CHECK ("meeting_capture_mode_controls"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_occurrence_calendar_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"occurrence_id" text NOT NULL,
	"calendar_event_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_occurrence_calendar_event_org_occ_unique" UNIQUE("calendar_event_id","organization_id","occurrence_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_occurrences" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"occurrence_key_sha256" text NOT NULL,
	"canonical_target_sha256" text NOT NULL,
	"platform" "MeetingCapturePlatform" NOT NULL,
	"scheduled_anchor" timestamp with time zone NOT NULL,
	"scheduled_anchor_bucket" integer NOT NULL,
	"desired_mode" "MeetingCapturePreferredMode" NOT NULL,
	"decision_source" "MeetingCaptureDecisionSource" NOT NULL,
	"decision_version" integer DEFAULT 1 NOT NULL,
	"preference_version_snapshot" integer,
	"policy_version_snapshot" integer,
	"created_by_user_id_snapshot" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_occurrences_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_occurrences_id_org_target_unique" UNIQUE("id","organization_id","canonical_target_sha256"),
	CONSTRAINT "capture_occurrences_key_hash_check" CHECK ("meeting_capture_occurrences"."occurrence_key_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_occurrences_target_hash_check" CHECK ("meeting_capture_occurrences"."canonical_target_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_occurrences_anchor_bucket_check" CHECK ("meeting_capture_occurrences"."scheduled_anchor_bucket" >= 0 and "meeting_capture_occurrences"."scheduled_anchor_bucket" = floor(extract(epoch from "meeting_capture_occurrences"."scheduled_anchor") / 300)),
	CONSTRAINT "capture_occurrences_version_check" CHECK ("meeting_capture_occurrences"."decision_version" > 0 and ("meeting_capture_occurrences"."preference_version_snapshot" is null or "meeting_capture_occurrences"."preference_version_snapshot" > 0) and ("meeting_capture_occurrences"."policy_version_snapshot" is null or "meeting_capture_occurrences"."policy_version_snapshot" > 0)),
	CONSTRAINT "capture_occurrences_legacy_decision_check" CHECK ("meeting_capture_occurrences"."decision_source" <> 'LEGACY' or "meeting_capture_occurrences"."desired_mode" <> 'BOT')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_preferences" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"membership_id" text NOT NULL,
	"web_mode" "MeetingCapturePreferredMode" DEFAULT 'BOT' NOT NULL,
	"desktop_mode" "MeetingCapturePreferredMode" DEFAULT 'LOCAL_SYSTEM_AUDIO' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_preferences_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_preferences_web_mode_check" CHECK ("meeting_capture_preferences"."web_mode" in ('BOT', 'DISABLED')),
	CONSTRAINT "capture_preferences_version_check" CHECK ("meeting_capture_preferences"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_ownership_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"occurrence_id" text NOT NULL,
	"ownership_id" text,
	"generation" integer NOT NULL,
	"action" text NOT NULL,
	"reason_code" text NOT NULL,
	"surface_snapshot" "MeetingCaptureSurface" NOT NULL,
	"owner_mode_snapshot" "MeetingCaptureOwnerMode",
	"decision_source_snapshot" "MeetingCaptureDecisionSource",
	"actor_user_id_snapshot" text,
	"actor_installation_id_sha256" text,
	"request_id_snapshot" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_ownership_events_generation_check" CHECK ("meeting_capture_ownership_events"."generation" > 0),
	CONSTRAINT "capture_ownership_events_action_check" CHECK ("meeting_capture_ownership_events"."action" in ('RESERVED', 'CLAIMED', 'ACTIVATED', 'RELEASE_REQUESTED', 'RELEASED', 'EXPIRED', 'TAKEOVER', 'CONFLICT_REJECTED', 'COMPLETED', 'CANCELLED')),
	CONSTRAINT "capture_ownership_events_reason_check" CHECK ("meeting_capture_ownership_events"."reason_code" in ('SURFACE_DEFAULT', 'USER_PREFERENCE', 'OCCURRENCE_OVERRIDE', 'ORGANIZATION_POLICY', 'LEGACY_COMPATIBILITY', 'USER_REQUESTED', 'LEASE_EXPIRED', 'PROVIDER_FAILED', 'STALE_GENERATION', 'OWNER_CONFLICT', 'MEETING_ENDED', 'ROLLOUT_DISABLED')),
	CONSTRAINT "capture_ownership_events_snapshot_length_check" CHECK (length("meeting_capture_ownership_events"."action") <= 40 and length("meeting_capture_ownership_events"."reason_code") <= 64 and ("meeting_capture_ownership_events"."actor_user_id_snapshot" is null or length("meeting_capture_ownership_events"."actor_user_id_snapshot") <= 200) and ("meeting_capture_ownership_events"."request_id_snapshot" is null or length("meeting_capture_ownership_events"."request_id_snapshot") <= 200)),
	CONSTRAINT "capture_ownership_events_installation_hash_check" CHECK ("meeting_capture_ownership_events"."actor_installation_id_sha256" is null or "meeting_capture_ownership_events"."actor_installation_id_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_ownerships" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"occurrence_id" text NOT NULL,
	"canonical_target_sha256" text NOT NULL,
	"state" "MeetingCaptureOwnershipState" NOT NULL,
	"owner_mode" "MeetingCaptureOwnerMode" NOT NULL,
	"owner_surface" "MeetingCaptureSurface" NOT NULL,
	"owner_user_id_snapshot" text,
	"owner_installation_id_sha256" text,
	"bot_session_id" text,
	"local_meeting_id" text,
	"generation" integer NOT NULL,
	"lease_token_sha256" text,
	"lease_expires_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_ownerships_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_ownerships_target_hash_check" CHECK ("meeting_capture_ownerships"."canonical_target_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_ownerships_installation_hash_check" CHECK ("meeting_capture_ownerships"."owner_installation_id_sha256" is null or "meeting_capture_ownerships"."owner_installation_id_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_ownerships_generation_check" CHECK ("meeting_capture_ownerships"."generation" > 0),
	CONSTRAINT "capture_ownerships_lease_hash_check" CHECK ("meeting_capture_ownerships"."lease_token_sha256" is null or "meeting_capture_ownerships"."lease_token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_ownerships_mode_link_check" CHECK (("meeting_capture_ownerships"."owner_mode" = 'BOT' and "meeting_capture_ownerships"."local_meeting_id" is null) or ("meeting_capture_ownerships"."owner_mode" = 'LOCAL_SYSTEM_AUDIO' and "meeting_capture_ownerships"."bot_session_id" is null)),
	CONSTRAINT "capture_ownerships_surface_mode_check" CHECK (("meeting_capture_ownerships"."owner_mode" = 'BOT' and "meeting_capture_ownerships"."owner_surface" in ('WEB', 'DESKTOP', 'AUTOMATION')) or ("meeting_capture_ownerships"."owner_mode" = 'LOCAL_SYSTEM_AUDIO' and "meeting_capture_ownerships"."owner_surface" in ('DESKTOP', 'LEGACY'))),
	CONSTRAINT "capture_ownerships_active_link_check" CHECK ("meeting_capture_ownerships"."state" not in ('ACTIVE', 'RELEASING', 'COMPLETED') or ("meeting_capture_ownerships"."owner_mode" = 'BOT' and "meeting_capture_ownerships"."bot_session_id" is not null) or ("meeting_capture_ownerships"."owner_mode" = 'LOCAL_SYSTEM_AUDIO' and "meeting_capture_ownerships"."local_meeting_id" is not null)),
	CONSTRAINT "capture_ownerships_lifecycle_lease_check" CHECK (("meeting_capture_ownerships"."state" in ('RESERVED', 'CLAIMED', 'ACTIVE', 'RELEASING') and "meeting_capture_ownerships"."lease_token_sha256" is not null and "meeting_capture_ownerships"."lease_expires_at" is not null and "meeting_capture_ownerships"."released_at" is null) or ("meeting_capture_ownerships"."state" in ('COMPLETED', 'CANCELLED', 'EXPIRED') and "meeting_capture_ownerships"."lease_token_sha256" is null and "meeting_capture_ownerships"."lease_expires_at" is null and "meeting_capture_ownerships"."released_at" is not null)),
	CONSTRAINT "capture_ownerships_heartbeat_check" CHECK ("meeting_capture_ownerships"."heartbeat_at" is null or ("meeting_capture_ownerships"."lease_expires_at" is not null and "meeting_capture_ownerships"."heartbeat_at" <= "meeting_capture_ownerships"."lease_expires_at") or "meeting_capture_ownerships"."state" in ('COMPLETED', 'CANCELLED', 'EXPIRED')),
	CONSTRAINT "capture_ownerships_state_timestamp_check" CHECK (("meeting_capture_ownerships"."state" = 'RESERVED' and "meeting_capture_ownerships"."claimed_at" is null and "meeting_capture_ownerships"."activated_at" is null) or ("meeting_capture_ownerships"."state" = 'CLAIMED' and "meeting_capture_ownerships"."claimed_at" is not null and "meeting_capture_ownerships"."activated_at" is null) or ("meeting_capture_ownerships"."state" = 'ACTIVE' and "meeting_capture_ownerships"."claimed_at" is not null and "meeting_capture_ownerships"."activated_at" is not null) or ("meeting_capture_ownerships"."state" = 'RELEASING' and "meeting_capture_ownerships"."claimed_at" is not null) or ("meeting_capture_ownerships"."state" = 'COMPLETED' and "meeting_capture_ownerships"."claimed_at" is not null and "meeting_capture_ownerships"."activated_at" is not null) or "meeting_capture_ownerships"."state" in ('CANCELLED', 'EXPIRED')),
	CONSTRAINT "capture_ownerships_timestamp_order_check" CHECK (("meeting_capture_ownerships"."activated_at" is null or ("meeting_capture_ownerships"."claimed_at" is not null and "meeting_capture_ownerships"."activated_at" >= "meeting_capture_ownerships"."claimed_at")) and ("meeting_capture_ownerships"."heartbeat_at" is null or "meeting_capture_ownerships"."claimed_at" is null or "meeting_capture_ownerships"."heartbeat_at" >= "meeting_capture_ownerships"."claimed_at") and ("meeting_capture_ownerships"."lease_expires_at" is null or "meeting_capture_ownerships"."claimed_at" is null or "meeting_capture_ownerships"."lease_expires_at" >= "meeting_capture_ownerships"."claimed_at") and ("meeting_capture_ownerships"."released_at" is null or "meeting_capture_ownerships"."claimed_at" is null or "meeting_capture_ownerships"."released_at" >= "meeting_capture_ownerships"."claimed_at") and ("meeting_capture_ownerships"."released_at" is null or "meeting_capture_ownerships"."activated_at" is null or "meeting_capture_ownerships"."released_at" >= "meeting_capture_ownerships"."activated_at") and ("meeting_capture_ownerships"."released_at" is null or "meeting_capture_ownerships"."heartbeat_at" is null or "meeting_capture_ownerships"."released_at" >= "meeting_capture_ownerships"."heartbeat_at"))
);
--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "capture_occurrence_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD COLUMN IF NOT EXISTS "occurrence_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD COLUMN IF NOT EXISTS "expected_ownership_generation" integer;--> statement-breakpoint
ALTER TABLE "meeting_capture_sessions" ADD COLUMN IF NOT EXISTS "occurrence_id" text;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "member" ADD CONSTRAINT "member_id_org_user_unique" UNIQUE("id","organization_id","user_id"); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "meetings" ADD CONSTRAINT "meetings_id_org_capture_occurrence_unique" UNIQUE("id","organization_id","capture_occurrence_id"); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "meeting_capture_sessions" ADD CONSTRAINT "capture_sessions_id_org_occurrence_unique" UNIQUE("id","organization_id","occurrence_id"); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_client_sessions_membership_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_client_sessions"
      ADD CONSTRAINT "capture_client_sessions_membership_tenant_fk"
      FOREIGN KEY ("membership_id","organization_id","user_id") REFERENCES "public"."member"("id","organization_id","user_id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_mode_controls_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_mode_controls"
      ADD CONSTRAINT "meeting_capture_mode_controls_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_occurrence_calendar_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_occurrence_calendar_events"
      ADD CONSTRAINT "capture_occurrence_calendar_occurrence_tenant_fk"
      FOREIGN KEY ("occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_occurrence_calendar_event_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_occurrence_calendar_events"
      ADD CONSTRAINT "capture_occurrence_calendar_event_tenant_fk"
      FOREIGN KEY ("calendar_event_id","organization_id") REFERENCES "public"."calendar_events"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_occurrences_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_occurrences"
      ADD CONSTRAINT "meeting_capture_occurrences_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_preferences_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_preferences"
      ADD CONSTRAINT "meeting_capture_preferences_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_preferences_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_preferences"
      ADD CONSTRAINT "meeting_capture_preferences_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_preferences_membership_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_preferences"
      ADD CONSTRAINT "capture_preferences_membership_tenant_fk"
      FOREIGN KEY ("membership_id","organization_id","user_id") REFERENCES "public"."member"("id","organization_id","user_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_ownership_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownership_events"
      ADD CONSTRAINT "meeting_capture_ownership_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_ownership_events_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownership_events"
      ADD CONSTRAINT "capture_ownership_events_occurrence_tenant_fk"
      FOREIGN KEY ("occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_ownership_events_ownership_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownership_events"
      ADD CONSTRAINT "capture_ownership_events_ownership_tenant_fk"
      FOREIGN KEY ("ownership_id","organization_id") REFERENCES "public"."meeting_capture_ownerships"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_capture_ownerships_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownerships"
      ADD CONSTRAINT "meeting_capture_ownerships_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_ownerships_occurrence_tenant_target_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownerships"
      ADD CONSTRAINT "capture_ownerships_occurrence_tenant_target_fk"
      FOREIGN KEY ("occurrence_id","organization_id","canonical_target_sha256") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id","canonical_target_sha256") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_ownerships_bot_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownerships"
      ADD CONSTRAINT "capture_ownerships_bot_session_tenant_fk"
      FOREIGN KEY ("bot_session_id","organization_id","occurrence_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id","occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_ownerships_local_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_ownerships"
      ADD CONSTRAINT "capture_ownerships_local_meeting_tenant_fk"
      FOREIGN KEY ("local_meeting_id","organization_id","occurrence_id") REFERENCES "public"."meetings"("id","organization_id","capture_occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_client_sessions_sid_hash_uidx" ON "meeting_capture_client_sessions" USING btree ("session_sid_sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_client_sessions_org_user_idx" ON "meeting_capture_client_sessions" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_client_sessions_expiry_idx" ON "meeting_capture_client_sessions" USING btree ("expires_at","revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_mode_controls_org_uidx" ON "meeting_capture_mode_controls" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_occurrence_calendar_org_event_uidx" ON "meeting_capture_occurrence_calendar_events" USING btree ("organization_id","calendar_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_occurrence_calendar_occurrence_event_uidx" ON "meeting_capture_occurrence_calendar_events" USING btree ("occurrence_id","calendar_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_occurrences_org_key_uidx" ON "meeting_capture_occurrences" USING btree ("organization_id","occurrence_key_sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_occurrences_org_target_anchor_idx" ON "meeting_capture_occurrences" USING btree ("organization_id","canonical_target_sha256","scheduled_anchor");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_preferences_org_user_uidx" ON "meeting_capture_preferences" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_ownership_events_occurrence_time_idx" ON "meeting_capture_ownership_events" USING btree ("organization_id","occurrence_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_ownerships_org_occurrence_uidx" ON "meeting_capture_ownerships" USING btree ("organization_id","occurrence_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_ownerships_org_bot_session_uidx" ON "meeting_capture_ownerships" USING btree ("organization_id","bot_session_id") WHERE "meeting_capture_ownerships"."bot_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_ownerships_org_local_meeting_uidx" ON "meeting_capture_ownerships" USING btree ("organization_id","local_meeting_id") WHERE "meeting_capture_ownerships"."local_meeting_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_ownerships_org_live_target_uidx" ON "meeting_capture_ownerships" USING btree ("organization_id","canonical_target_sha256") WHERE "meeting_capture_ownerships"."state" in ('CLAIMED', 'ACTIVE', 'RELEASING');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_ownerships_lease_recovery_idx" ON "meeting_capture_ownerships" USING btree ("lease_expires_at") WHERE "meeting_capture_ownerships"."state" in ('RESERVED', 'CLAIMED', 'ACTIVE', 'RELEASING');--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meetings_capture_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meetings"
      ADD CONSTRAINT "meetings_capture_occurrence_tenant_fk"
      FOREIGN KEY ("capture_occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_session_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_session_occurrence_tenant_fk"
      FOREIGN KEY ("session_id","organization_id","occurrence_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id","occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_occurrence_tenant_fk"
      FOREIGN KEY ("occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_calendar_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_calendar_occurrence_tenant_fk"
      FOREIGN KEY ("calendar_event_id","organization_id","occurrence_id") REFERENCES "public"."meeting_capture_occurrence_calendar_events"("calendar_event_id","organization_id","occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_meeting_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_meeting_occurrence_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id","occurrence_id") REFERENCES "public"."meetings"("id","organization_id","capture_occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_occurrence_tenant_fk"
      FOREIGN KEY ("occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_sessions_calendar_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_sessions"
      ADD CONSTRAINT "capture_sessions_calendar_occurrence_tenant_fk"
      FOREIGN KEY ("calendar_event_id","organization_id","occurrence_id") REFERENCES "public"."meeting_capture_occurrence_calendar_events"("calendar_event_id","organization_id","occurrence_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meetings_org_capture_occurrence_uidx" ON "meetings" USING btree ("organization_id","capture_occurrence_id") WHERE "meetings"."capture_occurrence_id" is not null;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "meeting_capture_commands" ADD CONSTRAINT "capture_commands_ownership_fence_check" CHECK (("meeting_capture_commands"."occurrence_id" is null and "meeting_capture_commands"."expected_ownership_generation" is null) or ("meeting_capture_commands"."occurrence_id" is not null and "meeting_capture_commands"."expected_ownership_generation" is not null and "meeting_capture_commands"."expected_ownership_generation" >= 0 and ("meeting_capture_commands"."type" = 'PLAN' or "meeting_capture_commands"."expected_ownership_generation" > 0) and "meeting_capture_commands"."target_kind" <> 'GLOBAL')); EXCEPTION WHEN duplicate_object THEN null; END $$;
