CREATE TABLE IF NOT EXISTS "mcp_oauth_grants" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL,
  "client_name" text,
  "scopes" text[] DEFAULT '{}' NOT NULL,
  "granted_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_auth_codes" (
  "id" text PRIMARY KEY NOT NULL,
  "code_hash" text NOT NULL,
  "client_id" text NOT NULL,
  "client_name" text,
  "redirect_uri" text NOT NULL,
  "code_challenge" text NOT NULL,
  "code_challenge_method" text DEFAULT 'S256' NOT NULL,
  "scopes" text[] DEFAULT '{}' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "grant_id" text NOT NULL,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "mcp_oauth_access_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "token_hash" text NOT NULL,
  "scopes" text[] DEFAULT '{}' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "grant_id" text NOT NULL,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE "mcp_oauth_device_codes"
  ADD COLUMN IF NOT EXISTS "client_id" text DEFAULT 'mcp-device-client' NOT NULL;
ALTER TABLE "mcp_oauth_device_codes"
  ADD COLUMN IF NOT EXISTS "grant_id" text;

ALTER TABLE "mcp_oauth_refresh_tokens"
  ADD COLUMN IF NOT EXISTS "client_id" text DEFAULT 'mcp-client' NOT NULL;
ALTER TABLE "mcp_oauth_refresh_tokens"
  ADD COLUMN IF NOT EXISTS "grant_id" text;

ALTER TABLE "mcp_audit_logs"
  ADD COLUMN IF NOT EXISTS "client_id" text;
ALTER TABLE "mcp_audit_logs"
  ADD COLUMN IF NOT EXISTS "scope_set" text[] DEFAULT '{}' NOT NULL;
ALTER TABLE "mcp_audit_logs"
  ADD COLUMN IF NOT EXISTS "auth_flow" text;
ALTER TABLE "mcp_audit_logs"
  ADD COLUMN IF NOT EXISTS "redacted_args_summary" jsonb;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_grants"
  ADD CONSTRAINT "mcp_oauth_grants_organization_id_organization_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_grants"
  ADD CONSTRAINT "mcp_oauth_grants_user_id_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_auth_codes"
  ADD CONSTRAINT "mcp_oauth_auth_codes_grant_id_mcp_oauth_grants_id_fk"
  FOREIGN KEY ("grant_id") REFERENCES "mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_auth_codes"
  ADD CONSTRAINT "mcp_oauth_auth_codes_organization_id_organization_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_auth_codes"
  ADD CONSTRAINT "mcp_oauth_auth_codes_user_id_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_access_tokens"
  ADD CONSTRAINT "mcp_oauth_access_tokens_grant_id_mcp_oauth_grants_id_fk"
  FOREIGN KEY ("grant_id") REFERENCES "mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_access_tokens"
  ADD CONSTRAINT "mcp_oauth_access_tokens_organization_id_organization_id_fk"
  FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_access_tokens"
  ADD CONSTRAINT "mcp_oauth_access_tokens_user_id_user_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_device_codes"
  ADD CONSTRAINT "mcp_oauth_device_codes_grant_id_mcp_oauth_grants_id_fk"
  FOREIGN KEY ("grant_id") REFERENCES "mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "mcp_oauth_refresh_tokens"
  ADD CONSTRAINT "mcp_oauth_refresh_tokens_grant_id_mcp_oauth_grants_id_fk"
  FOREIGN KEY ("grant_id") REFERENCES "mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_grants_id_uidx"
  ON "mcp_oauth_grants" USING btree ("id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_client_idx"
  ON "mcp_oauth_grants" USING btree ("client_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_org_user_client_idx"
  ON "mcp_oauth_grants" USING btree ("organization_id", "user_id", "client_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_revoked_idx"
  ON "mcp_oauth_grants" USING btree ("revoked_at");

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_hash_uidx"
  ON "mcp_oauth_auth_codes" USING btree ("code_hash");
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_expires_idx"
  ON "mcp_oauth_auth_codes" USING btree ("expires_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_consumed_idx"
  ON "mcp_oauth_auth_codes" USING btree ("consumed_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_grant_idx"
  ON "mcp_oauth_auth_codes" USING btree ("grant_id");

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_hash_uidx"
  ON "mcp_oauth_access_tokens" USING btree ("token_hash");
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_org_idx"
  ON "mcp_oauth_access_tokens" USING btree ("organization_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_user_idx"
  ON "mcp_oauth_access_tokens" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_expires_idx"
  ON "mcp_oauth_access_tokens" USING btree ("expires_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_revoked_idx"
  ON "mcp_oauth_access_tokens" USING btree ("revoked_at");
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_grant_idx"
  ON "mcp_oauth_access_tokens" USING btree ("grant_id");

CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_client_idx"
  ON "mcp_oauth_device_codes" USING btree ("client_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_grant_idx"
  ON "mcp_oauth_device_codes" USING btree ("grant_id");

CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_client_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("client_id");
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_grant_idx"
  ON "mcp_oauth_refresh_tokens" USING btree ("grant_id");

CREATE INDEX IF NOT EXISTS "mcp_audit_logs_client_idx"
  ON "mcp_audit_logs" USING btree ("client_id");
