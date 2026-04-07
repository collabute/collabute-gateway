ALTER TABLE "slack_workspaces" ADD COLUMN IF NOT EXISTS "granted_bot_scopes" text[],
  ADD COLUMN "can_read_public_channels" boolean,
  ADD COLUMN "can_read_private_channels" boolean,
  ADD COLUMN "capabilities_synced_at" timestamp with time zone;
