CREATE TABLE IF NOT EXISTS "notification_digest_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"category" text NOT NULL,
	"type" "UserNotificationType" NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"source_type" "NotificationSourceType",
	"source_id" text,
	"action_url" text,
	"metadata" jsonb,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notification_preferences" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"delivery_mode" text DEFAULT 'IMMEDIATE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_notifications" ADD COLUMN IF NOT EXISTS "category" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'notification_digest_queue_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "notification_digest_queue"
      ADD CONSTRAINT "notification_digest_queue_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'notification_digest_queue_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "notification_digest_queue"
      ADD CONSTRAINT "notification_digest_queue_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'notification_preferences_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "notification_preferences"
      ADD CONSTRAINT "notification_preferences_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_digest_queue_pending_idx" ON "notification_digest_queue" USING btree ("user_id","category","delivered_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_digest_queue_queued_at_idx" ON "notification_digest_queue" USING btree ("queued_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_user_category_uidx" ON "notification_preferences" USING btree ("user_id","category");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_preferences_user_id_idx" ON "notification_preferences" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_notifications_category_idx" ON "user_notifications" USING btree ("category");