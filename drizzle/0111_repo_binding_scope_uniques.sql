DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'repo_bindings_single_scope_check'
  ) THEN
    ALTER TABLE "repo_bindings"
      ADD CONSTRAINT "repo_bindings_single_scope_check"
      CHECK (num_nonnulls("linear_team_id", "jira_project_id", "folder_id") <= 1);
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_default_uidx"
  ON "repo_bindings" ("organization_id")
  WHERE "linear_team_id" IS NULL
    AND "jira_project_id" IS NULL
    AND "folder_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_linear_team_uidx"
  ON "repo_bindings" ("organization_id", "linear_team_id")
  WHERE "linear_team_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_jira_project_uidx"
  ON "repo_bindings" ("organization_id", "jira_project_id")
  WHERE "jira_project_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_folder_uidx"
  ON "repo_bindings" ("organization_id", "folder_id")
  WHERE "folder_id" IS NOT NULL;
