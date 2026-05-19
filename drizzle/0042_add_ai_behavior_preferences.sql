CREATE TABLE IF NOT EXISTS "ai_behavior_preferences" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "proactivity_level" text DEFAULT 'suggest' NOT NULL,
  "response_style" text DEFAULT 'concise' NOT NULL,
  "focus_domains" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ai_behavior_preferences"
    ADD CONSTRAINT "ai_behavior_preferences_user_id_user_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."user"("id")
    ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_behavior_preferences_user_id_uidx"
  ON "ai_behavior_preferences" USING btree ("user_id");
