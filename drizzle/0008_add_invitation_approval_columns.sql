-- Add approval metadata columns to invitation table
ALTER TABLE "invitation" ADD COLUMN IF NOT EXISTS "approved_by" text;
ALTER TABLE "invitation" ADD COLUMN IF NOT EXISTS "approved_at" timestamp;
