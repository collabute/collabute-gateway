CREATE TABLE IF NOT EXISTS "granola_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"key_last_four" text NOT NULL,
	"validated_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "granola_import_items" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"content" text,
	"metadata" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "granola_import_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"list_cursor" text,
	"list_exhausted" boolean DEFAULT false NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"imported" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'granola_connections_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "granola_connections"
      ADD CONSTRAINT "granola_connections_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'granola_connections_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "granola_connections"
      ADD CONSTRAINT "granola_connections_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'granola_import_items_job_id_granola_import_jobs_id_fk'
  ) THEN
    ALTER TABLE "granola_import_items"
      ADD CONSTRAINT "granola_import_items_job_id_granola_import_jobs_id_fk"
      FOREIGN KEY ("job_id") REFERENCES "public"."granola_import_jobs"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'granola_import_jobs_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "granola_import_jobs"
      ADD CONSTRAINT "granola_import_jobs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'granola_import_jobs_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "granola_import_jobs"
      ADD CONSTRAINT "granola_import_jobs_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "granola_connections_org_user_uidx" ON "granola_connections" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "granola_import_items_job_external_uidx" ON "granola_import_items" USING btree ("job_id","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "granola_import_items_job_status_idx" ON "granola_import_items" USING btree ("job_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "granola_import_jobs_org_user_idx" ON "granola_import_jobs" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "granola_import_jobs_status_idx" ON "granola_import_jobs" USING btree ("status");