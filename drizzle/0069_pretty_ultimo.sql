CREATE TYPE "public"."imessage_agent_connection_status" AS ENUM('connected', 'pending', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."imessage_agent_message_direction" AS ENUM('inbound', 'outbound');--> statement-breakpoint
CREATE TYPE "public"."imessage_agent_message_status" AS ENUM('received', 'queued', 'sent', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."imessage_agent_tone" AS ENUM('funny', 'balanced', 'concise');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imessage_agent_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"phone_number_encrypted" text,
	"phone_number_hash" text,
	"phone_last4" text,
	"photon_space_id" text,
	"verification_code_hash" text,
	"verification_expires_at" timestamp with time zone,
	"status" "imessage_agent_connection_status" DEFAULT 'pending' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"opted_in_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"last_outbound_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imessage_agent_connections_org_user_unique" UNIQUE("organization_id","user_id"),
	CONSTRAINT "imessage_agent_connections_photon_space_id_unique" UNIQUE("photon_space_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imessage_agent_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text,
	"connection_id" text,
	"photon_message_id" text,
	"photon_space_id" text,
	"direction" "imessage_agent_message_direction" NOT NULL,
	"body_preview" text,
	"status" "imessage_agent_message_status" NOT NULL,
	"linked_meeting_id" text,
	"backend_conversation_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imessage_agent_messages_photon_message_unique" UNIQUE("photon_space_id","photon_message_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "imessage_agent_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"meeting_prep_enabled" boolean DEFAULT true NOT NULL,
	"follow_ups_enabled" boolean DEFAULT true NOT NULL,
	"post_meeting_announcements_enabled" boolean DEFAULT true NOT NULL,
	"quiet_hours_enabled" boolean DEFAULT false NOT NULL,
	"quiet_hours_start" text,
	"quiet_hours_end" text,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"tone" "imessage_agent_tone" DEFAULT 'funny' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imessage_agent_settings_org_user_unique" UNIQUE("organization_id","user_id")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_connections_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_connections"
      ADD CONSTRAINT "imessage_agent_connections_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_connections_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_connections"
      ADD CONSTRAINT "imessage_agent_connections_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_messages_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_messages"
      ADD CONSTRAINT "imessage_agent_messages_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_messages_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_messages"
      ADD CONSTRAINT "imessage_agent_messages_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_messages_connection_id_imessage_agent_connections_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_messages"
      ADD CONSTRAINT "imessage_agent_messages_connection_id_imessage_agent_connections_id_fk"
      FOREIGN KEY ("connection_id") REFERENCES "public"."imessage_agent_connections"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_messages_linked_meeting_id_meetings_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_messages"
      ADD CONSTRAINT "imessage_agent_messages_linked_meeting_id_meetings_id_fk"
      FOREIGN KEY ("linked_meeting_id") REFERENCES "public"."meetings"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_settings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_settings"
      ADD CONSTRAINT "imessage_agent_settings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'imessage_agent_settings_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "imessage_agent_settings"
      ADD CONSTRAINT "imessage_agent_settings_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_connections_org_user_status_idx" ON "imessage_agent_connections" USING btree ("organization_id","user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_connections_org_enabled_idx" ON "imessage_agent_connections" USING btree ("organization_id","enabled");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_connections_phone_hash_idx" ON "imessage_agent_connections" USING btree ("phone_number_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_connections_verification_expires_idx" ON "imessage_agent_connections" USING btree ("verification_expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_org_created_idx" ON "imessage_agent_messages" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_connection_created_idx" ON "imessage_agent_messages" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_user_created_idx" ON "imessage_agent_messages" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_photon_space_idx" ON "imessage_agent_messages" USING btree ("photon_space_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_linked_meeting_idx" ON "imessage_agent_messages" USING btree ("linked_meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_messages_backend_conversation_idx" ON "imessage_agent_messages" USING btree ("backend_conversation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "imessage_agent_settings_org_user_idx" ON "imessage_agent_settings" USING btree ("organization_id","user_id");
