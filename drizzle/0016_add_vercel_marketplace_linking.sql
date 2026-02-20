CREATE TABLE IF NOT EXISTS "vercel_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"configuration_id" text NOT NULL,
	"team_id" text,
	"source" text,
	"installed_by" text,
	"installed_at" timestamp DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vercel_pending_links" (
	"id" text PRIMARY KEY NOT NULL,
	"configuration_id" text,
	"team_id" text,
	"source" text,
	"next_url" text,
	"encrypted_payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"claimed_by" text,
	"claimed_organization_id" text,
	"claimed_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_installations_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "vercel_installations"
      ADD CONSTRAINT "vercel_installations_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_installations_installed_by_user_id_fk'
  ) THEN
    ALTER TABLE "vercel_installations"
      ADD CONSTRAINT "vercel_installations_installed_by_user_id_fk"
      FOREIGN KEY ("installed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_pending_links_claimed_by_user_id_fk'
  ) THEN
    ALTER TABLE "vercel_pending_links"
      ADD CONSTRAINT "vercel_pending_links_claimed_by_user_id_fk"
      FOREIGN KEY ("claimed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'vercel_pending_links_claimed_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "vercel_pending_links"
      ADD CONSTRAINT "vercel_pending_links_claimed_organization_id_organization_id_fk"
      FOREIGN KEY ("claimed_organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vercel_installations_configuration_id_uidx" ON "vercel_installations" USING btree ("configuration_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_installations_org_configuration_idx" ON "vercel_installations" USING btree ("organization_id","configuration_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_installations_org_idx" ON "vercel_installations" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_pending_links_status_expires_idx" ON "vercel_pending_links" USING btree ("status","expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vercel_pending_links_configuration_idx" ON "vercel_pending_links" USING btree ("configuration_id");
