CREATE TABLE IF NOT EXISTS "agent_access_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "token_prefix" text NOT NULL,
  "token_hash" text NOT NULL,
  "name" text NOT NULL,
  "scopes" text[] DEFAULT '{}'::text[] NOT NULL,
  "last_used_at" timestamp with time zone,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  CONSTRAINT "agent_access_tokens_organization_id_organization_id_fk"
    FOREIGN KEY ("organization_id")
    REFERENCES "public"."organization"("id")
    ON DELETE cascade
    ON UPDATE no action,
  CONSTRAINT "agent_access_tokens_user_id_user_id_fk"
    FOREIGN KEY ("user_id")
    REFERENCES "public"."user"("id")
    ON DELETE cascade
    ON UPDATE no action
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_access_tokens_token_prefix_uidx"
  ON "agent_access_tokens" USING btree ("token_prefix");
CREATE INDEX IF NOT EXISTS "agent_access_tokens_org_idx"
  ON "agent_access_tokens" USING btree ("organization_id");
CREATE INDEX IF NOT EXISTS "agent_access_tokens_user_idx"
  ON "agent_access_tokens" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "agent_access_tokens_expires_idx"
  ON "agent_access_tokens" USING btree ("expires_at");
CREATE INDEX IF NOT EXISTS "agent_access_tokens_revoked_idx"
  ON "agent_access_tokens" USING btree ("revoked_at");
