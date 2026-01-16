-- Add createdBy column to track who created/started each meeting
ALTER TABLE "meetings" ADD COLUMN "created_by" text;

-- Add index for querying meetings by creator
CREATE INDEX IF NOT EXISTS "meetings_created_by_idx" ON "meetings" ("created_by");
