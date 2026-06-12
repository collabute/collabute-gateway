CREATE TABLE IF NOT EXISTS "morning_briefings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"profile" text DEFAULT 'pm' NOT NULL,
	"local_date" text NOT NULL,
	"timezone" text NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active_blocker_count" integer DEFAULT 0 NOT NULL,
	"pending_decision" jsonb,
	"generated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'morning_briefings_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "morning_briefings"
      ADD CONSTRAINT "morning_briefings_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'morning_briefings_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "morning_briefings"
      ADD CONSTRAINT "morning_briefings_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "morning_briefings_org_user_date_profile_uidx" ON "morning_briefings" USING btree ("organization_id","user_id","local_date","profile");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_user_date_idx" ON "morning_briefings" USING btree ("user_id","local_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_profile_date_idx" ON "morning_briefings" USING btree ("profile","local_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_expires_at_idx" ON "morning_briefings" USING btree ("expires_at");
