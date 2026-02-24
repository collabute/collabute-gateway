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
  "user_id" text NOT NULL,
  CONSTRAINT "agent_write_proposals_approved_by_user_id_fk"
    FOREIGN KEY ("approved_by")
    REFERENCES "public"."user"("id")
    ON DELETE set null
    ON UPDATE no action,
  CONSTRAINT "agent_write_proposals_rejected_by_user_id_fk"
    FOREIGN KEY ("rejected_by")
    REFERENCES "public"."user"("id")
    ON DELETE set null
    ON UPDATE no action,
  CONSTRAINT "agent_write_proposals_organization_id_organization_id_fk"
    FOREIGN KEY ("organization_id")
    REFERENCES "public"."organization"("id")
    ON DELETE cascade
    ON UPDATE no action,
  CONSTRAINT "agent_write_proposals_user_id_user_id_fk"
    FOREIGN KEY ("user_id")
    REFERENCES "public"."user"("id")
    ON DELETE cascade
    ON UPDATE no action
);

CREATE INDEX IF NOT EXISTS "agent_write_proposals_org_status_idx"
  ON "agent_write_proposals" USING btree ("organization_id", "status");
CREATE INDEX IF NOT EXISTS "agent_write_proposals_user_idx"
  ON "agent_write_proposals" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "agent_write_proposals_provider_idx"
  ON "agent_write_proposals" USING btree ("provider");
CREATE INDEX IF NOT EXISTS "agent_write_proposals_created_idx"
  ON "agent_write_proposals" USING btree ("created_at");
