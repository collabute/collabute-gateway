DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'posthog_mcp_oauth_states_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "posthog_mcp_oauth_states"
      ADD CONSTRAINT "posthog_mcp_oauth_states_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
