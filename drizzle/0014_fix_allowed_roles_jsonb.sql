-- Fix allowed_roles: migrate from text[] to jsonb
-- UAT can still have a text[] default; drop it before type conversion.
ALTER TABLE "organization_integration_settings"
  ALTER COLUMN "allowed_roles" DROP DEFAULT;

-- Make conversion resilient whether source rows are text[] or already jsonb.
ALTER TABLE "organization_integration_settings"
  ALTER COLUMN "allowed_roles" TYPE jsonb
  USING COALESCE(
    to_jsonb("allowed_roles"),
    '["member", "admin", "owner"]'::jsonb
  );

ALTER TABLE "organization_integration_settings"
  ALTER COLUMN "allowed_roles" SET DEFAULT '["admin", "owner"]'::jsonb;
