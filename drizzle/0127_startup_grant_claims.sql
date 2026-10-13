ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "promotion_code_id" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "promotion_code" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "claim_token_hash" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "claimed_organization_id" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "claimed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'startup_grant_applications_claimed_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "startup_grant_applications"
      ADD CONSTRAINT "startup_grant_applications_claimed_organization_id_organization_id_fk"
      FOREIGN KEY ("claimed_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "startup_grant_applications_claimed_org_idx" ON "startup_grant_applications" USING btree ("claimed_organization_id");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'startup_grant_applications_claim_token_hash_unique'
  ) THEN
    ALTER TABLE "startup_grant_applications"
      ADD CONSTRAINT "startup_grant_applications_claim_token_hash_unique" UNIQUE("claim_token_hash");
  END IF;
END $$;