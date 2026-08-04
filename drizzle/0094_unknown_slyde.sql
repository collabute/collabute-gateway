CREATE TABLE IF NOT EXISTS "browser_speaker_observations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"capture_session_id" text,
	"meeting_id" text,
	"canonical_target_sha256" text NOT NULL,
	"batch_id" text NOT NULL,
	"event_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"event_type" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"speaker_display_name" text,
	"participant_names" jsonb,
	"participant_count" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"bound_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_speaker_observations_target_hash_check" CHECK ("browser_speaker_observations"."canonical_target_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "browser_speaker_observations_event_id_check" CHECK ("browser_speaker_observations"."event_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
	CONSTRAINT "browser_speaker_observations_batch_id_check" CHECK ("browser_speaker_observations"."batch_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
	CONSTRAINT "browser_speaker_observations_sequence_check" CHECK ("browser_speaker_observations"."sequence" > 0),
	CONSTRAINT "browser_speaker_observations_event_shape_check" CHECK ((
        "browser_speaker_observations"."event_type" = 'ACTIVE_SPEAKER_CHANGED'
        and "browser_speaker_observations"."participant_names" is null
        and "browser_speaker_observations"."participant_count" is null
      ) or (
        "browser_speaker_observations"."event_type" = 'PARTICIPANTS_SEEN'
        and "browser_speaker_observations"."speaker_display_name" is null
        and "browser_speaker_observations"."participant_names" is not null
        and "browser_speaker_observations"."participant_count" between 0 and 500
      ) or (
        "browser_speaker_observations"."event_type" = 'MEETING_ENDED'
        and "browser_speaker_observations"."speaker_display_name" is null
        and "browser_speaker_observations"."participant_names" is null
        and "browser_speaker_observations"."participant_count" is null
      )),
	CONSTRAINT "browser_speaker_observations_expiry_check" CHECK ("browser_speaker_observations"."expires_at" > "browser_speaker_observations"."created_at")
);
--> statement-breakpoint
ALTER TABLE "meeting_participants" ADD COLUMN IF NOT EXISTS "browser_observed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_participants" ADD COLUMN IF NOT EXISTS "browser_normalized_name_sha256" text;--> statement-breakpoint
ALTER TABLE "meeting_participants" ADD COLUMN IF NOT EXISTS "browser_observation_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_start_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_end_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_installation_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_installation_tenant_fk"
      FOREIGN KEY ("installation_id","organization_id") REFERENCES "public"."browser_companion_installations"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_capture_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_capture_tenant_fk"
      FOREIGN KEY ("capture_session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_speaker_observations_installation_event_uidx" ON "browser_speaker_observations" USING btree ("installation_id","event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observations_org_user_target_time_idx" ON "browser_speaker_observations" USING btree ("organization_id","user_id","canonical_target_sha256","observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observations_meeting_time_idx" ON "browser_speaker_observations" USING btree ("meeting_id","observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observations_capture_time_idx" ON "browser_speaker_observations" USING btree ("capture_session_id","observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observations_expiry_idx" ON "browser_speaker_observations" USING btree ("expires_at","meeting_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_participants_browser_name_uidx" ON "meeting_participants" USING btree ("meeting_id","browser_normalized_name_sha256") WHERE "meeting_participants"."browser_normalized_name_sha256" is not null;--> statement-breakpoint
INSERT INTO "meeting_capture_disclosures" (
	"id",
	"surface",
	"version",
	"sha256",
	"document_url",
	"published_at",
	"created_at",
	"updated_at"
)
VALUES (
	'capture_disclosure_browser_speakers_2026_07',
	'BROWSER_EXTENSION',
	'privacy-2026-07-browser-speakers',
	'e20239d29839f82eba6313807941fc7c89525e456acd8937d71166d008b922a1',
	'https://collabute.ai/privacy-policy',
	'2026-07-24T00:00:00.000Z',
	now(),
	now()
)
ON CONFLICT ("surface", "version") DO NOTHING;
