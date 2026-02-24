CREATE TABLE IF NOT EXISTS "agent_access_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_write_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"action_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"rejected_by" text,
	"rejected_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"method" text NOT NULL,
	"tool_name" text,
	"client_id" text,
	"scope_set" text[] DEFAULT '{}' NOT NULL,
	"auth_flow" text,
	"redacted_args_summary" jsonb,
	"status" text NOT NULL,
	"error_code" text,
	"latency_ms" integer NOT NULL,
	"result_size_bytes" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_device_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code_hash" text NOT NULL,
	"user_code" text NOT NULL,
	"client_id" text DEFAULT 'mcp-device-client' NOT NULL,
	"client_name" text,
	"requested_scopes" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"grant_id" text,
	"organization_id" text,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_oauth_refresh_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"client_id" text DEFAULT 'mcp-client' NOT NULL,
	"client_name" text,
	"scopes" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"grant_id" text,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_access_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_access_tokens"
      ADD CONSTRAINT "agent_access_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_access_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_access_tokens"
      ADD CONSTRAINT "agent_access_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_approved_by_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_approved_by_user_id_fk"
      FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_rejected_by_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_rejected_by_user_id_fk"
      FOREIGN KEY ("rejected_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'agent_write_proposals_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "agent_write_proposals"
      ADD CONSTRAINT "agent_write_proposals_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_audit_logs_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_audit_logs"
      ADD CONSTRAINT "mcp_audit_logs_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_audit_logs_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_audit_logs"
      ADD CONSTRAINT "mcp_audit_logs_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_access_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_access_tokens"
      ADD CONSTRAINT "mcp_oauth_access_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_auth_codes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_auth_codes"
      ADD CONSTRAINT "mcp_oauth_auth_codes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_device_codes_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_device_codes"
      ADD CONSTRAINT "mcp_oauth_device_codes_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_grants_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_grants"
      ADD CONSTRAINT "mcp_oauth_grants_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_grants_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_grants"
      ADD CONSTRAINT "mcp_oauth_grants_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_grant_id_mcp_oauth_grants_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_grant_id_mcp_oauth_grants_id_fk"
      FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'mcp_oauth_refresh_tokens_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "mcp_oauth_refresh_tokens"
      ADD CONSTRAINT "mcp_oauth_refresh_tokens_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_access_tokens_token_prefix_uidx" ON "agent_access_tokens" USING btree ("token_prefix");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_org_idx" ON "agent_access_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_user_idx" ON "agent_access_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_expires_idx" ON "agent_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_access_tokens_revoked_idx" ON "agent_access_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_org_status_idx" ON "agent_write_proposals" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_user_idx" ON "agent_write_proposals" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_provider_idx" ON "agent_write_proposals" USING btree ("provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_write_proposals_created_idx" ON "agent_write_proposals" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_org_created_idx" ON "mcp_audit_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_user_created_idx" ON "mcp_audit_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_method_idx" ON "mcp_audit_logs" USING btree ("method");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_client_idx" ON "mcp_audit_logs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_request_id_idx" ON "mcp_audit_logs" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_hash_uidx" ON "mcp_oauth_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_org_idx" ON "mcp_oauth_access_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_user_idx" ON "mcp_oauth_access_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_expires_idx" ON "mcp_oauth_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_revoked_idx" ON "mcp_oauth_access_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_access_tokens_grant_idx" ON "mcp_oauth_access_tokens" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_hash_uidx" ON "mcp_oauth_auth_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_expires_idx" ON "mcp_oauth_auth_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_consumed_idx" ON "mcp_oauth_auth_codes" USING btree ("consumed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_auth_codes_grant_idx" ON "mcp_oauth_auth_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_hash_uidx" ON "mcp_oauth_device_codes" USING btree ("device_code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_device_codes_user_code_uidx" ON "mcp_oauth_device_codes" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_client_idx" ON "mcp_oauth_device_codes" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_status_idx" ON "mcp_oauth_device_codes" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_expires_idx" ON "mcp_oauth_device_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_device_codes_grant_idx" ON "mcp_oauth_device_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_client_idx" ON "mcp_oauth_grants" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_org_user_client_idx" ON "mcp_oauth_grants" USING btree ("organization_id","user_id","client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_grants_revoked_idx" ON "mcp_oauth_grants" USING btree ("revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_hash_uidx" ON "mcp_oauth_refresh_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_client_idx" ON "mcp_oauth_refresh_tokens" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_org_idx" ON "mcp_oauth_refresh_tokens" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_user_idx" ON "mcp_oauth_refresh_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_expires_idx" ON "mcp_oauth_refresh_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_revoked_idx" ON "mcp_oauth_refresh_tokens" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_oauth_refresh_tokens_grant_idx" ON "mcp_oauth_refresh_tokens" USING btree ("grant_id");