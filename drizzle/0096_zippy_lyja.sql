CREATE TABLE IF NOT EXISTS "browser_speaker_observation_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"meeting_url" text NOT NULL,
	"canonical_target_sha256" text NOT NULL,
	"local_meeting_id" text,
	"detector_version" text NOT NULL,
	"last_participant_count" integer,
	"last_active_speaker_at" timestamp with time zone,
	"started_at" timestamp with time zone NOT NULL,
	"last_observed_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"bound_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_speaker_observation_sessions_id_check" CHECK ("browser_speaker_observation_sessions"."id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
	CONSTRAINT "browser_speaker_observation_sessions_target_hash_check" CHECK ("browser_speaker_observation_sessions"."canonical_target_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "browser_speaker_observation_sessions_meeting_url_check" CHECK ("browser_speaker_observation_sessions"."meeting_url" ~ '^https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}$'),
	CONSTRAINT "browser_speaker_observation_sessions_participant_count_check" CHECK ("browser_speaker_observation_sessions"."last_participant_count" is null or "browser_speaker_observation_sessions"."last_participant_count" between 0 and 500),
	CONSTRAINT "browser_speaker_observation_sessions_time_order_check" CHECK ("browser_speaker_observation_sessions"."last_observed_at" >= "browser_speaker_observation_sessions"."started_at"
        and ("browser_speaker_observation_sessions"."ended_at" is null or "browser_speaker_observation_sessions"."ended_at" >= "browser_speaker_observation_sessions"."started_at")
        and "browser_speaker_observation_sessions"."expires_at" > "browser_speaker_observation_sessions"."started_at")
);
--> statement-breakpoint
ALTER TABLE "browser_speaker_observations" ADD COLUMN IF NOT EXISTS "observation_session_id" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observation_sessions_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observation_sessions"
      ADD CONSTRAINT "browser_speaker_observation_sessions_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observation_sessions_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observation_sessions"
      ADD CONSTRAINT "browser_speaker_observation_sessions_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observation_sessions_installation_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observation_sessions"
      ADD CONSTRAINT "browser_speaker_observation_sessions_installation_tenant_fk"
      FOREIGN KEY ("installation_id","organization_id") REFERENCES "public"."browser_companion_installations"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observation_sessions_local_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observation_sessions"
      ADD CONSTRAINT "browser_speaker_observation_sessions_local_meeting_tenant_fk"
      FOREIGN KEY ("local_meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_speaker_observation_sessions_tenant_uidx" ON "browser_speaker_observation_sessions" USING btree ("id","organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observation_sessions_user_active_idx" ON "browser_speaker_observation_sessions" USING btree ("organization_id","user_id","ended_at","last_observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observation_sessions_local_meeting_idx" ON "browser_speaker_observation_sessions" USING btree ("local_meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observation_sessions_expiry_idx" ON "browser_speaker_observation_sessions" USING btree ("expires_at");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_speaker_observations_observation_session_tenant_fk'
  ) THEN
    ALTER TABLE "browser_speaker_observations"
      ADD CONSTRAINT "browser_speaker_observations_observation_session_tenant_fk"
      FOREIGN KEY ("observation_session_id","organization_id") REFERENCES "public"."browser_speaker_observation_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_speaker_observations_observation_session_time_idx" ON "browser_speaker_observations" USING btree ("observation_session_id","observed_at");