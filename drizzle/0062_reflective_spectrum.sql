CREATE TYPE "public"."EmailLogStatus" AS ENUM('PENDING', 'SENT', 'FAILED');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_log" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"dedupe_key" text NOT NULL,
	"notification_type" "UserNotificationType",
	"category" text,
	"resend_message_id" text,
	"status" "EmailLogStatus" DEFAULT 'PENDING' NOT NULL,
	"error" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_log_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "email_log"
      ADD CONSTRAINT "email_log_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'email_log_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "email_log"
      ADD CONSTRAINT "email_log_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_log_dedupe_key_uidx" ON "email_log" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_log_user_id_idx" ON "email_log" USING btree ("user_id");