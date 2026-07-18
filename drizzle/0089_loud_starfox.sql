ALTER TABLE "browser_companion_installations" DROP CONSTRAINT IF EXISTS "browser_companion_installations_paired_credential_check";--> statement-breakpoint
ALTER TABLE "browser_companion_installations" ADD CONSTRAINT "browser_companion_installations_paired_credential_check" CHECK (("browser_companion_installations"."revoked_at" is not null and "browser_companion_installations"."credential_sha256" is null) or ("browser_companion_installations"."revoked_at" is null and "browser_companion_installations"."paired_at" is null and "browser_companion_installations"."credential_sha256" is null) or ("browser_companion_installations"."revoked_at" is null and "browser_companion_installations"."paired_at" is not null and "browser_companion_installations"."credential_sha256" is not null));
--> statement-breakpoint
WITH ranked_installations AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "organization_id", "user_id"
      ORDER BY "paired_at" DESC NULLS LAST, "created_at" DESC, "id" DESC
    ) AS row_number
  FROM "browser_companion_installations"
  WHERE "revoked_at" IS NULL
)
UPDATE "browser_companion_installations" AS installation
SET "revoked_at" = NOW(), "credential_sha256" = NULL, "updated_at" = NOW()
FROM ranked_installations
WHERE installation."id" = ranked_installations."id"
  AND ranked_installations.row_number > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_companion_installations_current_user_uidx" ON "browser_companion_installations" USING btree ("organization_id","user_id") WHERE "browser_companion_installations"."revoked_at" is null;
