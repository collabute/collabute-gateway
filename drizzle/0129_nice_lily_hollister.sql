CREATE TABLE IF NOT EXISTS "booking_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"state_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"code_verifier_encrypted" text,
	"redirect_uri" text NOT NULL,
	"return_to" text NOT NULL,
	"return_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_oauth_states_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "booking_provider_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"provider" text NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"refresh_token_encrypted" text,
	"expires_at" timestamp with time zone,
	"scopes" text DEFAULT '' NOT NULL,
	"external_user_id" text NOT NULL,
	"external_organization_id" text,
	"email" text,
	"display_name" text,
	"plan_tier" text,
	"webhook_subscription_id" text,
	"webhook_secret_encrypted" text,
	"webhook_status" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_provider_connections_user_provider_unique" UNIQUE("user_id","provider")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "caldav_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"server_preset" text DEFAULT 'generic' NOT NULL,
	"server_url" text NOT NULL,
	"principal_url" text,
	"calendar_home_url" text,
	"username" text NOT NULL,
	"password_encrypted" text NOT NULL,
	"email" text,
	"display_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "caldav_accounts_user_server_username_unique" UNIQUE("user_id","server_url","username")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "caldav_calendars" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"url" text NOT NULL,
	"display_name" text,
	"color" text,
	"timezone" text,
	"read_only" boolean DEFAULT false NOT NULL,
	"sync_enabled" boolean DEFAULT true NOT NULL,
	"is_default_for_writes" boolean DEFAULT false NOT NULL,
	"sync_token" text,
	"ctag" text,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "caldav_calendars_account_url_unique" UNIQUE("account_id","url")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_booking_id" text NOT NULL,
	"external_event_type_id" text,
	"event_type_name" text,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"meeting_url" text,
	"location" text,
	"invitees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"form_answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cancel_url" text,
	"reschedule_url" text,
	"cancel_reason" text,
	"rescheduled_from_booking_id" text,
	"external_calendar_event_id" text,
	"matched_calendar_event_id" text,
	"fallback_calendar_event_id" text,
	"provider_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_bookings_user_provider_booking_unique" UNIQUE("user_id","provider","external_booking_id")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'booking_oauth_states_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "booking_oauth_states"
      ADD CONSTRAINT "booking_oauth_states_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'booking_oauth_states_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "booking_oauth_states"
      ADD CONSTRAINT "booking_oauth_states_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'booking_provider_connections_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "booking_provider_connections"
      ADD CONSTRAINT "booking_provider_connections_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'booking_provider_connections_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "booking_provider_connections"
      ADD CONSTRAINT "booking_provider_connections_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'caldav_accounts_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "caldav_accounts"
      ADD CONSTRAINT "caldav_accounts_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'caldav_accounts_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "caldav_accounts"
      ADD CONSTRAINT "caldav_accounts_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'caldav_calendars_account_id_caldav_accounts_id_fk'
  ) THEN
    ALTER TABLE "caldav_calendars"
      ADD CONSTRAINT "caldav_calendars_account_id_caldav_accounts_id_fk"
      FOREIGN KEY ("account_id") REFERENCES "public"."caldav_accounts"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'caldav_calendars_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "caldav_calendars"
      ADD CONSTRAINT "caldav_calendars_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_bookings_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "calendar_bookings"
      ADD CONSTRAINT "calendar_bookings_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_bookings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "calendar_bookings"
      ADD CONSTRAINT "calendar_bookings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_bookings_connection_id_booking_provider_connections_id_fk'
  ) THEN
    ALTER TABLE "calendar_bookings"
      ADD CONSTRAINT "calendar_bookings_connection_id_booking_provider_connections_id_fk"
      FOREIGN KEY ("connection_id") REFERENCES "public"."booking_provider_connections"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_bookings_matched_calendar_event_id_calendar_events_id_fk'
  ) THEN
    ALTER TABLE "calendar_bookings"
      ADD CONSTRAINT "calendar_bookings_matched_calendar_event_id_calendar_events_id_fk"
      FOREIGN KEY ("matched_calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'calendar_bookings_fallback_calendar_event_id_calendar_events_id_fk'
  ) THEN
    ALTER TABLE "calendar_bookings"
      ADD CONSTRAINT "calendar_bookings_fallback_calendar_event_id_calendar_events_id_fk"
      FOREIGN KEY ("fallback_calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_oauth_states_user_created_idx" ON "booking_oauth_states" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_provider_connections_provider_webhook_idx" ON "booking_provider_connections" USING btree ("provider","webhook_subscription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "caldav_accounts_user_id_idx" ON "caldav_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "caldav_calendars_user_id_idx" ON "caldav_calendars" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "caldav_calendars_user_default_write_uidx" ON "caldav_calendars" USING btree ("user_id") WHERE "caldav_calendars"."is_default_for_writes" = true;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_bookings_user_start_idx" ON "calendar_bookings" USING btree ("user_id","start_time");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_bookings_matched_event_idx" ON "calendar_bookings" USING btree ("matched_calendar_event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_bookings_unmatched_idx" ON "calendar_bookings" USING btree ("user_id","start_time") WHERE "calendar_bookings"."matched_calendar_event_id" is null;