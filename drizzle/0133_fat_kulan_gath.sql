CREATE TABLE IF NOT EXISTS "agent_sandboxes" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"provider" text DEFAULT 'boat' NOT NULL,
	"status" text DEFAULT 'connecting' NOT NULL,
	"connect_sandbox_id" text,
	"snapshot_name" text,
	"snapshot_saved_at" timestamp with time zone,
	"sites" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"image_version" integer DEFAULT 1 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_sandboxes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_sandboxes"
      ADD CONSTRAINT "agent_sandboxes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_sandboxes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_sandboxes"
      ADD CONSTRAINT "agent_sandboxes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_sandboxes_user_idx" ON "agent_sandboxes" USING btree ("user_id");