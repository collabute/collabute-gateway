CREATE TABLE IF NOT EXISTS "meeting_user_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"meeting_id" text NOT NULL,
	"user_id" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_user_notes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_user_notes"
      ADD CONSTRAINT "meeting_user_notes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_user_notes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "meeting_user_notes"
      ADD CONSTRAINT "meeting_user_notes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'meeting_user_notes_meeting_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_user_notes"
      ADD CONSTRAINT "meeting_user_notes_meeting_tenant_fk"
      FOREIGN KEY ("meeting_id","organization_id") REFERENCES "public"."meetings"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meeting_user_notes_meeting_user_uidx" ON "meeting_user_notes" USING btree ("meeting_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_user_notes_org_user_idx" ON "meeting_user_notes" USING btree ("organization_id","user_id");