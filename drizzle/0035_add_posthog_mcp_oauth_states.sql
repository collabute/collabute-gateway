CREATE TABLE IF NOT EXISTS "posthog_mcp_oauth_states" (
	"id" text PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text,
	"code_verifier_encrypted" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp NOT NULL,
	"consumed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "posthog_mcp_oauth_states_state_hash_unique" UNIQUE("state_hash")
);

DO $$ BEGIN
 ALTER TABLE "posthog_mcp_oauth_states" ADD CONSTRAINT "posthog_mcp_oauth_states_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "posthog_mcp_oauth_states" ADD CONSTRAINT "posthog_mcp_oauth_states_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "posthog_mcp_oauth_states_state_hash_idx" ON "posthog_mcp_oauth_states" USING btree ("state_hash");
CREATE INDEX IF NOT EXISTS "posthog_mcp_oauth_states_org_created_idx" ON "posthog_mcp_oauth_states" USING btree ("organization_id","created_at");
