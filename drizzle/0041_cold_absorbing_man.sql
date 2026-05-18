CREATE TABLE IF NOT EXISTS "behavior_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"category" text NOT NULL,
	"event_type" text NOT NULL,
	"source" text DEFAULT 'desktop' NOT NULL,
	"surface" text,
	"target_type" text,
	"target_id" text,
	"session_id" text,
	"metadata" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'behavior_events_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "behavior_events"
      ADD CONSTRAINT "behavior_events_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'behavior_events_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "behavior_events"
      ADD CONSTRAINT "behavior_events_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "behavior_events_user_occurred_at_idx" ON "behavior_events" USING btree ("user_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "behavior_events_org_category_occurred_at_idx" ON "behavior_events" USING btree ("organization_id","category","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "behavior_events_session_idx" ON "behavior_events" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "behavior_events_target_idx" ON "behavior_events" USING btree ("target_type","target_id");
