-- migration-doctor: allow-destructive
-- Safe on existing rows because the stable monotonic flag has a non-null false default.
ALTER TABLE "meeting_capture_sessions" ADD COLUMN IF NOT EXISTS "fatal_observed" boolean DEFAULT false NOT NULL;
