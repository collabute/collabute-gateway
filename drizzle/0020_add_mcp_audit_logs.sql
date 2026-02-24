CREATE TABLE IF NOT EXISTS "mcp_audit_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "request_id" text NOT NULL,
  "method" text NOT NULL,
  "tool_name" text,
  "status" text NOT NULL,
  "error_code" text,
  "latency_ms" integer NOT NULL,
  "result_size_bytes" integer,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "organization_id" text NOT NULL,
  "user_id" text NOT NULL,
  CONSTRAINT "mcp_audit_logs_organization_id_organization_id_fk"
    FOREIGN KEY ("organization_id")
    REFERENCES "public"."organization"("id")
    ON DELETE cascade
    ON UPDATE no action,
  CONSTRAINT "mcp_audit_logs_user_id_user_id_fk"
    FOREIGN KEY ("user_id")
    REFERENCES "public"."user"("id")
    ON DELETE cascade
    ON UPDATE no action
);

CREATE INDEX IF NOT EXISTS "mcp_audit_logs_org_created_idx"
  ON "mcp_audit_logs" USING btree ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_user_created_idx"
  ON "mcp_audit_logs" USING btree ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_method_idx"
  ON "mcp_audit_logs" USING btree ("method");
CREATE INDEX IF NOT EXISTS "mcp_audit_logs_request_id_idx"
  ON "mcp_audit_logs" USING btree ("request_id");
