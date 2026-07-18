ALTER TYPE "public"."MeetingCaptureSurface" ADD VALUE 'BROWSER_EXTENSION' BEFORE 'AUTOMATION';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "browser_companion_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"membership_id" text NOT NULL,
	"credential_sha256" text,
	"extension_version" text,
	"paired_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_companion_installations_credential_hash_check" CHECK ("browser_companion_installations"."credential_sha256" is null or "browser_companion_installations"."credential_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "browser_companion_installations_paired_credential_check" CHECK (("browser_companion_installations"."paired_at" is null and "browser_companion_installations"."credential_sha256" is null) or ("browser_companion_installations"."paired_at" is not null and "browser_companion_installations"."credential_sha256" is not null)),
	CONSTRAINT "browser_companion_installations_version_check" CHECK ("browser_companion_installations"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "browser_companion_pairings" (
	"id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"code_sha256" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_companion_pairings_code_hash_check" CHECK ("browser_companion_pairings"."code_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "browser_companion_pairings_expiry_check" CHECK ("browser_companion_pairings"."expires_at" > "browser_companion_pairings"."created_at")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_companion_installations_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "browser_companion_installations"
      ADD CONSTRAINT "browser_companion_installations_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_companion_installations_id_org_uidx" ON "browser_companion_installations" USING btree ("id","organization_id");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_companion_installations_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "browser_companion_installations"
      ADD CONSTRAINT "browser_companion_installations_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_companion_installations_membership_tenant_fk'
  ) THEN
    ALTER TABLE "browser_companion_installations"
      ADD CONSTRAINT "browser_companion_installations_membership_tenant_fk"
      FOREIGN KEY ("membership_id","organization_id","user_id") REFERENCES "public"."member"("id","organization_id","user_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'browser_companion_pairings_installation_tenant_fk'
  ) THEN
    ALTER TABLE "browser_companion_pairings"
      ADD CONSTRAINT "browser_companion_pairings_installation_tenant_fk"
      FOREIGN KEY ("installation_id","organization_id") REFERENCES "public"."browser_companion_installations"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_companion_installations_credential_uidx" ON "browser_companion_installations" USING btree ("credential_sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_companion_installations_org_user_idx" ON "browser_companion_installations" USING btree ("organization_id","user_id","revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "browser_companion_pairings_code_uidx" ON "browser_companion_pairings" USING btree ("code_sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "browser_companion_pairings_expiry_idx" ON "browser_companion_pairings" USING btree ("expires_at","consumed_at");
