CREATE TABLE IF NOT EXISTS "microsoft_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"code_verifier_encrypted" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"return_to" text NOT NULL,
	"return_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "microsoft_oauth_states_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'microsoft_oauth_states_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "microsoft_oauth_states"
      ADD CONSTRAINT "microsoft_oauth_states_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'microsoft_oauth_states_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "microsoft_oauth_states"
      ADD CONSTRAINT "microsoft_oauth_states_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "microsoft_oauth_states_state_hash_idx" ON "microsoft_oauth_states" USING btree ("state_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "microsoft_oauth_states_user_created_idx" ON "microsoft_oauth_states" USING btree ("user_id","created_at");
