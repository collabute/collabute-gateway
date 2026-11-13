CREATE TABLE IF NOT EXISTS "appsumo_license_events" (
	"id" text PRIMARY KEY NOT NULL,
	"license_key" text NOT NULL,
	"event" text NOT NULL,
	"test" boolean DEFAULT false NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "appsumo_licenses" (
	"id" text PRIMARY KEY NOT NULL,
	"license_key" text NOT NULL,
	"prev_license_key" text,
	"parent_license_key" text,
	"tier" integer,
	"status" text DEFAULT 'inactive' NOT NULL,
	"user_id" text,
	"organization_id" text,
	"activated_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"linked_at" timestamp with time zone,
	"claim_token_hash" text,
	"claim_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appsumo_licenses_license_key_unique" UNIQUE("license_key")
);
--> statement-breakpoint
ALTER TABLE "user_billing" ADD COLUMN IF NOT EXISTS "lifetime_tier" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'appsumo_licenses_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "appsumo_licenses"
      ADD CONSTRAINT "appsumo_licenses_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'appsumo_licenses_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "appsumo_licenses"
      ADD CONSTRAINT "appsumo_licenses_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "appsumo_license_events_license_key_idx" ON "appsumo_license_events" USING btree ("license_key","received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "appsumo_licenses_user_idx" ON "appsumo_licenses" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "appsumo_licenses_prev_license_key_idx" ON "appsumo_licenses" USING btree ("prev_license_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "appsumo_licenses_claim_token_hash_idx" ON "appsumo_licenses" USING btree ("claim_token_hash");