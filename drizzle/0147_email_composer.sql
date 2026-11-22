CREATE TABLE IF NOT EXISTS "email_automation_events" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" text,
	"email" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_automation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"automation_id" text NOT NULL,
	"event_id" text,
	"user_id" text,
	"email" text NOT NULL,
	"first_name" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"reason" text,
	"send_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"ses_message_id" text,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_automations" (
	"id" text PRIMARY KEY NOT NULL,
	"preset_key" text,
	"name" text NOT NULL,
	"description" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp with time zone,
	"trigger_event" text NOT NULL,
	"delay_minutes" integer DEFAULT 0 NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"exit_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"frequency" text DEFAULT 'once' NOT NULL,
	"kind" text DEFAULT 'marketing' NOT NULL,
	"format" text DEFAULT 'mjml' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"preheader" text,
	"mjml" text,
	"html" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"from_name" text DEFAULT 'Collabute' NOT NULL,
	"reply_to" text DEFAULT 'behrooz@collabute.com' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_campaign_recipients" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"first_name" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"ses_message_id" text,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"template_id" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"format" text DEFAULT 'mjml' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"preheader" text,
	"mjml" text,
	"html" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"from_name" text DEFAULT 'Collabute' NOT NULL,
	"reply_to" text DEFAULT 'behrooz@collabute.com' NOT NULL,
	"audience" jsonb DEFAULT '{"kind":"all"}'::jsonb NOT NULL,
	"campaign_tag" text NOT NULL,
	"content_hash" text,
	"total_count" integer DEFAULT 0 NOT NULL,
	"test_sent_at" timestamp with time zone,
	"queued_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_runner_leases" (
	"name" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" text DEFAULT 'custom' NOT NULL,
	"format" text DEFAULT 'mjml' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"preheader" text,
	"mjml" text,
	"html" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_automation_events_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "email_automation_events"
      ADD CONSTRAINT "email_automation_events_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_automation_runs_automation_id_email_automations_id_fk'
  ) THEN
    ALTER TABLE "email_automation_runs"
      ADD CONSTRAINT "email_automation_runs_automation_id_email_automations_id_fk"
      FOREIGN KEY ("automation_id") REFERENCES "public"."email_automations"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_automation_runs_event_id_email_automation_events_id_fk'
  ) THEN
    ALTER TABLE "email_automation_runs"
      ADD CONSTRAINT "email_automation_runs_event_id_email_automation_events_id_fk"
      FOREIGN KEY ("event_id") REFERENCES "public"."email_automation_events"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_automation_runs_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "email_automation_runs"
      ADD CONSTRAINT "email_automation_runs_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_campaign_recipients_campaign_id_email_campaigns_id_fk'
  ) THEN
    ALTER TABLE "email_campaign_recipients"
      ADD CONSTRAINT "email_campaign_recipients_campaign_id_email_campaigns_id_fk"
      FOREIGN KEY ("campaign_id") REFERENCES "public"."email_campaigns"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_campaign_recipients_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "email_campaign_recipients"
      ADD CONSTRAINT "email_campaign_recipients_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_automation_events_dedupe_key_uidx" ON "email_automation_events" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_automation_events_pending_idx" ON "email_automation_events" USING btree ("occurred_at") WHERE "email_automation_events"."processed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_automation_runs_automation_dedupe_uidx" ON "email_automation_runs" USING btree ("automation_id","dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_automation_runs_due_idx" ON "email_automation_runs" USING btree ("status","send_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_automation_runs_automation_status_idx" ON "email_automation_runs" USING btree ("automation_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_automations_preset_key_uidx" ON "email_automations" USING btree ("preset_key") WHERE "email_automations"."preset_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_automations_trigger_idx" ON "email_automations" USING btree ("trigger_event","enabled");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_campaign_recipients_campaign_email_uidx" ON "email_campaign_recipients" USING btree ("campaign_id","email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_campaign_recipients_campaign_status_idx" ON "email_campaign_recipients" USING btree ("campaign_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_campaigns_campaign_tag_uidx" ON "email_campaigns" USING btree ("campaign_tag");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_campaigns_status_idx" ON "email_campaigns" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_templates_updated_at_idx" ON "email_templates" USING btree ("updated_at");