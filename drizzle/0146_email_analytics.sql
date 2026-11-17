CREATE TABLE IF NOT EXISTS "email_events" (
	"id" text PRIMARY KEY NOT NULL,
	"message_id" text,
	"ses_message_id" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"recipients" text[] DEFAULT '{}' NOT NULL,
	"link" text,
	"ip_address" text,
	"user_agent" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_message_bodies" (
	"message_id" text PRIMARY KEY NOT NULL,
	"html" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"ses_message_id" text NOT NULL,
	"template" text NOT NULL,
	"subject" text NOT NULL,
	"from_address" text NOT NULL,
	"to_addresses" text[] DEFAULT '{}' NOT NULL,
	"cc_addresses" text[] DEFAULT '{}' NOT NULL,
	"bcc_addresses" text[] DEFAULT '{}' NOT NULL,
	"user_id" text,
	"organization_id" text,
	"tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"last_event_at" timestamp with time zone,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"open_count" integer DEFAULT 0 NOT NULL,
	"first_clicked_at" timestamp with time zone,
	"click_count" integer DEFAULT 0 NOT NULL,
	"bounced_at" timestamp with time zone,
	"bounce_type" text,
	"complained_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_events_message_id_email_messages_id_fk'
  ) THEN
    ALTER TABLE "email_events"
      ADD CONSTRAINT "email_events_message_id_email_messages_id_fk"
      FOREIGN KEY ("message_id") REFERENCES "public"."email_messages"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_message_bodies_message_id_email_messages_id_fk'
  ) THEN
    ALTER TABLE "email_message_bodies"
      ADD CONSTRAINT "email_message_bodies_message_id_email_messages_id_fk"
      FOREIGN KEY ("message_id") REFERENCES "public"."email_messages"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_messages_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "email_messages"
      ADD CONSTRAINT "email_messages_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_messages_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "email_messages"
      ADD CONSTRAINT "email_messages_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_events_dedupe_key_uidx" ON "email_events" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_events_message_id_occurred_at_idx" ON "email_events" USING btree ("message_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_events_orphan_ses_message_id_idx" ON "email_events" USING btree ("ses_message_id") WHERE "email_events"."message_id" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_message_bodies_expires_at_idx" ON "email_message_bodies" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_messages_ses_message_id_uidx" ON "email_messages" USING btree ("ses_message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_sent_at_idx" ON "email_messages" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_template_sent_at_idx" ON "email_messages" USING btree ("template","sent_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_status_idx" ON "email_messages" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_user_id_idx" ON "email_messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_to_addresses_idx" ON "email_messages" USING gin ("to_addresses");