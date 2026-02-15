-- Add audit fields to organization_activity_log table
ALTER TABLE "organization_activity_log"
ADD COLUMN IF NOT EXISTS "ip_address" text,
ADD COLUMN IF NOT EXISTS "user_agent" text;

-- Remove denormalized fields that weren't being populated
ALTER TABLE "organization_activity_log"
DROP COLUMN IF EXISTS "actor_name",
DROP COLUMN IF EXISTS "actor_email";

-- Create index on ip_address for security audit queries
CREATE INDEX IF NOT EXISTS "activity_log_ip_address_idx" ON "organization_activity_log" ("ip_address");

-- Backfill existing records with NULL values (already default)
-- No action needed as new columns default to NULL
