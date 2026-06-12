CREATE TABLE IF NOT EXISTS "proactive_decks" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"profile" text NOT NULL,
	"local_date" text NOT NULL,
	"timezone" text NOT NULL,
	"slot" text NOT NULL,
	"source_hash" text NOT NULL,
	"featured_card" jsonb,
	"cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"project_task_cards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'proactive_decks_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "proactive_decks"
      ADD CONSTRAINT "proactive_decks_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'proactive_decks_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "proactive_decks"
      ADD CONSTRAINT "proactive_decks_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "proactive_decks_org_user_profile_date_slot_uidx" ON "proactive_decks" USING btree ("organization_id","user_id","profile","local_date","slot");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_user_date_idx" ON "proactive_decks" USING btree ("user_id","local_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_profile_slot_date_idx" ON "proactive_decks" USING btree ("profile","slot","local_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "proactive_decks_expires_at_idx" ON "proactive_decks" USING btree ("expires_at");
