CREATE TABLE IF NOT EXISTS "mcp_oauth_device_codes" (
  "id" text PRIMARY KEY NOT NULL,
  "device_code_hash" text NOT NULL,
  "user_code" text NOT NULL,
  "client_name" text,
  "requested_scopes" text[] DEFAULT '{}' NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "approved_at" timestamp with time zone,
  "consumed_at" timestamp with time zone,
  "organization_id" text,
  "user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_refresh_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "token_hash" text NOT NULL,
  "client_name" text,
  "scopes" text[] DEFAULT '{}' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_device_codes"
  ADD CONSTRAINT "mcp_oauth_device_codes_organization_id_organization_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_device_codes"
  ADD CONSTRAINT "mcp_oauth_device_codes_user_id_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_refresh_tokens"
  ADD CONSTRAINT "mcp_oauth_refresh_tokens_organization_id_organization_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_refresh_tokens"
  ADD CONSTRAINT "mcp_oauth_refresh_tokens_user_id_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_hash_uidx"
  ON "mcp_oauth_device_codes" USING btree ("device_code_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_user_code_uidx"
  ON "mcp_oauth_device_codes" USING btree ("user_code");
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_status_idx"
  ON "mcp_oauth_device_codes" USING btree ("status");
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_expires_idx"
  ON "mcp_oauth_device_codes" USING btree ("expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_hash_uidx"
  ON "mcp_oauth_refresh_tokens" USING btree ("token_hash");
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_org_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("organization_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_user_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_expires_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("expires_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_revoked_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("revoked_at");
