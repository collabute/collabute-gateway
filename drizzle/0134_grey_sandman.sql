CREATE TABLE IF NOT EXISTS "remote_mcp_client_registrations" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"issuer" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"client_id" text NOT NULL,
	"registration_encrypted" text NOT NULL,
	"client_secret_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mcp_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"server_url" text NOT NULL,
	"client_registration_encrypted" text NOT NULL,
	"oauth_metadata" jsonb NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"refresh_token_encrypted" text,
	"token_type" text DEFAULT 'Bearer' NOT NULL,
	"expires_at" timestamp with time zone,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"account_label" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"revision" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mcp_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"client_registration_encrypted" text NOT NULL,
	"code_verifier_encrypted" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"resource" text NOT NULL,
	"oauth_metadata" jsonb NOT NULL,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_mcp_oauth_states_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_mcp_pending_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"claim_code_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"server_url" text NOT NULL,
	"client_registration_encrypted" text NOT NULL,
	"oauth_metadata" jsonb NOT NULL,
	"access_token_encrypted" text NOT NULL,
	"refresh_token_encrypted" text,
	"token_type" text DEFAULT 'Bearer' NOT NULL,
	"token_expires_at" timestamp with time zone,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"account_label" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_mcp_pending_connections_claim_code_hash_unique" UNIQUE("claim_code_hash")
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_mcp_connections_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_mcp_connections"
      ADD CONSTRAINT "user_mcp_connections_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_mcp_oauth_states_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_mcp_oauth_states"
      ADD CONSTRAINT "user_mcp_oauth_states_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_mcp_pending_connections_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_mcp_pending_connections"
      ADD CONSTRAINT "user_mcp_pending_connections_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "remote_mcp_client_registrations_provider_uidx" ON "remote_mcp_client_registrations" USING btree ("provider","issuer","redirect_uri");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_mcp_connections_user_provider_uidx" ON "user_mcp_connections" USING btree ("user_id","provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_mcp_oauth_states_user_created_idx" ON "user_mcp_oauth_states" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_mcp_pending_connections_user_expires_idx" ON "user_mcp_pending_connections" USING btree ("user_id","expires_at");