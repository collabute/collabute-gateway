CREATE TABLE IF NOT EXISTS "mobile_auth_exchange_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_challenge_method" text DEFAULT 'S256' NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"user_payload" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mobile_auth_exchange_codes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mobile_auth_exchange_codes"
      ADD CONSTRAINT "mobile_auth_exchange_codes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mobile_auth_exchange_codes_hash_idx" ON "mobile_auth_exchange_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mobile_auth_exchange_codes_expires_idx" ON "mobile_auth_exchange_codes" USING btree ("expires_at");