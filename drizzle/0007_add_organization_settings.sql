-- Organization Settings Table
CREATE TABLE IF NOT EXISTS "organization_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" text NOT NULL UNIQUE,
  "display_name" text,
  "timezone" text DEFAULT 'UTC',
  "allow_member_invites" boolean DEFAULT false NOT NULL,
  "require_admin_approval" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- Organization Integration Settings Table
CREATE TABLE IF NOT EXISTS "organization_integration_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" text NOT NULL,
  "integration_type" text NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "allowed_roles" text[] DEFAULT '{"member", "admin", "owner"}',
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "installed_by" text,
  "installed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE("organization_id", "integration_type")
);

-- Organization Activity Log Table
CREATE TABLE IF NOT EXISTS "organization_activity_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" text NOT NULL,
  "actor_id" text,
  "actor_name" text,
  "actor_email" text,
  "action" text NOT NULL,
  "resource_type" text NOT NULL,
  "resource_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS "org_settings_org_id_idx" ON "organization_settings" ("organization_id");
CREATE INDEX IF NOT EXISTS "org_integration_settings_org_id_idx" ON "organization_integration_settings" ("organization_id");
CREATE INDEX IF NOT EXISTS "org_integration_settings_type_idx" ON "organization_integration_settings" ("integration_type");
CREATE INDEX IF NOT EXISTS "org_activity_log_org_id_idx" ON "organization_activity_log" ("organization_id");
CREATE INDEX IF NOT EXISTS "org_activity_log_created_at_idx" ON "organization_activity_log" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "org_activity_log_resource_type_idx" ON "organization_activity_log" ("resource_type");

-- Backfill: Create org settings for existing organizations (idempotent)
INSERT INTO "organization_settings" ("id", "organization_id", "display_name")
SELECT gen_random_uuid(), o."id", NULL
FROM "organization" o
WHERE NOT EXISTS (
  SELECT 1 FROM "organization_settings" os WHERE os."organization_id" = o."id"
);
