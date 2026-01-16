-- Add organization_id to calendar_sync_state for WorkOS Pipes token retrieval
ALTER TABLE "calendar_sync_state" ADD COLUMN "organization_id" text;
