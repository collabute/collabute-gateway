-- migration-doctor: allow-destructive
ALTER TABLE "morning_briefings" ADD COLUMN IF NOT EXISTS "profile" text DEFAULT 'pm' NOT NULL;
--> statement-breakpoint
UPDATE "morning_briefings" SET "profile" = 'pm' WHERE "profile" IS NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "morning_briefings_org_user_date_uidx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "morning_briefings_org_user_date_profile_uidx" ON "morning_briefings" USING btree ("organization_id","user_id","local_date","profile");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "morning_briefings_profile_date_idx" ON "morning_briefings" USING btree ("profile","local_date");
