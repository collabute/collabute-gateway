CREATE TABLE IF NOT EXISTS "push_token" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"platform" text NOT NULL,
	"bundle_id" text NOT NULL,
	"app_version" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'push_token_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "push_token"
      ADD CONSTRAINT "push_token_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_token_token_idx" ON "push_token" USING btree ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_token_user_idx" ON "push_token" USING btree ("user_id");