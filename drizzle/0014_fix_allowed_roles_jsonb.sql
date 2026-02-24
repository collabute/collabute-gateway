-- Fix allowed_roles: migrate from text[] to jsonb
-- Make conversion resilient whether source is text[] or already jsonb.
ALTER TABLE "organization_integration_settings"
  ALTER COLUMN "allowed_roles" TYPE jsonb
  USING COALESCE(
    to_jsonb("allowed_roles"),
    '["member", "admin", "owner"]'::jsonb
  );

ALTER TABLE "organization_integration_settings"
  ALTER COLUMN "allowed_roles" SET DEFAULT '["admin", "owner"]'::jsonb;
