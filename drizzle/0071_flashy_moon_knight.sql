CREATE TABLE IF NOT EXISTS "billing_upgrade_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"requester_id" text NOT NULL,
	"cooldown_bucket" timestamp with time zone NOT NULL,
	"target_tier" text NOT NULL,
	"feature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'billing_upgrade_requests_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "billing_upgrade_requests"
      ADD CONSTRAINT "billing_upgrade_requests_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'billing_upgrade_requests_requester_id_user_id_fk'
  ) THEN
    ALTER TABLE "billing_upgrade_requests"
      ADD CONSTRAINT "billing_upgrade_requests_requester_id_user_id_fk"
      FOREIGN KEY ("requester_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "billing_upgrade_requests_org_requester_bucket_uidx" ON "billing_upgrade_requests" USING btree ("organization_id","requester_id","cooldown_bucket");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_upgrade_requests_org_created_at_idx" ON "billing_upgrade_requests" USING btree ("organization_id","created_at");